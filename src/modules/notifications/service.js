import webpush from 'web-push';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { BILLING_MODE, SESSION_STATUS } from '../../utils/enums.js';
import { Session } from '../sessions/model.js';
import { Product } from '../products/model.js';
import { computeSessionTime } from '../sessions/billing.js';
import { PushSubscription } from './model.js';

/** How long before the fixed time ends the first reminder is sent. */
export const ENDING_SOON_SECONDS = 10 * 60;

const vapidConfigured = Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);

if (vapidConfigured) {
  webpush.setVapidDetails(
    env.VAPID_SUBJECT || 'mailto:admin@hamatrix.local',
    env.VAPID_PUBLIC_KEY,
    env.VAPID_PRIVATE_KEY,
  );
}

export function isPushConfigured() {
  return vapidConfigured;
}

export function publicKey() {
  return vapidConfigured ? env.VAPID_PUBLIC_KEY : null;
}

const moneyLabel = (minor) => `${(minor / 100).toFixed(2)} ج.م`;

/** Casual Egyptian Arabic plural for a minute count. */
function minutesLabel(totalSeconds) {
  const minutes = Math.max(1, Math.ceil(totalSeconds / 60));
  if (minutes === 1) return 'دقيقة';
  if (minutes === 2) return 'دقيقتين';
  if (minutes <= 10) return `${minutes} دقايق`;
  return `${minutes} دقيقة`;
}

function sessionLabel(session) {
  const code = session.deviceSnapshot?.code || '';
  const name = session.deviceSnapshot?.name || '';
  const player = session.visit?.playerName || '';
  const parts = [code || name, player].filter(Boolean);
  return parts.join(' — ');
}

/** Sends one payload to every stored subscription and prunes dead endpoints. */
export async function sendPushToAll(payload) {
  const subscriptions = await PushSubscription.find({});
  let sent = 0;
  let removed = 0;

  for (const subscription of subscriptions) {
    try {
      await webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: {
            p256dh: subscription.keys.p256dh,
            auth: subscription.keys.auth,
          },
        },
        JSON.stringify(payload),
        { TTL: 3600 },
      );
      sent += 1;
      await PushSubscription.updateOne(
        { _id: subscription._id },
        { $set: { lastSuccessAt: new Date(), failureCount: 0 } },
      );
    } catch (error) {
      const status = error?.statusCode;
      if (status === 404 || status === 410) {
        // The browser dropped this subscription (uninstalled, cleared data…).
        await PushSubscription.deleteOne({ _id: subscription._id });
        removed += 1;
      } else {
        await PushSubscription.updateOne({ _id: subscription._id }, { $inc: { failureCount: 1 } });
        logger.warn({ err: error, status }, 'push notification failed');
      }
    }
  }

  return { sent, removed };
}

export async function sendTestPush() {
  return sendPushToAll({
    title: 'HAMATRIX — تجربة الإشعارات',
    body: 'الإشعارات شغالة. هتوصلك تنبيهات الوقت والمخزون هنا.',
    tag: 'hamatrix-test',
    url: '/',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
  });
}

/**
 * Claims an event exactly once. Returns true when this call won the claim, so
 * two ticks running at the same time never send the same notification twice.
 */
async function claim(Model, id, field, now) {
  const claimed = await Model.findOneAndUpdate(
    { _id: id, [field]: null },
    { $set: { [field]: now } },
    { new: true },
  );
  return Boolean(claimed);
}

async function release(Model, id, field) {
  await Model.updateOne({ _id: id }, { $set: { [field]: null } });
}

/**
 * One idempotent pass over the data:
 *   • fixed session entering its last 10 minutes  → "قرب يخلص"
 *   • fixed session past its target               → "الوقت خلص"
 *   • product at/below its own minimum            → "المخزون قل"
 * Restocked products get their marker cleared so a later drop notifies again.
 */
