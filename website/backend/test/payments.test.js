import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLicenseDatabase } from '../src/database.js';
import { createEmailSender } from '../src/email.js';
import {
  authorizeTestCheckout,
  createPaymentHandlers,
  dispatchLicenseEmailWithLock,
  verifyWhopWebhookSignature
} from '../src/payments.js';

const webhookSecret = 'ws_test-literal-secret';
const planIds = {
  WHOP_PLAN_1M: 'plan_1m',
  WHOP_PLAN_6M: 'plan_6m',
  WHOP_PLAN_9M: 'plan_9m',
  WHOP_PLAN_1Y: 'plan_1y',
  WHOP_PLAN_TEST: 'plan_test'
};

async function paymentFixture(context, {
  sendEmail,
  fetchImpl,
  whopPlans = planIds,
  backendUrl = 'https://api.example.com'
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'nordicui-payments-'));
  const filename = join(directory, 'licenses.db');
  const installerPath = join(directory, 'setup.exe');
  writeFileSync(installerPath, 'test installer');
  const initialDb = new Database(filename);
  initialDb.exec(`
    CREATE TABLE licenses (
      "key" TEXT PRIMARY KEY,
      hwid TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      activated_at TEXT,
      last_seen_at TEXT,
      activation_count INTEGER NOT NULL DEFAULT 0,
      note TEXT
    );
  `);
  initialDb.close();

  const db = openLicenseDatabase(filename);
  const emails = [];
  const requests = [];
  const handlers = createPaymentHandlers({
    db,
    sendEmail: sendEmail || (async (message) => { emails.push(message); }),
    whopApiKey: 'test-api-key',
    whopWebhookSecret: webhookSecret,
    whopAccountId: 'biz_test',
    whopPlans,
    frontendUrl: 'https://shop.example.com',
    backendUrl,
    installerPath,
    fetchImpl: fetchImpl || (async (url, options) => {
      requests.push({ url, options });
      const { orderId } = JSON.parse(options.body).metadata;
      const pending = db.prepare('SELECT status FROM checkout_orders WHERE order_id = ?').get(orderId);
      assert.equal(pending?.status, 'pending');
      return new Response(JSON.stringify({ purchase_url: 'https://checkout.example.com/pay' }), {
        status: 201
      });
    }),
    sleep: async () => {}
  });
  const app = express();
  const asyncHandler = (handler) => (request, response, next) => {
    Promise.resolve(handler(request, response)).catch(next);
  };
  app.post(
    '/api/webhooks/whop',
    express.raw({ type: 'application/json' }),
    asyncHandler(handlers.whopCallback)
  );
  app.use(express.json());
  app.post(
    '/api/checkout/create-session',
    authorizeTestCheckout((request, response, next) => {
      if (request.get('x-admin-secret') !== 'test-admin-secret') {
        response.status(401).json({ error: 'Admin authentication required.' });
        return;
      }
      next();
    }),
    asyncHandler(handlers.createCheckoutSession)
  );
  app.get('/api/checkout/status', (request, response, next) => {
    try {
      handlers.getCheckoutStatus(request, response);
    } catch (error) {
      next(error);
    }
  });
  app.get('/api/checkout/download', (request, response, next) => {
    try {
      handlers.downloadCheckout(request, response, next);
    } catch (error) {
      next(error);
    }
  });
  app.use((error, request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    response.status(error.status || 500).json({ error: error.message });
  });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  context.after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  return {
    db,
    emails,
    handlers,
    installerPath,
    requests,
    request: (path, options = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options)
  };
}

async function createOrder(fixture, tier = '1m', email = 'buyer@example.com', referralCode) {
  const response = await fixture.request('/api/checkout/create-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(tier === 'test' ? { 'x-admin-secret': 'test-admin-secret' } : {}) },
    body: JSON.stringify({ tier, email, ...(referralCode ? { referralCode } : {}) })
  });
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.deepEqual(Object.keys(result).sort(), ['orderId', 'redirectUrl']);
  return { ...result, tier, email };
}

