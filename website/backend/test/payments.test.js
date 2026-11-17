import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import express from 'express';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLicenseDatabase } from '../src/database.js';
import { createPaymentHandlers } from '../src/payments.js';
import { getPaddlePriceConfiguration, getPayPalPriceConfiguration, licenseReference, renewalProof } from '../src/license.js';
import { createAdminTestCheckoutProof } from '../src/admin-test-checkout.js';

const jwtSecret = 'a-test-signing-secret-long-enough-for-tests';
const paddleTransactionId = 'txn_12345678901234567890';
const agentaosSecret = 'agentaos-webhook-secret';
const webhookBody = '{"event":"transaction.completed"}';
function paddleSignature(body, timestamp = Math.floor(Date.now() / 1000)) {
  const hash = createHmac('sha256', 'paddle-webhook-secret')
    .update(`${timestamp}:${body}`)
    .digest('hex');
  return `ts=${timestamp};h1=${hash}`;
}
function agentaosSignature(body) {
  return createHmac('sha256', agentaosSecret).update(body).digest('hex');
}
const paddlePriceTiers = getPaddlePriceConfiguration({
  PADDLE_PRICE_1M: 'pri_01m561f841xt3cr8gey0804ycm',
  PADDLE_PRICE_6M: 'pri_01m561h1d7b1nh80zqd3wtpzpt',
  PADDLE_PRICE_9M: 'pri_01m561hns8f0e0753pap8mh55q',
  PADDLE_PRICE_12M: 'pri_01m561j9anw2bvdhc71vdfpp94'
});
const paypalPrices = getPayPalPriceConfiguration({
  PAYPAL_PRICE_1M: '50.00',
  PAYPAL_PRICE_6M: '250.00',
  PAYPAL_PRICE_9M: '350.00',
  PAYPAL_PRICE_12M: '450.00',
  PAYPAL_CURRENCY: 'EUR'
});

