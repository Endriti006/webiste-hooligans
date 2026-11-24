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
  createPayseraAccessTokenProvider,
  createPaymentHandlers,
  dispatchLicenseEmailWithLock,
  verifyPayseraWebhookSignature
} from '../src/payments.js';

const clientId = 'paysera-client-id';
const clientSecret = 'paysera-client-secret';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function createPayseraFetch() {
  const requests = [];
  let orderSequence = 0;
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    if (url.includes('/openid-connect/token')) {
      assert.equal(options.method, 'POST');
      return jsonResponse({
        access_token: 'cached-access-token',
        expires_in: 3600,
        token_type: 'Bearer'
      });
    }
    if (url.endsWith('/merchant-order/integration/v1/orders')) {
      orderSequence += 1;
      return jsonResponse({ order_id: `paysera-order-${orderSequence}` }, 201);
    }
    if (url.endsWith('/checkout-payment-link/integration/v1/payment-links')) {
      const order = JSON.parse(options.body);
      return jsonResponse({
        payment_URL: `https://checkout.example.com/${order.order_id}`
      }, 201);
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  return { fetchImpl, requests };
}

async function paymentFixture(context, {
  sendEmail,
  fetchImpl
} = {}) {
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
  const paysera = createPayseraFetch();
  const handlers = createPaymentHandlers({
    db,
    sendEmail: emailSender,
    payseraClientId: clientId,
    payseraClientSecret: clientSecret,
    frontendUrl: 'https://shop.example.com',
    backendUrl: 'https://api.example.com',
    fetchImpl: fetchImpl || paysera.fetchImpl,
    sleep: async () => {}
  });
  const app = express();
  app.post(
    '/api/webhooks/paysera',
    express.raw({ type: 'application/json' }),
    (request, response, next) => {
      handlers.payseraCallback(request, response).catch(next);
    }
  );
  app.use(express.json());
  app.post('/api/checkout/create-session', (request, response, next) => {
    handlers.createCheckoutSession(request, response).catch(next);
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
    payseraRequests: paysera.requests,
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
  const checkout = { ...(await response.json()), tier };
  const order = fixture.db.prepare(`
    SELECT payment_id FROM checkout_orders WHERE order_id = ?
  `).get(checkout.orderId);
  return { ...checkout, payseraOrderId: order.payment_id };
}

function callbackRequest(order, {
  status = 'paid',
  useMerchantOrderId = true,
  callbackId = `callback-${order.orderId}`,
  signatureOverride
} = {}) {
  const payload = {
    data: {
      order: {
        ...(useMerchantOrderId ? { merchant_order_id: order.orderId } : {}),
        paysera_order_id: order.payseraOrderId,
        status
      }
    }
  };
  const body = JSON.stringify(payload);
  const signature = signatureOverride ||
    createHmac('sha256', clientSecret).update(body).digest('hex');
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-paysera-signature': signature,
      'x-paysera-callback-id': callbackId
    },
    body
  };
}

test('checkout creates a merchant order and payment link for every tier', async (context) => {
  const fixture = await paymentFixture(context);

  for (const [tier, details] of Object.entries(CHECKOUT_TIERS)) {
    const checkout = await createOrder(fixture, tier, `buyer+${tier}@example.com`);
    assert.match(checkout.orderId, /^ord_[a-f0-9]{48}$/);
    assert.equal(
      checkout.redirectUrl,
      `https://checkout.example.com/${checkout.payseraOrderId}`
    );

    const orderRequest = fixture.payseraRequests
      .filter((entry) => entry.url.endsWith('/merchant-order/integration/v1/orders'))
      .at(-1);
    assert.equal(orderRequest.options.headers.Authorization, 'Bearer cached-access-token');
    assert.deepEqual(JSON.parse(orderRequest.options.body), {
      redirect_urls: {
        success_url: `https://shop.example.com/payment/success?order_id=${checkout.orderId}`,
        failure_url: `https://shop.example.com/payment/cancel?order_id=${checkout.orderId}`,
        callback_url: 'https://api.example.com/api/webhooks/paysera'
      },
      purchase: {
        reference: checkout.orderId,
        amount: Math.round(details.amount * 100),
        currency: 'EUR'
      }
    });

    const paymentLinkRequest = fixture.payseraRequests
      .filter((entry) => entry.url.endsWith('/checkout-payment-link/integration/v1/payment-links'))
      .at(-1);
    assert.equal(
      paymentLinkRequest.options.headers.Authorization,
      'Bearer cached-access-token'
    );
    assert.deepEqual(JSON.parse(paymentLinkRequest.options.body), {
      order_id: checkout.payseraOrderId,
      name: details.title,
      lifetime: 3600,
      experience: { language: 'en' },
      purchase: { amount: Math.round(details.amount * 100) }
    });
  }

  assert.equal(
    fixture.payseraRequests.filter((entry) => entry.url.includes('/openid-connect/token')).length,
    1
  );
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM checkout_orders').get().count, 4);
  assert.equal(
    fixture.db.prepare("SELECT count(*) AS count FROM checkout_orders WHERE status = 'pending'").get().count,
    4
  );
});

test('OAuth access token is cached and refreshed 60 seconds before expiry', async () => {
  let now = 1_000;
  let tokenNumber = 0;
  const requests = [];
  const getAccessToken = createPayseraAccessTokenProvider({
    clientId,
    clientSecret,
    now: () => now,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      tokenNumber += 1;
      return jsonResponse({ access_token: `token-${tokenNumber}`, expires_in: 120 });
    }
  });

  assert.equal(await getAccessToken(), 'token-1');
  now += 59_999;
  assert.equal(await getAccessToken(), 'token-1');
  now += 1;
  assert.equal(await getAccessToken(), 'token-2');
  assert.equal(requests.length, 2);
  const tokenBody = new URLSearchParams(requests[0].options.body);
  assert.equal(tokenBody.get('grant_type'), 'client_credentials');
  assert.equal(tokenBody.get('client_id'), clientId);
  assert.equal(tokenBody.get('client_secret'), clientSecret);
});