function callbackRequest(order, {
  type = 'payment.succeeded',
  webhookId = `msg-${order.orderId}`,
  timestamp = String(Math.floor(Date.now() / 1000)),
  signature,
  useUserEmail = false,
  omitMetadata = false,
  omitPlan = false,
  referralCode,
  variantId,
  planId
} = {}) {
  const body = JSON.stringify({
    type,
    data: {
      id: `pay-${order.orderId}`,
      ...(variantId ? { variant_id: variantId } : {}),
      ...(planId ? { plan: { id: planId } } : {}),
      ...(!omitMetadata ? { metadata: {
        orderId: order.orderId,
        ...(!omitPlan ? { plan: order.tier } : {}),
        ...(referralCode ? { referralCode } : {}),
        ...(useUserEmail ? {} : { email: order.email })
      } } : {}),
      ...(useUserEmail ? { user: { email: order.email } } : {})
    }
  });
  const digest = createHmac('sha256', webhookSecret)
    .update(`${webhookId}.${timestamp}.${body}`).digest('base64');
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-id': webhookId,
      'webhook-timestamp': timestamp,
      'webhook-signature': signature ?? `v1,${digest}`
    },
    body
  };
}

test('three distinct paid referrals issue a reward, and the next three extend it once', async (context) => {
  const fixture = await paymentFixture(context);
  fixture.db.prepare(`
    INSERT INTO users (email, canonical_email, created_at, referral_code)
    VALUES ('referrer@example.com', 'referrer@example.com', ?, 'REF00001')
  `).run(new Date().toISOString());
  const orders = [];
  for (let i = 1; i <= 6; i += 1) {
    const order = await createOrder(fixture, '1m', `buyer${i}@example.com`, 'REF00001');
    orders.push(order);
    const body = JSON.parse(fixture.requests.at(-1).options.body);
    assert.equal(body.metadata.referralCode, 'REF00001');
    assert.equal(fixture.db.prepare('SELECT referral_code FROM checkout_orders WHERE order_id = ?')
      .get(order.orderId).referral_code, 'REF00001');
    const request = callbackRequest(order);
    assert.equal((await fixture.request('/api/webhooks/whop', request)).status, 200);
    assert.equal((await fixture.request('/api/webhooks/whop', request)).status, 200);
    if (i === 3) {
      const license = fixture.db.prepare(`SELECT "key", plan, created_at, expires_at FROM licenses
        WHERE email = 'referrer@example.com'`).get();
      assert.equal(license.plan, 'paid');
      assert.equal(Date.parse(license.expires_at) - Date.parse(license.created_at), 30 * 86400000);
      assert.equal(fixture.db.prepare("SELECT count(*) AS count FROM referrals WHERE rewarded_at IS NULL").get().count, 0);
    }
  }
  await new Promise((resolve) => setImmediate(resolve));
  const license = fixture.db.prepare(`SELECT created_at, expires_at FROM licenses WHERE email = 'referrer@example.com'`).get();
  assert.equal(Date.parse(license.expires_at) - Date.parse(license.created_at), 60 * 86400000);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referral_rewards').get().count, 2);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referrals').get().count, 6);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referrals WHERE rewarded_at IS NULL').get().count, 0);
  assert.equal(fixture.emails.filter((message) => message.to === 'referrer@example.com').length, 2);
  assert.equal(fixture.db.prepare("SELECT count(*) AS count FROM referral_rewards WHERE email_status = 'sent'").get().count, 2);
});

