import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLicenseDatabase } from '../src/database.js';
import {
  CHECKOUT_TIERS,
  createPayseraSignature,
  createPaymentHandlers,
  decodePayseraData,
  dispatchLicenseEmailWithLock,
  encodePayseraData,
  verifyPayseraSignature
} from '../src/payments.js';

const signPassword = 'paysera-sign-password';

async function paymentFixture(context, { sendEmail } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'nordicui-payments-'));
  const filename = join(directory, 'licenses.db');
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
  const emailSender = typeof sendEmail === 'function'
    ? sendEmail
    : async (message) => { emails.push(message); };
  const handlers = createPaymentHandlers({
    db,
    sendEmail: emailSender,
    payseraProjectId: '123456',
    payseraSignPassword: signPassword,
    payseraTestMode: '1',
    frontendUrl: 'https://shop.example.com',
    backendUrl: 'https://api.example.com',
    sleep: async () => {}
  });
  const app = express();
  app.get('/api/webhooks/paysera', (request, response, next) => {
    handlers.payseraCallback(request, response).catch(next);
  });
  app.post(
    '/api/webhooks/paysera',
    express.urlencoded({ extended: false }),
    express.json({ limit: '64kb' }),
    (request, response, next) => {
    handlers.payseraCallback(request, response).catch(next);
    }
  );
  app.use(express.json());
  app.post('/api/checkout/create-session', (request, response, next) => {
    try {
      handlers.createCheckoutSession(request, response);
    } catch (error) {
      next(error);
    }
  });
  app.get('/api/checkout/status', (request, response, next) => {
    try {
      handlers.getCheckoutStatus(request, response);
    } catch (error) {
      next(error);
    }
  });
  app.post('/api/admin/checkout-orders/:orderId/retry-email', (request, response, next) => {
    handlers.retryLicenseEmail(request, response).catch(next);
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
  context.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
    return new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  });

  return {
    db,
    emails,
    request: (path, options = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options)
  };
}

async function createOrder(fixture, tier = '1m', email = 'buyer@example.com') {
  const response = await fixture.request('/api/checkout/create-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tier, email })
  });
  assert.equal(response.status, 201);
  return { ...(await response.json()), tier };
}

function callbackFields(order, overrides = {}) {
  return {
    projectid: '123456',
    orderid: order.orderId,
    amount: String(Math.round(CHECKOUT_TIERS[order.tier].amount * 100)),
    currency: 'EUR',
    requestid: `request-${order.orderId}`,
    status: '1',
    ...overrides
  };
}

function callbackRequest(fields, signatureOverride) {
  const data = encodePayseraData(fields);
  const body = new URLSearchParams({
    data,
    ss1: signatureOverride ?? createPayseraSignature(data, signPassword)
  });
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  };
}

test('checkout creates unguessable pending orders and signed Paysera URLs for every tier', async (context) => {
  const fixture = await paymentFixture(context);

  for (const [tier, details] of Object.entries(CHECKOUT_TIERS)) {
    const checkout = await createOrder(fixture, tier, `buyer+${tier}@example.com`);
    assert.match(checkout.orderId, /^ord_[a-f0-9]{48}$/);
    assert.ok(!checkout.orderId.includes(`buyer+${tier}@example.com`));

    const redirect = new URL(checkout.redirectUrl);
    assert.equal(redirect.origin, 'https://bank.paysera.com');
    assert.equal(redirect.pathname, '/pay/');
    const data = redirect.searchParams.get('data');
    assert.equal(redirect.searchParams.get('sign'), createPayseraSignature(data, signPassword));
    const params = decodePayseraData(data);
    assert.equal(params.get('projectid'), '123456');
    assert.equal(params.get('orderid'), checkout.orderId);
    assert.equal(params.get('amount'), String(Math.round(details.amount * 100)));
    assert.equal(params.get('currency'), 'EUR');
    assert.equal(params.get('p_email'), `buyer+${tier}@example.com`);
    assert.equal(params.get('accepturl'), `https://shop.example.com/payment/success?order_id=${checkout.orderId}`);
    assert.equal(params.get('cancelurl'), 'https://shop.example.com/payment/cancel');
    assert.equal(params.get('callbackurl'), 'https://api.example.com/api/webhooks/paysera');
    assert.equal(params.get('version'), '1.6');
    assert.equal(params.get('test'), '1');
  }

  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM checkout_orders').get().count, 4);
  assert.equal(
    fixture.db.prepare("SELECT count(*) AS count FROM checkout_orders WHERE status = 'pending'").get().count,
    4
  );
});

