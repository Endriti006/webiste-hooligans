import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLicenseDatabase } from '../src/database.js';
import {
  CHECKOUT_TIERS,
  createPaymentHandlers,
  dispatchLicenseEmailWithLock,
  verifyNowPaymentsSignature
} from '../src/payments.js';

const ipnSecret = 'nowpayments-ipn-secret';

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value).sort().map((key) => [key, sortValue(value[key])])
    );
  }
  return value;
}

function sign(payload, secret = ipnSecret) {
  return createHmac('sha512', secret)
    .update(JSON.stringify(sortValue(payload)))
    .digest('hex');
}

function webhookRequest(payload, signature = sign(payload)) {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-nowpayments-sig': signature
    },
    body: JSON.stringify(payload)
  };
}

async function paymentFixture(context, {
  sendEmail,
  fetchImpl
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'skinpreview-payments-'));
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
  const invoiceRequests = [];
  const emailSender = typeof sendEmail === 'function'
    ? sendEmail
    : async (message) => { emails.push(message); };
  const invoiceFetch = typeof fetchImpl === 'function'
    ? fetchImpl
    : async (url, options) => {
        invoiceRequests.push({ url, ...JSON.parse(options.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            invoice_url: `https://pay.nowpayments.io/${JSON.parse(options.body).order_id}`
          })
        };
      };
  const handlers = createPaymentHandlers({
    db,
    sendEmail: emailSender,
    nowpaymentsApiKey: 'api-key',
    nowpaymentsIpnSecret: ipnSecret,
    nowpaymentsApiBase: 'https://api.nowpayments.io/v1',
    publicBaseUrl: 'https://shop.example.com',
    fetchImpl: invoiceFetch,
    sleep: async () => {}
  });
  const app = express();
  app.post('/api/webhooks/nowpayments', express.raw({ type: 'application/json' }), (request, response, next) => {
    handlers.nowPaymentsWebhook(request, response).catch(next);
  });
  app.use(express.json());
  app.post('/api/checkout/nowpayments', (request, response, next) => {
    handlers.createNowPaymentsCheckout(request, response).catch(next);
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
    invoiceRequests,
    request: (path, options = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options)
  };
}

async function createOrder(fixture, tier = '1m', email = 'buyer@example.com') {
  const response = await fixture.request('/api/checkout/nowpayments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tier, email })
  });
  assert.equal(response.status, 201);
  return response.json();
}

function finishedPayload(order, overrides = {}) {
  return {
    payment_id: `payment-${order.orderId}`,
    order_id: order.orderId,
    payment_status: 'finished',
    price_amount: CHECKOUT_TIERS[order.tier].amount,
    price_currency: 'eur',
    pay_amount: 0.002,
    actually_paid: 0.002,
    ...overrides
  };
}

test('checkout creates unguessable orders and maps all NOWPayments invoice tiers', async (context) => {
  const fixture = await paymentFixture(context);
  const expectedTiers = Object.entries(CHECKOUT_TIERS);

  for (const [tier, details] of expectedTiers) {
    const email = `buyer+${tier}@example.com`;
    const checkout = await createOrder(fixture, tier, email);
    assert.match(checkout.orderId, /^ord_[a-f0-9]{48}$/);
    assert.ok(!checkout.orderId.includes(email));
    const invoice = fixture.invoiceRequests.at(-1);
    assert.equal(invoice.url, 'https://api.nowpayments.io/v1/invoice');
    assert.equal(invoice.price_amount, details.amount);
    assert.equal(invoice.price_currency, 'eur');
    assert.equal(invoice.order_id, checkout.orderId);
    assert.equal(invoice.order_description, 'SkinPreview Studio Pro License');
    assert.equal(invoice.ipn_callback_url, 'https://shop.example.com/api/webhooks/nowpayments');
    assert.equal(
      invoice.success_url,
      `https://shop.example.com/?checkout=success&order_id=${checkout.orderId}`
    );
    assert.equal(invoice.cancel_url, 'https://shop.example.com/?checkout=cancelled');
  }

  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM checkout_orders').get().count, 4);
});

test('NOWPayments signatures use recursively sorted HMAC-SHA512 and reject tampering or omission', () => {
  const payload = {
    z: 1,
    nested: { z: 2, a: { c: 3, b: 4 } },
    array: [{ z: 5, a: 6 }]
  };
  const signature = sign(payload);
  assert.equal(verifyNowPaymentsSignature(payload, signature, ipnSecret), true);
  assert.equal(verifyNowPaymentsSignature({ ...payload, z: 2 }, signature, ipnSecret), false);
  assert.equal(verifyNowPaymentsSignature(payload, undefined, ipnSecret), false);
});