test('referrals reject self aliases, ignore repeat buyers, replays, and test purchases', async (context) => {
  const fixture = await paymentFixture(context);
  fixture.db.prepare(`
    INSERT INTO users (email, canonical_email, created_at, referral_code)
    VALUES ('first.last@gmail.com', 'firstlast@gmail.com', ?, 'REF00002')
  `).run(new Date().toISOString());
  for (const referralCode of ['REF00002', 'NOTFOUND', 'invalid']) {
    const response = await fixture.request('/api/checkout/create-session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tier: '1m', email: 'firstlast+alias@googlemail.com', referralCode })
    });
    assert.equal(response.status, 400);
  }
  const buyer1 = await createOrder(fixture, '1m', 'buyer.name+first@gmail.com', 'REF00002');
  const buyer2 = await createOrder(fixture, '6m', 'buyername+other@googlemail.com', 'REF00002');
  const testOrder = await createOrder(fixture, 'test', 'test@example.com', 'REF00002');
  for (const order of [buyer1, buyer2, testOrder]) {
    const request = callbackRequest(order);
    assert.equal((await fixture.request('/api/webhooks/whop', request)).status, 200);
    assert.equal((await fixture.request('/api/webhooks/whop', request)).status, 200);
  }
  const self = await createOrder(fixture, '1m', 'first.last@gmail.com');
  assert.equal((await fixture.request('/api/webhooks/whop', callbackRequest(self, { referralCode: 'REF00002' }))).status, 200);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referrals').get().count, 1);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referral_rewards').get().count, 0);
});

test('signed metadata recovers a referral when the pending order is lost', async (context) => {
  const fixture = await paymentFixture(context);
  fixture.db.prepare(`
    INSERT INTO users (email, canonical_email, created_at, referral_code)
    VALUES ('referrer@example.com', 'referrer@example.com', ?, 'REF00003')
  `).run(new Date().toISOString());
  const order = await createOrder(fixture, '1m', 'buyer@example.com', 'REF00003');
  fixture.db.prepare('DELETE FROM checkout_orders WHERE order_id = ?').run(order.orderId);
  assert.equal((await fixture.request('/api/webhooks/whop', callbackRequest(order, { referralCode: 'REF00003' }))).status, 200);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referrals').get().count, 1);
});

test('parallel referrals extend an existing paid license and failed reward mail can be retried', async (context) => {
  const emails = [];
  let failReward = true;
  const fixture = await paymentFixture(context, {
    sendEmail: async (message) => {
      if (message.to === 'referrer@example.com' && failReward) throw new Error('delivery failed');
      emails.push(message);
    }
  });
  fixture.db.prepare(`
    INSERT INTO users (email, canonical_email, created_at, referral_code)
    VALUES ('referrer@example.com', 'referrer@example.com', ?, 'REF00004')
  `).run(new Date().toISOString());
  const existingKey = 'ABCDE-FGHIJ-KLMNO-PQRST';
  const expiry = new Date(Date.now() + 10 * 86400000).toISOString();
  fixture.db.prepare(`
    INSERT INTO licenses ("key", status, expires_at, created_at, email, plan)
    VALUES (?, 'active', ?, ?, 'referrer@example.com', 'paid')
  `).run(existingKey, expiry, new Date().toISOString());
  const orders = await Promise.all(['one', 'two', 'three'].map((name) =>
    createOrder(fixture, '1m', `${name}@example.com`, 'REF00004')
  ));
  const responses = await Promise.all(orders.flatMap((order) => [
    fixture.request('/api/webhooks/whop', callbackRequest(order)),
    fixture.request('/api/webhooks/whop', callbackRequest(order))
  ]));
  assert.ok(responses.every((response) => response.status === 200));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referrals').get().count, 3);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referral_rewards').get().count, 1);
  assert.equal(Date.parse(fixture.db.prepare('SELECT expires_at FROM licenses WHERE "key" = ?').get(existingKey).expires_at),
    Date.parse(expiry) + 30 * 86400000);
  const reward = fixture.db.prepare('SELECT * FROM referral_rewards').get();
  assert.equal(reward.license_key, existingKey);
  assert.equal(reward.email_status, 'pending');
  failReward = false;
  fixture.db.prepare('UPDATE referral_rewards SET email_locked_until = 0 WHERE id = ?').run(reward.id);
  fixture.handlers.retryPendingReferralEmails();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.db.prepare('SELECT email_status FROM referral_rewards WHERE id = ?').get(reward.id).email_status, 'sent');
  assert.equal(emails.filter((message) => message.to === 'referrer@example.com').length, 1);
});