test('Paysera signatures reject tampering or omission', () => {
  const data = encodePayseraData({ orderid: 'order-1', amount: '5900' });
  const signature = createPayseraSignature(data, signPassword);
  assert.equal(verifyPayseraSignature(data, signature, signPassword), true);
  assert.equal(verifyPayseraSignature(`${data}x`, signature, signPassword), false);
  assert.equal(verifyPayseraSignature(data, undefined, signPassword), false);
  assert.equal(decodePayseraData(data).get('amount'), '5900');
});

test('GET and POST callbacks require valid signatures and answer OK as plain text', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = await createOrder(fixture);
  const fields = callbackFields(checkout);
  const invalid = await fixture.request('/api/webhooks/paysera', callbackRequest(fields, '0'.repeat(32)));
  assert.equal(invalid.status, 401);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);

  const data = encodePayseraData(fields);
  const query = new URLSearchParams({
    data,
    ss1: createPayseraSignature(data, signPassword)
  });
  const response = await fixture.request(`/api/webhooks/paysera?${query}`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/plain/);
  assert.equal(await response.text(), 'OK');
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
});

test('non-final statuses update state without issuing a license', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = await createOrder(fixture, '6m');
  const response = await fixture.request(
    '/api/webhooks/paysera',
    callbackRequest(callbackFields(checkout, { status: '0' }))
  );
  assert.equal(await response.text(), 'OK');

  const status = await fixture.request(`/api/checkout/status?order_id=${checkout.orderId}`);
  assert.deepEqual(await status.json(), {
    status: 'pending',
    providerStatus: '0',
    licenseKey: null
  });
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('amount and currency mismatches cannot issue a license', async (context) => {
  const fixture = await paymentFixture(context);
  for (const [index, override] of [{ amount: '5899' }, { currency: 'USD' }].entries()) {
    const checkout = await createOrder(fixture, '1m', `buyer${index}@example.com`);
    const response = await fixture.request(
      '/api/webhooks/paysera',
      callbackRequest(callbackFields(checkout, override))
    );
    assert.equal(await response.text(), 'OK');
    const order = fixture.db.prepare(`
      SELECT status, provider_status, license_key FROM checkout_orders WHERE order_id = ?
    `).get(checkout.orderId);
    assert.deepEqual(order, {
      status: 'amount_mismatch',
      provider_status: '1',
      license_key: null
    });
  }
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('concurrent and duplicate callbacks issue one key and send one email', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = await createOrder(fixture, '9m');
  const request = callbackRequest(callbackFields(checkout));
  const responses = await Promise.all([
    fixture.request('/api/webhooks/paysera', request),
    fixture.request('/api/webhooks/paysera', request)
  ]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(
    fixture.db.prepare("SELECT count(*) AS count FROM processed_payments WHERE payment_provider = 'paysera'")
      .get().count,
    1
  );
  assert.equal(fixture.emails.length, 1);
  assert.equal(
    (await fixture.request('/api/webhooks/paysera', request)).status,
    200
  );
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.emails.length, 1);

  const license = fixture.db.prepare('SELECT expires_at, created_at, payment_provider FROM licenses').get();
  assert.equal(license.payment_provider, 'paysera');
  assert.equal(
    new Date(license.expires_at).getTime() - new Date(license.created_at).getTime(),
    270 * 24 * 60 * 60 * 1000
  );
});

test('failed email delivery retains the license and can be retried safely', async (context) => {
  let shouldFail = true;
  let attempts = 0;
  let concurrentRelease;
  const concurrentWait = new Promise((resolve) => { concurrentRelease = resolve; });
  const fixture = await paymentFixture(context, {
    sendEmail: async () => {
      attempts += 1;
      if (shouldFail) throw new Error('temporary email failure');
      await concurrentWait;
    }
  });
  const checkout = await createOrder(fixture);
  await fixture.request('/api/webhooks/paysera', callbackRequest(callbackFields(checkout)));
  assert.equal(attempts, 3);
  const failed = fixture.db.prepare(`
    SELECT status, email_status, license_key FROM checkout_orders WHERE order_id = ?
  `).get(checkout.orderId);
  assert.equal(failed.status, 'finished');
  assert.equal(failed.email_status, 'failed');

  shouldFail = false;
  const firstRetry = dispatchLicenseEmailWithLock({
    db: fixture.db,
    sendEmail: async () => { attempts += 1; await concurrentWait; },
    orderId: checkout.orderId,
    sleep: async () => {}
  });
  const secondRetry = dispatchLicenseEmailWithLock({
    db: fixture.db,
    sendEmail: async () => { attempts += 1; await concurrentWait; },
    orderId: checkout.orderId,
    sleep: async () => {}
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  concurrentRelease();
  const results = await Promise.all([firstRetry, secondRetry]);
  assert.equal(results.filter((result) => result.sent).length, 1);
  assert.equal(results.filter((result) => result.skipped).length, 1);
  assert.equal(attempts, 4);
  assert.equal(fixture.db.prepare('SELECT "key" FROM licenses').get().key, failed.license_key);
});