test('webhook rejects a missing or invalid signature before changing checkout state', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = { ...(await createOrder(fixture)), tier: '1m' };
  const payload = finishedPayload(checkout);

  const missing = await fixture.request('/api/webhooks/nowpayments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  assert.equal(missing.status, 401);
  const tampered = await fixture.request(
    '/api/webhooks/nowpayments',
    webhookRequest({ ...payload, price_amount: 58 }, sign(payload))
  );
  assert.equal(tampered.status, 401);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('intermediate statuses update polling state without issuing a license', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = { ...(await createOrder(fixture, '6m')), tier: '6m' };

  for (const providerStatus of ['confirming', 'confirmed', 'partially_paid']) {
    const payload = {
      order_id: checkout.orderId,
      payment_id: `payment-${providerStatus}`,
      payment_status: providerStatus
    };
    assert.equal(
      (await fixture.request('/api/webhooks/nowpayments', webhookRequest(payload))).status,
      200
    );
    const response = await fixture.request(
      `/api/checkout/status?order_id=${encodeURIComponent(checkout.orderId)}`
    );
    assert.deepEqual(await response.json(), {
      status: 'pending',
      providerStatus,
      licenseKey: null
    });
  }
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('only a finished payment with the expected and actually paid amount issues a license', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = { ...(await createOrder(fixture, '9m')), tier: '9m' };
  const finished = finishedPayload(checkout);
  const response = await fixture.request('/api/webhooks/nowpayments', webhookRequest(finished));
  assert.equal(response.status, 200);

  const statusResponse = await fixture.request(
    `/api/checkout/status?order_id=${encodeURIComponent(checkout.orderId)}`
  );
  const status = await statusResponse.json();
  assert.equal(status.status, 'finished');
  assert.equal(status.providerStatus, 'finished');
  assert.ok(status.licenseKey);
  const license = fixture.db.prepare('SELECT expires_at, created_at, payment_provider FROM licenses').get();
  assert.equal(license.payment_provider, 'nowpayments');
  assert.equal(
    new Date(license.expires_at).getTime() - new Date(license.created_at).getTime(),
    270 * 24 * 60 * 60 * 1000
  );
  assert.equal(fixture.emails.length, 1);
});

test('underpaid and insufficient actually-paid webhooks become amount mismatches', async (context) => {
  const fixture = await paymentFixture(context);
  const cases = [
    { price_amount: 58.98 },
    { actually_paid: 0.001 }
  ];

  for (const [index, override] of cases.entries()) {
    const checkout = { ...(await createOrder(fixture)), tier: '1m' };
    const payload = finishedPayload(checkout, {
      payment_id: `payment-mismatch-${index}`,
      ...override
    });
    assert.equal(
      (await fixture.request('/api/webhooks/nowpayments', webhookRequest(payload))).status,
      200
    );
    const order = fixture.db.prepare(`
      SELECT status, provider_status, license_key FROM checkout_orders WHERE order_id = ?
    `).get(checkout.orderId);
    assert.deepEqual(order, {
      status: 'amount_mismatch',
      provider_status: 'finished',
      license_key: null
    });
  }
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('concurrent and duplicate finished IPNs issue one key and send one email', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = { ...(await createOrder(fixture)), tier: '1m' };
  const request = webhookRequest(finishedPayload(checkout));
  const responses = await Promise.all([
    fixture.request('/api/webhooks/nowpayments', request),
    fixture.request('/api/webhooks/nowpayments', request)
  ]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);

  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(
    fixture.db.prepare("SELECT count(*) AS count FROM processed_payments WHERE payment_provider = 'nowpayments'")
      .get().count,
    1
  );
  assert.equal(fixture.emails.length, 1);
  assert.equal(
    (await fixture.request('/api/webhooks/nowpayments', request)).status,
    200
  );
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.emails.length, 1);
});

test('email locking prevents concurrent delivery and failed delivery can be retried', async (context) => {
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
  const checkout = { ...(await createOrder(fixture, '1m')), tier: '1m' };

  await fixture.request(
    '/api/webhooks/nowpayments',
    webhookRequest(finishedPayload(checkout))
  );
  assert.equal(attempts, 3);
  const failed = fixture.db.prepare(`
    SELECT status, email_status, license_key FROM checkout_orders WHERE order_id = ?
  `).get(checkout.orderId);
  assert.equal(failed.status, 'finished');
  assert.equal(failed.email_status, 'failed');
  const originalKey = failed.license_key;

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
  assert.equal(
    fixture.db.prepare('SELECT email_status FROM checkout_orders WHERE order_id = ?')
      .get(checkout.orderId).email_status,
    'sent'
  );
  assert.equal(
    fixture.db.prepare('SELECT "key" FROM licenses').get().key,
    originalKey
  );
});