test('a reward persistence failure rolls back the payment and referral for retry', async (context) => {
  const fixture = await paymentFixture(context);
  fixture.db.prepare(`
    INSERT INTO users (email, canonical_email, created_at, referral_code)
    VALUES ('referrer@example.com', 'referrer@example.com', ?, 'REF00005')
  `).run(new Date().toISOString());
  for (const buyer of ['one', 'two']) {
    const order = await createOrder(fixture, '1m', `${buyer}@example.com`, 'REF00005');
    assert.equal((await fixture.request('/api/webhooks/whop', callbackRequest(order))).status, 200);
  }
  const third = await createOrder(fixture, '1m', 'three@example.com', 'REF00005');
  fixture.db.exec(`
    CREATE TRIGGER reject_reward BEFORE INSERT ON referral_rewards
    BEGIN SELECT RAISE(ABORT, 'reward unavailable'); END;
  `);
  assert.equal((await fixture.request('/api/webhooks/whop', callbackRequest(third))).status, 500);
  assert.equal(fixture.db.prepare('SELECT status FROM checkout_orders WHERE order_id = ?').get(third.orderId).status, 'pending');
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referrals').get().count, 2);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referral_rewards').get().count, 0);
  fixture.db.exec('DROP TRIGGER reject_reward');
  assert.equal((await fixture.request('/api/webhooks/whop', callbackRequest(third))).status, 200);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM referral_rewards').get().count, 1);
});

test('checkout sends each configured plan to Whop and returns the purchase URL and order ID', async (context) => {
  const fixture = await paymentFixture(context);
  const expectedCents = { '1m': 3000, '6m': 15000, '9m': 21000, '1y': 27000 };
  for (const [tier, planId] of Object.entries({
    '1m': planIds.WHOP_PLAN_1M,
    '6m': planIds.WHOP_PLAN_6M,
    '9m': planIds.WHOP_PLAN_9M,
    '1y': planIds.WHOP_PLAN_1Y
  })) {
    const email = `buyer+${tier}@example.com`;
    const checkout = await createOrder(fixture, tier, email);
    assert.match(checkout.orderId, /^ord_[a-f0-9]{48}$/);
    const storedOrder = fixture.db.prepare(
      'SELECT expected_amount_eur, currency FROM checkout_orders WHERE order_id = ?'
    ).get(checkout.orderId);
    assert.equal(storedOrder.expected_amount_eur * 100, expectedCents[tier]);
    assert.equal(storedOrder.currency.toUpperCase(), 'EUR');
    assert.deepEqual(
      { redirectUrl: checkout.redirectUrl, orderId: checkout.orderId },
      { redirectUrl: 'https://checkout.example.com/pay', orderId: checkout.orderId }
    );
    const { url, options } = fixture.requests.at(-1);
    assert.equal(url, 'https://api.whop.com/api/v1/checkout_configurations');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer test-api-key');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.equal(options.headers['Idempotency-Key'], `checkout-${checkout.orderId}`);
    assert.deepEqual(JSON.parse(options.body), {
      account_id: 'biz_test',
      variant_id: planId,
      mode: 'payment',
      redirect_url: `https://shop.example.com/payment/success?orderId=${checkout.orderId}`,
      metadata: { orderId: checkout.orderId, plan: tier, email }
    });
  }
  assert.equal(fixture.requests.length, 4);
});

