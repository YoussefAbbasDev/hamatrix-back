import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate } from '../../middleware/authenticate.js';
import { validate } from '../../middleware/validate.js';
import { errors } from '../../utils/errors.js';
import { sendOk } from '../../utils/response.js';
import { env } from '../../config/env.js';
import { PushSubscription } from './model.js';
import { subscribeSchema, unsubscribeSchema } from './validation.js';
import { isPushConfigured, publicKey, runTick, sendTestPush } from './service.js';

export const notificationsRouter = Router();

/**
 * Scheduler entry point. Vercel Hobby only runs crons once a day, so an
 * external 5-minute scheduler (GitHub Actions or cron-job.org) calls this with
 * the shared secret. It is hidden (404) when NOTIFY_SECRET is not configured.
 */
notificationsRouter.post(
  '/cron',
  asyncHandler(async (req, res) => {
    const expected = env.NOTIFY_SECRET;
    if (!expected) throw errors.notFound();

    const provided = Buffer.from(String(req.get('x-notify-secret') || ''));
    const secret = Buffer.from(expected);
    if (provided.length !== secret.length || !timingSafeEqual(provided, secret)) {
      throw errors.unauthenticated('مفتاح الإشعارات غير صالح');
    }

    return sendOk(res, await runTick());
  }),
);

notificationsRouter.use(authenticate);

notificationsRouter.get(
  '/status',
  asyncHandler(async (req, res) =>
    sendOk(res, {
      configured: isPushConfigured(),
      publicKey: publicKey(),
      subscriptions: await PushSubscription.countDocuments({}),
    }),
  ),
);

notificationsRouter.post(
  '/subscribe',
  validate({ body: subscribeSchema }),
  asyncHandler(async (req, res) => {
    if (!isPushConfigured()) {
      throw errors.unavailable('إشعارات الموبايل غير مهيأة على السيرفر');
    }

    const { subscription } = req.body;
    await PushSubscription.findOneAndUpdate(
      { endpoint: subscription.endpoint },
      {
        $set: {
          admin: req.admin?._id ?? null,
          keys: subscription.keys,
          userAgent: String(req.get('user-agent') || '').slice(0, 400),
          lastSuccessAt: null,
          failureCount: 0,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    return sendOk(res, {
      subscribed: true,
      subscriptions: await PushSubscription.countDocuments({}),
    });
  }),
);

notificationsRouter.post(
  '/unsubscribe',
  validate({ body: unsubscribeSchema }),
  asyncHandler(async (req, res) => {
    const result = await PushSubscription.deleteOne({ endpoint: req.body.endpoint });
    return sendOk(res, {
      unsubscribed: result.deletedCount > 0,
      subscriptions: await PushSubscription.countDocuments({}),
    });
  }),
);

notificationsRouter.post(
  '/tick',
  asyncHandler(async (req, res) => sendOk(res, await runTick())),
);

notificationsRouter.post(
  '/test',
  asyncHandler(async (req, res) => sendOk(res, await sendTestPush())),
);
