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

const webhookSecret = 'agentaos-webhook-secret';

function sign(body, secret = webhookSecret) {
  return createHmac('sha256', secret).update(body).digest('hex');
}

async function paymentFixture(context, {
  sendEmail,
  agentaosWebhookSecret = webhookSecret,
  agentaosCheckoutUrl = 'https://checkout.agentaos.ai/skinpreview'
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
  const emailSender = typeof sendEmail === 'function'
    ? sendEmail
    : async (message) => { emails.push(message); };
  const handlers = createPaymentHandlers({
    db,
    sendEmail: emailSender,
    agentaosWebhookSecret,
    agentaosCheckoutUrl
  });
  const app = express();
  app.post('/api/webhooks/agentaos', express.raw({ type: 'application/json' }), (request, response, next) => {
    handlers.agentaosWebhook(request, response).catch(next);
  });
  app.use(express.json());
  app.get('/api/payment-config', (request, response) => handlers.getPaymentConfig(request, response));
  app.get('/api/checkout-status', (request, response, next) => {
    handlers.getCheckoutStatus(request, response).catch(next);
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

function agentaosRequest(body, signature = sign(body)) {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-agentaos-signature': signature
    },
    body
  };
}

test('payment configuration exposes the configured AgentaOS checkout URL', async (context) => {
  const fixture = await paymentFixture(context);
  const response = await fixture.request('/api/payment-config');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    agentaosCheckoutUrl: 'https://checkout.agentaos.ai/skinpreview'
  });
});

test('AgentaOS webhook maps EUR prices, verifies raw-body signatures, and fulfills each plan once', async (context) => {
  const plans = [
    { amount: '59.00', days: 30 },
    { amount: '295.00', days: 180 },
    { amount: '413.00', days: 270 },
    { amount: '531.00', days: 365 }
  ];

  for (const [index, plan] of plans.entries()) {
    const paymentId = `agentaos-payment-${index}`;
    const body = JSON.stringify({
      type: 'payment.succeeded',
      data: {
        id: paymentId,
        amount: { value: plan.amount, currency: 'EUR' },
        customer: { email: 'buyer@example.com' }
      }
    });
    const fixture = await paymentFixture(context);
    const request = agentaosRequest(body);

    assert.equal((await fixture.request('/api/webhooks/agentaos', request)).status, 200);
    assert.equal((await fixture.request('/api/webhooks/agentaos', request)).status, 200);
    const statusResponse = await fixture.request(
      `/api/checkout-status?provider=agentaos&transactionId=${paymentId}`
    );
    const status = await statusResponse.json();
    assert.equal(statusResponse.status, 200);
    assert.equal(status.status, 'completed');
    assert.ok(status.licenseKey);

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
    assert.equal(fixture.emails.length, 1);
    assert.equal(fixture.emails[0].to, 'buyer@example.com');
    assert.match(fixture.emails[0].text, new RegExp(license.key));
  }
});

test('AgentaOS webhook accepts Svix signatures and checkout.completed plan labels', async (context) => {
  const secret = `whsec_${Buffer.from(webhookSecret).toString('base64')}`;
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
  const signature = createHmac('sha256', Buffer.from(webhookSecret))
    .update(`${messageId}.${timestamp}.${body}`)
    .digest('base64');
  const fixture = await paymentFixture(context, { agentaosWebhookSecret: secret });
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
  const invalidSignature = await fixture.request(
    '/api/webhooks/agentaos',
    agentaosRequest(body, 'invalid')
  );
  assert.equal(invalidSignature.status, 401);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);

  const validSignature = await fixture.request('/api/webhooks/agentaos', agentaosRequest(body));
  assert.equal(validSignature.status, 400);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('AgentaOS checkout status retries a failed license email without issuing another key', async (context) => {
  let attempts = 0;
  const emails = [];
  const fixture = await paymentFixture(context, {
    sendEmail: async (message) => {
      attempts += 1;
      if (attempts === 1) throw new Error('temporary email failure');
      emails.push(message);
    }
  });
  const paymentId = 'agentaos-payment-email-retry';
  const body = JSON.stringify({
    type: 'payment.succeeded',
    data: {
      id: paymentId,
      amount: { value: '59.00', currency: 'EUR' },
      customer_email: 'buyer@example.com'
    }
  });

  assert.equal((await fixture.request('/api/webhooks/agentaos', agentaosRequest(body))).status, 200);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
  assert.equal(fixture.db.prepare('SELECT email_sent FROM processed_payments').get().email_sent, 0);
  const statusResponse = await fixture.request(
    `/api/checkout-status?transactionId=${paymentId}`
  );
  const status = await statusResponse.json();
  assert.equal(statusResponse.status, 200);
  assert.equal(status.status, 'completed');
  assert.equal(status.emailSent, true);
  assert.equal(attempts, 2);
  assert.equal(emails.length, 1);
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 1);
});

test('checkout status rejects non-AgentaOS providers and malformed transaction IDs', async (context) => {
  const fixture = await paymentFixture(context);
  const unsupported = await fixture.request('/api/checkout-status?provider=legacy&transactionId=id-12345');
  assert.equal(unsupported.status, 400);
  const malformed = await fixture.request('/api/checkout-status?transactionId=%7Btransaction_id%7D');
  assert.equal(malformed.status, 400);
});