async function paymentFixture(context, {
  paddleEvent,
  paypalOrder,
  sendEmail,
  paddleCustomer = { email: 'buyer@example.com' },
  paypalEnabled = true,
  paddleTestPriceId,
  agentaosWebhookSecret = agentaosSecret,
  agentaosCheckoutUrl = 'https://checkout.agentaos.ai/skinpreview'
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'skinpreview-payments-'));
  const filename = join(directory, 'licenses.db');
  const pythonDb = new Database(filename);
  pythonDb.exec(`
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
  pythonDb.close();
  const db = openLicenseDatabase(filename);
  context.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const emails = [];
  const paddleCustomerLookups = [];
  const emailSender = sendEmail || (async (message) => { emails.push(message); });
  const paddle = {
    webhooks: {
      unmarshal: async (body, secret, signature) => {
        assert.equal(secret, 'paddle-webhook-secret');
        assert.match(signature, /^ts=\d+;h1=[a-f0-9]{64}$/i);
        assert.equal(body, webhookBody);
        return paddleEvent;
      }
    },
    customers: {
      get: async (customerId) => {
        paddleCustomerLookups.push(customerId);
        return paddleCustomer;
      }
    }
  };

  const orders = {
    createOrder: async (request) => {
      orders.createRequest = request;
      return { result: { id: 'ORDER-12345' } };
    },
    getOrder: async ({ id }) => {
      assert.equal(id, 'ORDER-12345');
      return { result: paypalOrder.current };
    },
    captureOrder: async ({ id }) => {
      assert.equal(id, 'ORDER-12345');
      paypalOrder.captureCalls += 1;
      paypalOrder.current.status = 'COMPLETED';
      return { result: paypalOrder.current };
    }
  };

  const handlers = createPaymentHandlers({
    db,
    sendEmail: emailSender,
    jwtSecret,
    paddle,
    paddleWebhookSecret: 'paddle-webhook-secret',
    paddleClientToken: 'test_client_token',
    paddleEnvironment: 'sandbox',
    paddlePriceTiers,
    paddleTestPriceId,
    agentaosWebhookSecret,
    agentaosCheckoutUrl,
    paypalEnabled,
    paypalOrders: paypalEnabled ? orders : null,
    paypalPrices: paypalEnabled ? paypalPrices : new Map(),
    paypalClientId: paypalEnabled ? 'paypal-client-id' : '',
    paypalCurrency: 'USD',
    appUrl: 'http://localhost:5173'
  });

  const app = express();
  app.post('/api/webhooks/agentaos', express.raw({ type: 'application/json' }), (request, response, next) => {
    handlers.agentaosWebhook(request, response).catch(next);
  });
  app.post('/api/paddle-webhook', express.raw({ type: 'application/json' }), (request, response, next) => {
    handlers.paddleWebhook(request, response).catch(next);
  });
  app.use(express.json());
  app.get('/api/payment-config', (request, response) => {
    handlers.getPaymentConfig(request, response);
  });
  app.get('/api/checkout-status', (request, response, next) => {
    handlers.getCheckoutStatus(request, response).catch(next);
  });
  app.post('/api/checkout/paddle', (request, response, next) => {
    handlers.createPaddleCheckout(request, response).catch(next);
  });
  app.post('/api/paypal/create-order', (request, response, next) => {
    handlers.createPayPalOrder(request, response).catch(next);
  });
  app.post('/api/paypal/capture-order', (request, response, next) => {
    handlers.capturePayPalOrder(request, response).catch(next);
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
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  return {
    db,
    emails,
    paddleCustomerLookups,
    orders,
    handlers,
    request: (path, options = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options)
  };
}

test('Paddle payment config includes only a valid server-detected country code', async (context) => {
  const fixture = await paymentFixture(context);
  const withoutCountry = await fixture.request('/api/payment-config');
  const withoutCountryConfig = await withoutCountry.json();
  assert.equal(Object.hasOwn(withoutCountryConfig, 'countryCode'), false);
  assert.equal(withoutCountryConfig.agentaosCheckoutUrl, 'https://checkout.agentaos.ai/skinpreview');

  const vercelCountry = await fixture.request('/api/payment-config', {
    headers: { 'x-vercel-ip-country': 'de' }
  });
  assert.equal((await vercelCountry.json()).countryCode, 'DE');

  const cloudflareCountry = await fixture.request('/api/payment-config', {
    headers: { 'cf-ipcountry': 'fr' }
  });
  assert.equal((await cloudflareCountry.json()).countryCode, 'FR');

  const unknownCountry = await fixture.request('/api/payment-config', {
    headers: { 'x-vercel-ip-country': 'OTHERS' }
  });
  assert.equal(Object.hasOwn(await unknownCountry.json(), 'countryCode'), false);
});

test('Paddle remains available while unconfigured PayPal checkout is disabled', async (context) => {
  const fixture = await paymentFixture(context, { paypalEnabled: false });

  const configResponse = await fixture.request('/api/payment-config');
  const config = await configResponse.json();
  assert.equal(configResponse.status, 200);
  assert.equal(config.paddleEnabled, true);
  assert.equal(config.paddleClientToken, 'test_client_token');
  assert.deepEqual(config.prices, Object.fromEntries(paddlePriceTiers));
  assert.deepEqual(config.paddlePrices, Object.fromEntries(paddlePriceTiers));
  assert.equal(config.paypalEnabled, false);
  assert.equal(config.paypalClientId, null);
  assert.deepEqual(config.paypalPrices, {});

  const paddleCheckout = await fixture.request('/api/checkout/paddle', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tier: '1m' })
  });
  assert.equal(paddleCheckout.status, 200);
  assert.equal((await paddleCheckout.json()).priceId, 'pri_01m561f841xt3cr8gey0804ycm');

  const paypalOrder = await fixture.request('/api/paypal/create-order', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tier: '1m' })
  });
  assert.equal(paypalOrder.status, 503);

  const paypalCapture = await fixture.request('/api/paypal/capture-order', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ orderId: 'ORDER-12345' })
  });
  assert.equal(paypalCapture.status, 503);
});

function paddleEvent({
  id = paddleTransactionId,
  priceId = 'pri_01m561f841xt3cr8gey0804ycm',
  email = 'buyer@example.com',
  customData = null
} = {}) {
  return {
    eventType: 'transaction.completed',
    data: {
      id,
      status: 'completed',
      customerId: 'ctm_123',
      customer: { email },
      customData,
      details: { lineItems: [{ priceId, quantity: 1 }] }
    }
  };
}

test('Paddle webhook validates its signature and issues an idempotent license', async (context) => {
  const fixture = await paymentFixture(context, { paddleEvent: paddleEvent() });
  const request = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'paddle-signature': paddleSignature(webhookBody)
    },
    body: '{"event":"transaction.completed"}'
  };

  const first = await fixture.request('/api/paddle-webhook', request);
  assert.equal(first.status, 200);
  const duplicate = await fixture.request('/api/paddle-webhook', request);
  assert.equal(duplicate.status, 200);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM processed_payments').get().count, 1);
  assert.equal(fixture.db.prepare('SELECT payment_provider FROM licenses').get().payment_provider, 'paddle');
  assert.equal(fixture.db.prepare('SELECT provider_event_id FROM licenses').get().provider_event_id, paddleTransactionId);
  assert.equal(fixture.emails.length, 1);
  assert.equal(fixture.emails[0].to, 'buyer@example.com');
});

test('AgentaOS webhook maps EUR prices, verifies raw-body signatures, and fulfills each plan once', async (context) => {
  const plans = [
    { amount: '59.00', tier: '1m', days: 30 },
    { amount: '295.00', tier: '6m', days: 180 },
    { amount: '413.00', tier: '9m', days: 270 },
    { amount: '531.00', tier: '12m', days: 365 }
  ];

  for (const [index, plan] of plans.entries()) {
    const body = JSON.stringify({
      type: 'payment.succeeded',
      data: {
        id: `agentaos-payment-${index}`,
        amount: { value: plan.amount, currency: 'EUR' },
        customer: { email: 'buyer@example.com' }
      }
    });
    const fixture = await paymentFixture(context);
    const request = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [index === 1 ? 'webhook-signature' : 'x-agentaos-signature']: agentaosSignature(body)
      },
      body
    };

    assert.equal((await fixture.request('/api/webhooks/agentaos', request)).status, 200);
    assert.equal((await fixture.request('/api/webhooks/agentaos', request)).status, 200);
    const checkoutStatus = await fixture.request(
      `/api/checkout-status?provider=agentaos&transactionId=agentaos-payment-${index}`
    );
    const checkoutResult = await checkoutStatus.json();
    assert.equal(checkoutStatus.status, 200);
    assert.equal(checkoutResult.status, 'completed');
    assert.ok(checkoutResult.licenseKey);
    const license = fixture.db.prepare(`
      SELECT "key", email, payment_provider, expires_at, created_at
      FROM licenses
    `).get();
    assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
    assert.equal(license.email, 'buyer@example.com');
    assert.equal(license.payment_provider, 'agentaos');
    assert.equal(
      new Date(license.expires_at).getTime() - new Date(license.created_at).getTime(),
      plan.days * 24 * 60 * 60 * 1000
    );
    assert.equal(fixture.db.prepare('SELECT payment_provider FROM processed_payments').get().payment_provider, 'agentaos');
    assert.equal(fixture.emails.length, 1);
    assert.equal(fixture.emails[0].to, 'buyer@example.com');
    assert.match(fixture.emails[0].text, new RegExp(license.key));
  }
});

test('AgentaOS webhook accepts standard Svix signatures and checkout.completed plan labels', async (context) => {
  const signingSecret = `whsec_${Buffer.from(agentaosSecret).toString('base64')}`;
  const body = JSON.stringify({
    type: 'checkout.completed',
    data: {
      object: {
        id: 'agentaos-checkout-123',
        line_items: [{ name: '6 Months' }],
        customer_details: { email: 'checkout@example.com' }
      }
    }
  });
  const messageId = 'msg_agentaos_123';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', Buffer.from(agentaosSecret))
    .update(`${messageId}.${timestamp}.${body}`)
    .digest('base64');
  const fixture = await paymentFixture(context, {
    agentaosWebhookSecret: signingSecret
  });
  const response = await fixture.request('/api/webhooks/agentaos', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'svix-id': messageId,
      'svix-timestamp': timestamp,
      'svix-signature': `v1,${signature}`
    },
    body
  });

  assert.equal(response.status, 200);
  const license = fixture.db.prepare('SELECT email, expires_at, created_at FROM licenses').get();
  assert.equal(license.email, 'checkout@example.com');
  assert.equal(
    new Date(license.expires_at).getTime() - new Date(license.created_at).getTime(),
    180 * 24 * 60 * 60 * 1000
  );
  assert.equal(fixture.emails[0].to, 'checkout@example.com');
});

test('AgentaOS rejects invalid signatures and non-EUR amounts without issuing a license', async (context) => {
  const body = JSON.stringify({
    type: 'payment.succeeded',
    data: {
      id: 'agentaos-payment-invalid',
      amount: { value: '59.00', currency: 'USD' },
      customer: { email: 'buyer@example.com' }
    }
  });
  const fixture = await paymentFixture(context);
  const response = await fixture.request('/api/webhooks/agentaos', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'webhook-signature': 'invalid'
    },
    body
  });
  assert.equal(response.status, 401);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);

  const validSignatureResponse = await fixture.request('/api/webhooks/agentaos', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-agentaos-signature': agentaosSignature(body)
    },
    body
  });
  assert.equal(validSignatureResponse.status, 400);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('Paddle webhook uses billing email and fetches customer email when omitted', async (context) => {
  const billingEvent = paddleEvent();
  billingEvent.data.customer = null;
  billingEvent.data.customerId = 'ctm_billing';
  billingEvent.data.billingDetails = { email: 'billing@example.com' };
  const billingFixture = await paymentFixture(context, { paddleEvent: billingEvent });
  const billingResponse = await billingFixture.request('/api/paddle-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'paddle-signature': paddleSignature(webhookBody) },
    body: webhookBody
  });
  assert.equal(billingResponse.status, 200);
  assert.equal(billingFixture.db.prepare('SELECT email FROM licenses').get().email, 'billing@example.com');
  assert.equal(billingFixture.emails[0].to, 'billing@example.com');
  assert.deepEqual(billingFixture.paddleCustomerLookups, []);

  const customerEvent = paddleEvent();
  customerEvent.data.customer = null;
  customerEvent.data.customerId = undefined;
  customerEvent.data.customer_id = 'ctm_fetched';
  const customerFixture = await paymentFixture(context, {
    paddleEvent: customerEvent,
    paddleCustomer: { email: 'checkout@example.net' }
  });
  const customerResponse = await customerFixture.request('/api/paddle-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'paddle-signature': paddleSignature(webhookBody) },
    body: webhookBody
  });
  assert.equal(customerResponse.status, 200);
  assert.deepEqual(customerFixture.paddleCustomerLookups, ['ctm_fetched']);
  assert.equal(customerFixture.db.prepare('SELECT email FROM licenses').get().email, 'checkout@example.net');
  assert.equal(customerFixture.emails[0].to, 'checkout@example.net');
});

test('Paddle checkout returns the exact configured one-time price ID for each tier', async (context) => {
  const fixture = await paymentFixture(context);
  const expected = {
    '1m': 'pri_01m561f841xt3cr8gey0804ycm',
    '6m': 'pri_01m561h1d7b1nh80zqd3wtpzpt',
    '9m': 'pri_01m561hns8f0e0753pap8mh55q',
    '12m': 'pri_01m561j9anw2bvdhc71vdfpp94'
  };
  const expectedDescriptions = {
    '1m': 'SkinPreview Studio Pro — 1 Month',
    '6m': 'SkinPreview Studio Pro — 6 Months',
    '9m': 'SkinPreview Studio Pro — 9 Months',
    '12m': 'SkinPreview Studio Pro — 1 Year'
  };

  for (const [tier, priceId] of Object.entries(expected)) {
    const response = await fixture.request('/api/checkout/paddle', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tier })
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      priceId,
      customData: {
        tier,
        product_name: 'SkinPreview Studio Pro License',
        product_description: expectedDescriptions[tier]
      }
    });
  }
});

test('authenticated Paddle checkout pre-fills and signs the server-verified account email', async (context) => {
  const fixture = await paymentFixture(context);
  let checkout;
  await fixture.handlers.createPaddleCheckout({
    body: { tier: '6m' },
    account: { email: 'owner@example.com' }
  }, {
    json: (value) => { checkout = value; }
  });

  const proof = createHmac('sha256', jwtSecret)
    .update('paddle-account:owner@example.com:6m')
    .digest('hex')
    .slice(0, 32);
  assert.equal(checkout.priceId, 'pri_01m561h1d7b1nh80zqd3wtpzpt');
  assert.equal(checkout.customerEmail, 'owner@example.com');
  assert.deepEqual(checkout.customData, {
    tier: '6m',
    product_name: 'SkinPreview Studio Pro License',
    product_description: 'SkinPreview Studio Pro — 6 Months',
    account_email: 'owner@example.com',
    account_proof: proof
  });
});

test('Paddle webhook associates an authenticated purchase using its signed account email', async (context) => {
  const email = 'owner@example.com';
  const proof = createHmac('sha256', jwtSecret)
    .update(`paddle-account:${email}:1m`)
    .digest('hex')
    .slice(0, 32);
  const fixture = await paymentFixture(context, {
    paddleEvent: paddleEvent({
      email: 'different-payer@example.com',
      customData: { tier: '1m', account_email: email, account_proof: proof }
    })
  });

  const response = await fixture.request('/api/paddle-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'paddle-signature': paddleSignature(webhookBody) },
    body: webhookBody
  });
  assert.equal(response.status, 200);
  assert.equal(fixture.db.prepare('SELECT email FROM licenses').get().email, email);
  assert.equal(fixture.emails[0].to, email);
});

test('Paddle rejects an invalid webhook signature without creating a license', async (context) => {
  const fixture = await paymentFixture(context, { paddleEvent: paddleEvent() });
  const response = await fixture.request('/api/paddle-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'paddle-signature': 'invalid' },
    body: '{"event":"transaction.completed"}'
  });
  assert.equal(response.status, 401);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
  assert.equal(fixture.emails.length, 0);
});

test('Paddle rejects a correctly signed webhook outside the five-minute replay window', async (context) => {
  const fixture = await paymentFixture(context, { paddleEvent: paddleEvent() });
  const staleTimestamp = Math.floor(Date.now() / 1000) - 301;
  const response = await fixture.request('/api/paddle-webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'paddle-signature': paddleSignature(webhookBody, staleTimestamp)
    },
    body: webhookBody
  });
  assert.equal(response.status, 401);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('admin Paddle test checkout webhook emails a one-day test license', async (context) => {
  const nonce = '123e4567-e89b-12d3-a456-426614174000';
  const event = paddleEvent({
    customData: {
      plan: 'test_1day',
      days: 1,
      email: 'buyer@example.com',
      isAdminTest: 'true',
      admin_test_checkout: {
        nonce,
        proof: createAdminTestCheckoutProof(nonce, jwtSecret)
      }
    }
  });
  event.data.details.lineItems[0].priceId = 'pri_admin_test_custom';
  const fixture = await paymentFixture(context, {
    paddleEvent: event
  });
  const response = await fixture.request('/api/paddle-webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'paddle-signature': paddleSignature(webhookBody)
    },
    body: webhookBody
  });
  assert.equal(response.status, 200);
  const license = fixture.db.prepare(
    'SELECT "key", expires_at, note FROM licenses'
  ).get();
  assert.equal(license.note, 'Admin €1 Paddle checkout test');
  assert.ok(new Date(license.expires_at).getTime() <= Date.now() + 86400000);
  assert.equal(fixture.emails[0].to, 'buyer@example.com');
  assert.match(fixture.emails[0].text, new RegExp(license.key));
});

test('configured admin test price webhook fulfills the one-day license and email', async (context) => {
  const event = paddleEvent({
    customData: {
      plan: 'test_1day',
      email: 'buyer@example.com',
      isAdminTest: 'true'
    }
  });
  event.data.details.lineItems[0].priceId = 'pri_admin_test';
  const fixture = await paymentFixture(context, {
    paddleEvent: event,
    paddleTestPriceId: 'pri_admin_test'
  });
  const response = await fixture.request('/api/paddle-webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'paddle-signature': paddleSignature(webhookBody)
    },
    body: webhookBody
  });
  assert.equal(response.status, 200);
  const license = fixture.db.prepare('SELECT email, expires_at, note FROM licenses').get();
  assert.equal(license.email, 'buyer@example.com');
  assert.equal(license.note, 'Admin €1 Paddle checkout test');
  assert.ok(new Date(license.expires_at).getTime() <= Date.now() + 86400000);
  assert.equal(fixture.emails[0].to, 'buyer@example.com');
});

test('checkout status rejects malformed Paddle transaction IDs', async (context) => {
  const fixture = await paymentFixture(context);
  const response = await fixture.request('/api/checkout-status?transactionId=%7Btransaction_id%7D');
  assert.equal(response.status, 400);
});

test('checkout status retries failed license email delivery without issuing another key', async (context) => {
  let attempts = 0;
  const fixture = await paymentFixture(context, {
    paddleEvent: paddleEvent(),
    sendEmail: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('temporary email failure');
    }
  });
  const request = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'paddle-signature': paddleSignature(webhookBody)
    },
    body: webhookBody
  };

  assert.equal((await fixture.request('/api/paddle-webhook', request)).status, 200);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.db.prepare('SELECT email_sent FROM processed_payments').get().email_sent, 0);

  const statusResponse = await fixture.request(`/api/checkout-status?transactionId=${paddleTransactionId}`);
  const status = await statusResponse.json();
  assert.equal(statusResponse.status, 200);
  assert.equal(status.status, 'completed');
  assert.equal(status.licenseKey, fixture.db.prepare('SELECT "key" FROM licenses').get().key);
  assert.equal(status.emailMasked, 'b***@example.com');
  assert.equal(status.emailSent, true);

  assert.equal((await fixture.request('/api/paddle-webhook', request)).status, 200);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.db.prepare('SELECT email_sent FROM processed_payments').get().email_sent, 1);
  assert.equal(attempts, 2);
});

test('checkout status masks license keys after the 30-minute reveal window', async (context) => {
  const fixture = await paymentFixture(context, { paddleEvent: paddleEvent() });
  const response = await fixture.request('/api/paddle-webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'paddle-signature': paddleSignature(webhookBody)
    },
    body: webhookBody
  });
  assert.equal(response.status, 200);
  fixture.db.prepare('UPDATE processed_payments SET created_at = ?')
    .run(new Date(Date.now() - 31 * 60 * 1000).toISOString());

  const statusResponse = await fixture.request(
    `/api/checkout-status?transactionId=${paddleTransactionId}`
  );
  const status = await statusResponse.json();
  assert.equal(statusResponse.status, 200);
  assert.equal(status.status, 'completed');
  assert.equal(status.licenseKey, null);
  assert.match(status.message, /Sign in/);
});

test('concurrent checkout-status requests send a license email only once', async (context) => {
  let attempts = 0;
  let markStarted;
  let releaseDelivery;
  const sending = new Promise((resolve) => { markStarted = resolve; });
  const release = new Promise((resolve) => { releaseDelivery = resolve; });
  const fixture = await paymentFixture(context, {
    paddleEvent: paddleEvent(),
    sendEmail: async () => {
      attempts += 1;
      markStarted();
      await release;
    }
  });
  const webhook = fixture.request('/api/paddle-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'paddle-signature': paddleSignature(webhookBody) },
    body: webhookBody
  });

  await sending;
  const statuses = Promise.all([
    fixture.request(`/api/checkout-status?transactionId=${paddleTransactionId}`),
    fixture.request(`/api/checkout-status?transactionId=${paddleTransactionId}`)
  ]);
  releaseDelivery();

  assert.equal((await webhook).status, 200);
  const responses = await statuses;
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.equal(attempts, 1);
  assert.equal(fixture.db.prepare('SELECT email_sent FROM processed_payments').get().email_sent, 1);
});

test('Paddle renewal keeps the existing license owner when the payment email differs', async (context) => {
  const key = 'ABCDE-FGHIJ-KLMNO-PQRST';
  const ownerEmail = 'owner@example.com';
  const reference = licenseReference(key, jwtSecret);
  const proof = renewalProof(ownerEmail, reference, '1m', jwtSecret);
  const fixture = await paymentFixture(context, {
    paddleEvent: paddleEvent({
      id: 'txn_renewal123456789012345',
      email: 'different-payer@example.com',
      customData: { license_ref: reference, renewal_proof: proof }
    })
  });
  const expiry = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString();
  fixture.db.prepare(`
    INSERT INTO licenses ("key", status, expires_at, created_at, email)
    VALUES (?, 'active', ?, ?, ?)
  `).run(key, expiry, new Date().toISOString(), ownerEmail);

  const response = await fixture.request('/api/paddle-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'paddle-signature': paddleSignature(webhookBody) },
    body: webhookBody
  });
  assert.equal(response.status, 200);
  const license = fixture.db.prepare('SELECT email, expires_at, payment_provider FROM licenses WHERE "key" = ?').get(key);
  assert.equal(license.email, ownerEmail);
  assert.equal(license.payment_provider, 'paddle');
  assert.ok(new Date(license.expires_at).getTime() > new Date(expiry).getTime());
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.emails[0].to, ownerEmail);
  assert.match(fixture.emails[0].subject, /renewal/);
});

test('PayPal creates and captures a fixed-price Orders v2 payment once', async (context) => {
  const paypalOrder = {
    captureCalls: 0,
    current: {
      id: 'ORDER-12345',
      status: 'APPROVED',
      payer: { emailAddress: 'buyer@example.com' },
      purchaseUnits: [{
        customId: '',
        amount: { currencyCode: 'EUR', value: '350.00' },
        payments: { captures: [] }
      }]
    }
  };
  const fixture = await paymentFixture(context, { paypalOrder });

  const created = await fixture.request('/api/paypal/create-order', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tier: '9m' })
  });
  assert.equal(created.status, 201);
  assert.deepEqual(await created.json(), { orderId: 'ORDER-12345' });
  const payload = fixture.orders.createRequest.body;
  assert.equal(payload.intent, 'CAPTURE');
  assert.equal(payload.purchaseUnits[0].amount.currencyCode, 'EUR');
  assert.equal(payload.purchaseUnits[0].amount.value, '350.00');
  assert.equal(payload.purchaseUnits[0].description, 'SkinPreview Studio Pro License — 270 days');
  paypalOrder.current.purchaseUnits[0].customId = payload.purchaseUnits[0].customId;
  paypalOrder.current.purchaseUnits[0].payments.captures.push({
    id: 'CAPTURE-123',
    status: 'COMPLETED',
    amount: { currencyCode: 'EUR', value: '350.00' }
  });

  const captureBody = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId: 'ORDER-12345' }) };
  const captured = await fixture.request('/api/paypal/capture-order', captureBody);
  assert.equal(captured.status, 200);
  assert.deepEqual(await captured.json(), { success: true });
  const duplicate = await fixture.request('/api/paypal/capture-order', captureBody);
  assert.equal(duplicate.status, 200);
  assert.equal(paypalOrder.captureCalls, 1);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.db.prepare('SELECT payment_provider FROM licenses').get().payment_provider, 'paypal');
  assert.equal(fixture.db.prepare('SELECT provider_event_id FROM licenses').get().provider_event_id, 'ORDER-12345');
  assert.equal(fixture.emails.length, 1);
});