test('checkout rejects invalid keys and missing plan configuration with 400', async (context) => {
  const fixture = await paymentFixture(context, { whopPlans: {} });
  for (const tier of ['invalid', '__proto__', '1m', '6m', '9m', '1y']) {
    const response = await fixture.request('/api/checkout/create-session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tier, email: 'buyer@example.com' })
    });
    assert.equal(response.status, 400, tier);
    assert.ok((await response.json()).error);
  }
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM checkout_orders').get().count, 0);
});

test('test checkout requires admin authorization for either plan field', async (context) => {
  const fixture = await paymentFixture(context);
  for (const body of [
    { plan: 'test' },
    { tier: 'test' },
    { plan: '1m', tier: 'test' },
    { plan: 'test', tier: '1m' }
  ]) {
    const response = await fixture.request('/api/checkout/create-session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, email: 'buyer@example.com' })
    });
    assert.equal(response.status, 401);
  }
  assert.equal(fixture.requests.length, 0);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM checkout_orders').get().count, 0);
});

test('authenticated test checkout rejects a missing Whop test plan', async (context) => {
  const fixture = await paymentFixture(context, { whopPlans: {} });
  const response = await fixture.request('/api/checkout/create-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-secret': 'test-admin-secret' },
    body: JSON.stringify({ plan: 'test', email: 'buyer@example.com' })
  });
  assert.equal(response.status, 400);
  assert.equal(fixture.requests.length, 0);
});

test('admin test checkout uses Whop and delivers one three-day license after payment', async (context) => {
  const fixture = await paymentFixture(context);
  const email = 'buyer@example.com';
  const response = await fixture.request('/api/checkout/create-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-secret': 'test-admin-secret' },
    body: JSON.stringify({ plan: 'test', email })
  });
  assert.equal(response.status, 201);
  const checkout = await response.json();
  assert.equal(checkout.redirectUrl, 'https://checkout.example.com/pay');
  const { url, options } = fixture.requests[0];
  assert.equal(url, 'https://api.whop.com/api/v1/checkout_configurations');
  assert.equal(options.headers['Idempotency-Key'], `checkout-${checkout.orderId}`);
  assert.deepEqual(JSON.parse(options.body), {
    account_id: 'biz_test',
    variant_id: planIds.WHOP_PLAN_TEST,
    mode: 'payment',
    redirect_url: `https://shop.example.com/payment/success?orderId=${checkout.orderId}`,
    metadata: { orderId: checkout.orderId, plan: 'test', email }
  });
  assert.deepEqual(
    fixture.db.prepare('SELECT tier, expected_amount_eur, currency FROM checkout_orders WHERE order_id = ?')
      .get(checkout.orderId),
    { tier: 'test', expected_amount_eur: 1, currency: 'USD' }
  );
  const request = callbackRequest({ ...checkout, tier: 'test', email });
  const responses = await Promise.all([
    fixture.request('/api/webhooks/whop', request),
    fixture.request('/api/webhooks/whop', request)
  ]);
  assert.deepEqual(responses.map((result) => result.status), [200, 200]);
  await new Promise((resolve) => setImmediate(resolve));
  const license = fixture.db.prepare('SELECT "key", created_at, expires_at FROM licenses').get();
  assert.equal(new Date(license.expires_at) - new Date(license.created_at), 3 * 24 * 60 * 60 * 1000);
  assert.equal(fixture.emails.length, 1);
  assert.equal(fixture.emails[0].to, email);
  assert.match(fixture.emails[0].text, new RegExp(license.key));
  assert.deepEqual(fixture.db.prepare('SELECT amount, currency FROM processed_payments').get(), {
    amount: 1, currency: 'USD'
  });
});

test('Whop API errors do not expose provider response data to the buyer', async (context) => {
  const fixture = await paymentFixture(context, {
    fetchImpl: async () => new Response('provider diagnostic', { status: 422 })
  });
  const response = await fixture.request('/api/checkout/create-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tier: '1m', email: 'buyer@example.com' })
  });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: 'Whop rejected the checkout request.' });
  assert.equal(
    fixture.db.prepare("SELECT count(*) AS count FROM checkout_orders WHERE status = 'pending'").get().count,
    1
  );
});

