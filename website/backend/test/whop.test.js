import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import express from 'express';
import { openLicenseDatabase } from '../src/database.js';
import { createPaymentHandlers } from '../src/payments.js';

const secret = 'ws_literal-secret';
const plans = {
  WHOP_PLAN_1M: 'plan_1m',
  WHOP_PLAN_6M: 'plan_6m',
  WHOP_PLAN_9M: 'plan_9m',
  WHOP_PLAN_1Y: 'plan_1y'
};

async function fixture(t, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'whop-test-'));
  const filename = join(directory, 'licenses.db');
  const initialDb = new Database(filename);
  initialDb.exec(`
    CREATE TABLE licenses (
      "key" TEXT PRIMARY KEY, hwid TEXT, status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT NOT NULL, created_at TEXT NOT NULL, activated_at TEXT,
      last_seen_at TEXT, activation_count INTEGER NOT NULL DEFAULT 0, note TEXT
    )
  `);
  initialDb.close();
  const db = openLicenseDatabase(filename);
  const requests = [];
  const emails = [];
  const handlers = createPaymentHandlers({
    db,
    whopApiKey: 'test-key',
    whopWebhookSecret: secret,
    whopAccountId: 'biz_test',
    whopPlans: options.plans || plans,
    frontendUrl: 'https://shop.example.com',
    fetchImpl: options.fetchImpl || (async (url, request) => {
      requests.push({ url, ...request });
      return new Response(JSON.stringify({ purchase_url: 'https://checkout.example.com/pay' }), {
        status: 201
      });
    }),
    sendEmail: options.sendEmail || (async (message) => { emails.push(message); }),
    sleep: async () => {}
  });
  const app = express();
  const wrap = (handler) => (request, response, next) => {
    Promise.resolve(handler(request, response)).catch(next);
  };
  app.post('/api/webhooks/whop', express.raw({ type: 'application/json' }), wrap(handlers.whopCallback));
  app.use(express.json());
  app.post('/api/checkout/create-session', wrap(handlers.createCheckoutSession));
  app.use((error, request, response, next) => {
    response.status(error.status || 500).json({ error: error.message });
  });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    db, requests, emails,
    request: (path, init) => fetch(`http://127.0.0.1:${server.address().port}${path}`, init)
  };
}

async function createOrder(f, tier = '1m') {
  const response = await f.request('/api/checkout/create-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tier, email: 'buyer@example.com' })
  });
  assert.equal(response.status, 201);
  return response.json();
}

function webhook(event, { id = 'msg_1', timestamp = String(Math.floor(Date.now() / 1000)), signature } = {}) {
  const body = JSON.stringify(event);
  const signed = createHmac('sha256', secret).update(`${id}.${timestamp}.${body}`).digest('base64');
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': id,
      'webhook-timestamp': timestamp,
      'webhook-signature': signature || `v1,${signed}`
    },
    body
  };
}

test('checkout uses each configured Whop plan and persists before calling Whop', async (t) => {
  let f;
  const requests = [];
  f = await fixture(t, {
    fetchImpl: async (url, request) => {
      requests.push({ url, ...request });
      const { orderId } = JSON.parse(request.body).metadata;
      assert.equal(f.db.prepare('SELECT status FROM checkout_orders WHERE order_id = ?').get(orderId).status, 'pending');
      return new Response(JSON.stringify({ purchase_url: 'https://checkout.example.com/pay' }), { status: 201 });
    }
  });
  for (const [tier, envName] of Object.entries({
    '1m': 'WHOP_PLAN_1M', '6m': 'WHOP_PLAN_6M', '9m': 'WHOP_PLAN_9M', '1y': 'WHOP_PLAN_1Y'
  })) {
    const result = await createOrder(f, tier);
    const request = requests.at(-1);
    assert.equal(request.url, 'https://api.whop.com/api/v1/checkout_configurations');
    assert.equal(request.headers.Authorization, 'Bearer test-key');
    assert.equal(request.headers['Idempotency-Key'], `checkout-${result.orderId}`);
    assert.deepEqual(JSON.parse(request.body), {
      account_id: 'biz_test',
      variant_id: plans[envName],
      mode: 'payment',
      redirect_url: `https://shop.example.com/payment/success?orderId=${result.orderId}`,
      metadata: { orderId: result.orderId, plan: tier, email: 'buyer@example.com' }
    });
    assert.equal(result.redirectUrl, 'https://checkout.example.com/pay');
  }
});