export async function runTick({ now = new Date(), sender } = {}) {
  const summary = {
    skipped: false,
    reason: null,
    endingSoon: 0,
    ended: 0,
    lowStock: 0,
    sent: 0,
    removed: 0,
  };

  const send = sender ?? (vapidConfigured ? sendPushToAll : null);
  if (!send) return { ...summary, skipped: true, reason: 'vapid-not-configured' };

  // A real tick with nobody subscribed must not burn the one-shot markers:
  // the user may enable notifications a minute later.
  if (!sender && (await PushSubscription.estimatedDocumentCount()) === 0) {
    return { ...summary, skipped: true, reason: 'no-subscriptions' };
  }

  const sessions = await Session.find({
    status: { $in: [SESSION_STATUS.ACTIVE, SESSION_STATUS.PAUSED] },
    billingMode: BILLING_MODE.FIXED,
    targetActiveMinutes: { $ne: null },
    $or: [{ notifiedEndingAt: null }, { notifiedEndedAt: null }],
  }).populate({ path: 'visit', select: 'playerName' });

  for (const session of sessions) {
    const time = computeSessionTime(session, now);
    if (time.remainingSeconds === null) continue;

    if (time.isOverdue) {
      if (session.notifiedEndedAt) continue;
      if (!(await claim(Session, session._id, 'notifiedEndedAt', now))) continue;

      const label = sessionLabel(session);
      const result = await send({
        title: '⌛ الوقت خلص',
        body: `${label} — ${time.billableMinutes} دقيقة • ${moneyLabel(time.timeChargeMinor)}`,
        tag: `session-${session._id}-ended`,
        url: '/visits',
        icon: '/icon-192.png',
        badge: '/icon-192.png',
      });
      summary.sent += result?.sent ?? 0;
      summary.removed += result?.removed ?? 0;
      if (!result?.sent) {
        await release(Session, session._id, 'notifiedEndedAt');
      } else {
        summary.ended += 1;
      }
      continue;
    }

    if (time.remainingSeconds <= ENDING_SOON_SECONDS) {
      if (session.notifiedEndingAt) continue;
      if (!(await claim(Session, session._id, 'notifiedEndingAt', now))) continue;

      const label = sessionLabel(session);
      const result = await send({
        title: '⏳ الوقت قرب يخلص',
        body: `${label} — فاضل ${minutesLabel(time.remainingSeconds)} • ${moneyLabel(
          time.timeChargeMinor,
        )}`,
        tag: `session-${session._id}-ending`,
        url: '/visits',
        icon: '/icon-192.png',
        badge: '/icon-192.png',
      });
      summary.sent += result?.sent ?? 0;
      summary.removed += result?.removed ?? 0;
      if (!result?.sent) {
        await release(Session, session._id, 'notifiedEndingAt');
      } else {
        summary.endingSoon += 1;
      }
    }
  }

  // A product that went back above its threshold may notify again next time.
  await Product.updateMany(
    {
      isDeleted: false,
      lowStockNotifiedAt: { $ne: null },
      $expr: { $gt: ['$stockQty', '$minStockQty'] },
    },
    { $set: { lowStockNotifiedAt: null } },
  );

  const lowProducts = await Product.find({
    isDeleted: false,
    isActive: true,
    minStockQty: { $gt: 0 },
    lowStockNotifiedAt: null,
    $expr: { $lte: ['$stockQty', '$minStockQty'] },
  })
    .sort({ stockQty: 1 })
    .limit(50);

  for (const product of lowProducts) {
    if (!(await claim(Product, product._id, 'lowStockNotifiedAt', now))) continue;

    const unit = product.unit ? ` ${product.unit}` : '';
    const result = await send({
      title: '📦 المخزون قل',
      body: `${product.name} — باقي ${product.stockQty}${unit} (الحد ${product.minStockQty})`,
      tag: `product-${product._id}-low-stock`,
      url: '/products',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
    });
    summary.sent += result?.sent ?? 0;
    summary.removed += result?.removed ?? 0;
    if (!result?.sent) {
      await release(Product, product._id, 'lowStockNotifiedAt');
    } else {
      summary.lowStock += 1;
    }
  }

  return summary;
}