test('signature verification uses the exact raw body and literal secret', () => {
  const body = Buffer.from('{"type":"payment.succeeded"}');
  const id = 'msg-test';
  const timestamp = '1800000000';
  const digest = createHmac('sha256', webhookSecret)
    .update(`${id}.${timestamp}.`).update(body).digest('base64');
  const now = Number(timestamp) * 1000;
  assert.equal(verifyWhopWebhookSignature(body, id, timestamp, `v1,invalid v1,${digest}`, webhookSecret, now), true);
  assert.equal(verifyWhopWebhookSignature(Buffer.from(`${body} `), id, timestamp, `v1,${digest}`, webhookSecret, now), false);
  assert.equal(verifyWhopWebhookSignature(body, id, timestamp, `v1,${digest}`, webhookSecret, now + 300_001), false);
});

test('webhook rejects missing headers, invalid signatures and expired timestamps', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = await createOrder(fixture);
  for (const header of ['webhook-id', 'webhook-timestamp', 'webhook-signature']) {
    const request = callbackRequest(checkout);
    delete request.headers[header];
    assert.equal((await fixture.request('/api/webhooks/whop', request)).status, 401, header);
  }
  const invalid = callbackRequest(checkout, { signature: 'v1,invalid' });
  assert.equal((await fixture.request('/api/webhooks/whop', invalid)).status, 401);
  const expired = callbackRequest(checkout, {
    timestamp: String(Math.floor(Date.now() / 1000) - 301)
  });
  assert.equal((await fixture.request('/api/webhooks/whop', expired)).status, 401);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
  assert.equal(fixture.emails.length, 0);
});

test('verified payment events without a valid order ID are acknowledged without fulfillment', async (context) => {
  const fixture = await paymentFixture(context);
  const order = { tier: '1m', email: 'buyer@example.com' };
  const requests = [
    callbackRequest(order, { omitMetadata: true }),
    ...[undefined, null, '', 'invalid', 123].map((orderId) => callbackRequest({ ...order, orderId }))
  ];
  for (const request of requests) {
    const response = await fixture.request('/api/webhooks/whop', request);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      received: true, ignored: true, reason: 'missing_order_id'
    });
  }
  const invalidSignature = callbackRequest(order, { signature: 'v1,invalid' });
  assert.equal((await fixture.request('/api/webhooks/whop', invalidSignature)).status, 401);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
  assert.equal(fixture.emails.length, 0);
});

test('recovers a lost pending order and fulfills duplicate webhooks once', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = await createOrder(fixture, '9m');
  fixture.db.prepare('DELETE FROM checkout_orders WHERE order_id = ?').run(checkout.orderId);
  const request = callbackRequest(checkout);
  const responses = await Promise.all([
    fixture.request('/api/webhooks/whop', request),
    fixture.request('/api/webhooks/whop', request),
    fixture.request('/api/webhooks/whop', callbackRequest(checkout, { webhookId: 'msg-recovery-retry' }))
  ]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200, 200]);
  await new Promise((resolve) => setImmediate(resolve));
  const order = fixture.db.prepare(`
    SELECT status, provider_status, email, tier, license_key, email_status
    FROM checkout_orders WHERE order_id = ?
  `).get(checkout.orderId);
  assert.equal(order.status, 'finished');
  assert.equal(order.provider_status, 'paid');
  assert.equal(order.email, checkout.email);
  assert.equal(order.tier, '9m');
  assert.equal(order.email_status, 'sent');
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.emails.length, 1);
  assert.match(fixture.emails[0].text, new RegExp(order.license_key));

  fixture.db.prepare('DELETE FROM checkout_orders WHERE order_id = ?').run(checkout.orderId);
  assert.equal((await fixture.request('/api/webhooks/whop', request)).status, 200);
  assert.equal((await fixture.request('/api/webhooks/whop', callbackRequest(checkout, {
    webhookId: 'msg-after-order-loss'
  }))).status, 200);
  const restored = fixture.db.prepare('SELECT license_key, status, email_status FROM checkout_orders WHERE order_id = ?')
    .get(checkout.orderId);
  assert.deepEqual(restored, { license_key: order.license_key, status: 'finished', email_status: 'sent' });
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.emails.length, 1);
});

