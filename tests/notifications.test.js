import request from 'supertest';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  app,
  authHeader,
  createDevice,
  createProduct,
  startSession,
  backdateSession,
} from './helpers.js';
import { Visit } from '../src/modules/visits/model.js';
import { Product } from '../src/modules/products/model.js';
import { runTick } from '../src/modules/notifications/service.js';

let headers;
let pushed;

/** Fake Web Push sender: records payloads instead of calling the network. */
const sender = async (payload) => {
  pushed.push(payload);
  return { sent: 1, removed: 0 };
};

async function startFixedSession(durationMinutes = 30) {
  const device = await createDevice(headers, {
    name: 'جهاز 1',
    code: 'PC-01',
    hourlyPriceMinor: 6000,
  });
  const res = await startSession(headers, device.body.data.device.id, {
    billingMode: 'fixed',
    durationMinutes,
  });
  await Visit.updateOne({ _id: res.body.data.visitId }, { $set: { playerName: 'أحمد' } });
  return res.body.data.session.id;
}

beforeEach(async () => {
  headers = await authHeader();
  pushed = [];
});

describe('notifications tick', () => {
  it('sends the 10-minute warning once, then the end alert once', async () => {
    const sessionId = await startFixedSession(30);

    // 20:05 elapsed of 30:00 → 9:55 left.
    await backdateSession(sessionId, 20 * 60 + 5);

    const first = await runTick({ sender });
    expect(first.endingSoon).toBe(1);
    expect(first.ended).toBe(0);
    expect(pushed).toHaveLength(1);
    expect(pushed[0].title).toContain('قرب يخلص');
    expect(pushed[0].body).toContain('PC-01');
    expect(pushed[0].body).toContain('أحمد');

    const second = await runTick({ sender });
    expect(second.endingSoon).toBe(0);
    expect(pushed).toHaveLength(1);

    // Past the target: the end alert fires exactly once.
    await backdateSession(sessionId, 31 * 60);
    const ended = await runTick({ sender });
    expect(ended.ended).toBe(1);
    expect(pushed).toHaveLength(2);
    expect(pushed[1].title).toContain('الوقت خلص');

    const again = await runTick({ sender });
    expect(again.ended).toBe(0);
    expect(pushed).toHaveLength(2);
  });

  it('stays quiet for an open-ended session', async () => {
    const device = await createDevice(headers, { name: 'PC-02', hourlyPriceMinor: 3000 });
    const res = await startSession(headers, device.body.data.device.id);
    await backdateSession(res.body.data.session.id, 5 * 60 * 60);

    const result = await runTick({ sender });
    expect(result.endingSoon).toBe(0);
    expect(result.ended).toBe(0);
    expect(pushed).toHaveLength(0);
  });

  it('notifies once when stock hits the per-product minimum and again after a restock', async () => {
    await createProduct(headers, { name: 'بيبسي', stockQty: 2, minStockQty: 2 });

    const first = await runTick({ sender });
    expect(first.lowStock).toBe(1);
    expect(pushed).toHaveLength(1);
    expect(pushed[0].body).toContain('بيبسي');
    expect(pushed[0].body).toContain('باقي 2');

    const second = await runTick({ sender });
    expect(second.lowStock).toBe(0);
    expect(pushed).toHaveLength(1);

    // Restocking above the threshold clears the marker without notifying.
    await Product.updateOne({ name: 'بيبسي' }, { $set: { stockQty: 10 } });
    const restocked = await runTick({ sender });
    expect(restocked.lowStock).toBe(0);
    expect(pushed).toHaveLength(1);

    // A later drop notifies again.
    await Product.updateOne({ name: 'بيبسي' }, { $set: { stockQty: 1 } });
    const dropped = await runTick({ sender });
    expect(dropped.lowStock).toBe(1);
    expect(pushed).toHaveLength(2);
  });

  it('ignores products whose minimum is zero', async () => {
    await createProduct(headers, { name: 'شاي', stockQty: 0, minStockQty: 0 });
    const result = await runTick({ sender });
    expect(result.lowStock).toBe(0);
  });
});

describe('notifications routes', () => {
  it('requires a login for the status endpoint', async () => {
    const res = await request(app).get('/api/v1/notifications/status');
    expect(res.status).toBe(401);

    const authed = await request(app).get('/api/v1/notifications/status').set(headers);
    expect(authed.status).toBe(200);
    expect(authed.body.data.configured).toBe(false);
    expect(authed.body.data.publicKey).toBeNull();
    expect(authed.body.data.subscriptions).toBe(0);
  });

  it('refuses subscriptions while VAPID keys are missing', async () => {
    const res = await request(app)
      .post('/api/v1/notifications/subscribe')
      .set(headers)
      .send({
        subscription: {
          endpoint: 'https://push.example.com/abc',
          keys: { p256dh: 'key', auth: 'auth' },
        },
      });
    expect(res.status).toBe(503);
  });

  it('hides the cron endpoint unless the secret matches', async () => {
    // NOTIFY_SECRET is configured for tests, so a missing header is rejected.
    const missing = await request(app).post('/api/v1/notifications/cron');
    expect(missing.status).toBe(401);

    const wrong = await request(app)
      .post('/api/v1/notifications/cron')
      .set('x-notify-secret', 'nope');
    expect(wrong.status).toBe(401);

    const ok = await request(app)
      .post('/api/v1/notifications/cron')
      .set('x-notify-secret', 'test-notify-secret');
    expect(ok.status).toBe(200);
    expect(ok.body.data.skipped).toBe(true);
    expect(ok.body.data.reason).toBe('vapid-not-configured');
  });

  it('skips the authenticated tick when push is not configured', async () => {
    const res = await request(app).post('/api/v1/notifications/tick').set(headers);
    expect(res.status).toBe(200);
    expect(res.body.data.skipped).toBe(true);
  });
});