test('webhook HMAC validates the exact raw body and rejects malformed signatures', () => {
  const rawBody = Buffer.from('{"data":{"order":{"status":"paid"}}}');
  const signature = createHmac('sha256', clientSecret).update(rawBody).digest('hex');
  assert.equal(verifyPayseraWebhookSignature(rawBody, signature, clientSecret), true);
  assert.equal(
    verifyPayseraWebhookSignature(Buffer.from(`${rawBody.toString()} `), signature, clientSecret),
    false
  );
  assert.equal(verifyPayseraWebhookSignature(rawBody, undefined, clientSecret), false);
  assert.equal(verifyPayseraWebhookSignature(rawBody, '0'.repeat(64), clientSecret), false);
});

test('invalid webhook signatures return 401 Invalid signature without changing state', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = await createOrder(fixture);
  const response = await fixture.request(
    '/api/webhooks/paysera',
    callbackRequest(checkout, { signatureOverride: '0'.repeat(64) })
  );
  assert.equal(response.status, 401);
  assert.equal(await response.text(), 'Invalid signature');
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('paid webhook fulfills once and can locate the order by either Paysera reference', async (context) => {
  const fixture = await paymentFixture(context);
  const first = await createOrder(fixture, '9m');
  const firstRequest = callbackRequest(first);
  const responses = await Promise.all([
    fixture.request('/api/webhooks/paysera', firstRequest),
    fixture.request('/api/webhooks/paysera', firstRequest)
  ]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.emails.length, 1);

  const firstLicense = fixture.db.prepare(
    'SELECT expires_at, created_at, payment_provider FROM licenses'
  ).get();
  assert.equal(firstLicense.payment_provider, 'paysera');
  assert.equal(
    new Date(firstLicense.expires_at).getTime() - new Date(firstLicense.created_at).getTime(),
    270 * 24 * 60 * 60 * 1000
  );

  const second = await createOrder(fixture, '1m', 'second@example.com');
  const fallback = await fixture.request(
    '/api/webhooks/paysera',
    callbackRequest(second, { useMerchantOrderId: false })
  );
  assert.equal(await fallback.text(), 'OK');
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 2);
  assert.equal(fixture.emails.length, 2);
});

test('non-paid callbacks update provider status without issuing a license', async (context) => {
  const fixture = await paymentFixture(context);
  const checkout = await createOrder(fixture, '6m');
  const response = await fixture.request(
    '/api/webhooks/paysera',
    callbackRequest(checkout, { status: 'pending' })
  );
  assert.equal(await response.text(), 'OK');
  assert.deepEqual(
    (await (await fixture.request(
      `/api/checkout/status?order_id=${checkout.orderId}`
    )).json()),
    {
      status: 'pending',
      providerStatus: 'pending',
      licenseKey: null
    }
  );
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('Paysera 4xx responses fail checkout without exposing response data to the browser', async (context) => {
  const fetchImpl = async (url) => {
    if (url.includes('/openid-connect/token')) {
      return jsonResponse({ access_token: 'token', expires_in: 3600 });
    }
    return new Response('{"error":"invalid_order"}', {
      status: 422,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  const fixture = await paymentFixture(context, { fetchImpl });
  const response = await fixture.request('/api/checkout/create-session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tier: '1m', email: 'buyer@example.com' })
  });
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: 'Paysera rejected the checkout request.'
  });
  assert.equal(
    fixture.db.prepare("SELECT count(*) AS count FROM checkout_orders WHERE status = 'pending'")
      .get().count,
    1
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
  await fixture.request('/api/webhooks/paysera', callbackRequest(checkout));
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