test('recovers plan and email from Whop payment details when metadata is missing them', async (context) => {
  const fixture = await paymentFixture(context);
  for (const [index, [tier, id]] of Object.entries([
    ['1m', planIds.WHOP_PLAN_1M], ['6m', planIds.WHOP_PLAN_6M],
    ['9m', planIds.WHOP_PLAN_9M], ['1y', planIds.WHOP_PLAN_1Y],
    ['test', planIds.WHOP_PLAN_TEST]
  ])) {
    const order = { orderId: `ord_${String(Number(index) + 1).repeat(48)}`, tier, email: 'buyer@example.com' };
    const request = callbackRequest(order, {
      omitPlan: true,
      useUserEmail: true,
      ...(Number(index) % 2 ? { planId: id } : { variantId: id })
    });
    assert.equal((await fixture.request('/api/webhooks/whop', request)).status, 200);
    const stored = fixture.db.prepare('SELECT tier, email, status FROM checkout_orders WHERE order_id = ?').get(order.orderId);
    assert.deepEqual(stored, { tier, email: order.email, status: 'finished' });
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 5);
  assert.equal(fixture.emails.length, 5);
});

test('does not recover an order without a valid plan and email', async (context) => {
  const fixture = await paymentFixture(context);
  const order = { orderId: `ord_${'a'.repeat(48)}`, tier: '1m', email: 'buyer@example.com' };
  const missingPlan = callbackRequest(order, { omitPlan: true, variantId: 'plan_unknown' });
  assert.equal((await fixture.request('/api/webhooks/whop', missingPlan)).status, 400);
  const missingEmail = callbackRequest({ ...order, email: '' });
  assert.equal((await fixture.request('/api/webhooks/whop', missingEmail)).status, 400);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM checkout_orders').get().count, 0);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('Gmail webhook logs the HTTP status without the failure response', async (context) => {
  const log = context.mock.method(console, 'error', () => {});
  const body = 'failure details\n' + 'x'.repeat(5000);
  const sendEmail = createEmailSender('', '', {
    gmailWebhookUrl: 'https://mail.example.test',
    fetchImplementation: async () => new Response(body, { status: 503 })
  });
  await assert.rejects(sendEmail({ to: 'buyer@example.com', subject: 'Test', text: 'Test' }), /HTTP 503/);
  assert.ok(log.mock.calls.some((call) => call.arguments[0].includes('HTTP 503')));
  assert.ok(log.mock.calls.every((call) => !call.arguments.includes(body)));
});

test('successful webhook issues one license and email for duplicate event IDs and order IDs', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = await createOrder(fixture, '9m');
  const request = callbackRequest(checkout, { useUserEmail: true });
  const responses = await Promise.all([
    fixture.request('/api/webhooks/whop', request),
    fixture.request('/api/webhooks/whop', request),
    fixture.request('/api/webhooks/whop', callbackRequest(checkout, {
      webhookId: 'msg-second-delivery',
      useUserEmail: true
    }))
  ]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200, 200]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.emails.length, 1);
  assert.equal(fixture.emails[0].to, checkout.email);
  const license = fixture.db.prepare('SELECT "key", expires_at, created_at, payment_provider FROM licenses').get();
  assert.equal(license.payment_provider, 'whop');
  assert.equal(new Date(license.expires_at) - new Date(license.created_at), 270 * 24 * 60 * 60 * 1000);
  assert.match(fixture.emails[0].text, new RegExp(license.key));
  const status = await fixture.request(`/api/checkout/status?order_id=${checkout.orderId}`);
  assert.deepEqual(await status.json(), {
    status: 'finished',
    providerStatus: 'paid',
    licenseKey: license.key,
    downloadUrl: `https://api.example.com/api/checkout/download?order_id=${checkout.orderId}`
  });
});