test('rejects invalid and unconfigured plans and reports Whop failures', async (t) => {
  const f = await fixture(t, { plans: {} });
  for (const tier of ['bad', '1m']) {
    const response = await f.request('/api/checkout/create-session', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tier, email: 'buyer@example.com' })
    });
    assert.equal(response.status, 400);
  }
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM checkout_orders').get().count, 0);
  const failed = await fixture(t, {
    fetchImpl: async () => new Response('provider error', { status: 400 })
  });
  const response = await failed.request('/api/checkout/create-session', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tier: '1m', email: 'buyer@example.com' })
  });
  assert.equal(response.status, 502);
  assert.equal(failed.db.prepare('SELECT count(*) AS count FROM checkout_orders').get().count, 1);
});

test('webhook validates literal secret, timestamp, metadata, and ignores other events', async (t) => {
  const f = await fixture(t);
  const order = await createOrder(f);
  const event = {
    type: 'payment.succeeded',
    data: { id: 'pay_1', metadata: { orderId: order.orderId, plan: '1m' }, user: { email: 'buyer@example.com' } }
  };
  for (const request of [
    webhook(event, { signature: 'v1,invalid' }),
    webhook(event, { timestamp: String(Math.floor(Date.now() / 1000) - 301) }),
    { ...webhook(event), headers: { 'content-type': 'application/json' } }
  ]) {
    assert.equal((await f.request('/api/webhooks/whop', request)).status, 401);
  }
  assert.equal((await f.request('/api/webhooks/whop', webhook({ type: 'payment.failed' }))).status, 200);
  const wrongPlan = structuredClone(event);
  wrongPlan.data.metadata.plan = '1y';
  assert.equal((await f.request('/api/webhooks/whop', webhook(wrongPlan))).status, 400);
  const valid = webhook(event);
  valid.headers['webhook-signature'] = `v1,invalid ${valid.headers['webhook-signature']}`;
  assert.equal((await f.request('/api/webhooks/whop', valid)).status, 200);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
});

test('acknowledges slow delivery promptly and never issues or emails twice on duplicate webhooks', async (t) => {
  let releaseEmail;
  let sends = 0;
  const f = await fixture(t, {
    sendEmail: () => {
      sends += 1;
      return new Promise((resolve) => { releaseEmail = resolve; });
    }
  });
  const order = await createOrder(f);
  const event = {
    type: 'payment.succeeded',
    data: { id: 'pay_1', metadata: { orderId: order.orderId, plan: '1m', email: 'buyer@example.com' } }
  };
  const request = webhook(event);
  const response = await f.request('/api/webhooks/whop', { ...request, signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, 200);
  assert.equal((await f.request('/api/webhooks/whop', request)).status, 200);
  assert.equal((await f.request('/api/webhooks/whop', webhook(event, { id: 'msg_2' }))).status, 200);
  const otherOrder = await createOrder(f);
  const conflicting = structuredClone(event);
  conflicting.data.metadata.orderId = otherOrder.orderId;
  assert.equal((await f.request('/api/webhooks/whop', webhook(conflicting))).status, 409);
  assert.equal(sends, 1);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  releaseEmail();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.db.prepare('SELECT email_status FROM checkout_orders WHERE order_id = ?').get(order.orderId).email_status, 'sent');
});

test('email delivery retries failures without issuing another key', async (t) => {
  let attempts = 0;
  const f = await fixture(t, {
    sendEmail: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('Temporary mail failure');
    }
  });
  const order = await createOrder(f);
  const event = {
    type: 'payment.succeeded',
    data: { id: 'pay_retry', metadata: { orderId: order.orderId, plan: '1m', email: 'buyer@example.com' } }
  };
  assert.equal((await f.request('/api/webhooks/whop', webhook(event))).status, 200);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 2);
  assert.equal(f.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(f.db.prepare('SELECT email_status FROM checkout_orders WHERE order_id = ?').get(order.orderId).email_status, 'sent');
});