test('download requires a paid order and serves the installer as setup.exe', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = await createOrder(fixture);
  const urls = ['order_id', 'orderId'].map((param) =>
    `/api/checkout/download?${param}=${checkout.orderId}`
  );
  for (const param of ['order_id', 'orderId']) {
    const unknown = await fixture.request(`/api/checkout/download?${param}=ord_${'a'.repeat(48)}`);
    assert.equal(unknown.status, 404);
  }
  for (const url of urls) {
    assert.equal((await fixture.request(url)).status, 403);
  }
  const pendingStatus = await fixture.request(`/api/checkout/status?order_id=${checkout.orderId}`);
  assert.equal(Object.hasOwn(await pendingStatus.json(), 'downloadUrl'), false);

  assert.equal((await fixture.request('/api/webhooks/whop', callbackRequest(checkout))).status, 200);
  for (const url of urls) {
    const download = await fixture.request(url);
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-disposition'), /attachment; filename="setup\.exe"/);
    assert.equal(download.headers.get('cache-control'), 'no-store');
    assert.equal(await download.text(), 'test installer');
  }

  rmSync(fixture.installerPath);
  assert.equal((await fixture.request(urls[0])).status, 404);
});

test('paid status uses the production download URL when BACKEND_URL is unavailable', async (context) => {
  const fixture = await paymentFixture(context, { backendUrl: '' });
  const checkout = await createOrder(fixture);
  assert.equal((await fixture.request('/api/webhooks/whop', callbackRequest(checkout))).status, 200);
  const status = await fixture.request(`/api/checkout/status?order_id=${checkout.orderId}`);
  const result = await status.json();
  assert.equal(result.downloadUrl, `https://nordicui-api.up.railway.app/api/checkout/download?order_id=${checkout.orderId}`);
});

test('non-payment events are acknowledged without issuing a license', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = await createOrder(fixture, '6m');
  const response = await fixture.request('/api/webhooks/whop', callbackRequest(checkout, {
    type: 'payment.failed'
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await (await fixture.request(`/api/checkout/status?order_id=${checkout.orderId}`)).json(), {
    status: 'pending',
    providerStatus: 'created',
    licenseKey: null
  });
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
  assert.equal(fixture.emails.length, 0);
});

test('failed email delivery retains the license and can be retried safely', async (context) => {
  let attempts = 0;
  let concurrentRelease;
  const concurrentWait = new Promise((resolve) => { concurrentRelease = resolve; });
  const fixture = await paymentFixture(context, {
    sendEmail: async () => {
      attempts += 1;
      throw new Error('temporary email failure');
    }
  });
  const checkout = await createOrder(fixture);
  assert.equal((await fixture.request('/api/webhooks/whop', callbackRequest(checkout))).status, 200);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(attempts, 3);
  const failed = fixture.db.prepare(`
    SELECT status, email_status, license_key FROM checkout_orders WHERE order_id = ?
  `).get(checkout.orderId);
  assert.equal(failed.status, 'finished');
  assert.equal(failed.email_status, 'failed');

  const retry = () => dispatchLicenseEmailWithLock({
    db: fixture.db,
    sendEmail: async () => { attempts += 1; await concurrentWait; },
    orderId: checkout.orderId,
    sleep: async () => {}
  });
  const firstRetry = retry();
  const secondRetry = retry();
  concurrentRelease();
  const results = await Promise.all([firstRetry, secondRetry]);
  assert.equal(results.filter((result) => result.sent).length, 1);
  assert.equal(results.filter((result) => result.skipped).length, 1);
  assert.equal(attempts, 4);
  assert.equal(fixture.db.prepare('SELECT "key" FROM licenses').get().key, failed.license_key);
});
