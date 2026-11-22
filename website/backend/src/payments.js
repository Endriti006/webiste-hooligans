import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { addDays, generateLicenseKey, normalizeEmail, TIERS } from './license.js';
import { licenseEmail } from './email.js';
import { productConfig } from './productConfig.js';

const EMAIL_LOCK_DURATION_MS = 2 * 60 * 1000;
const EMAIL_RETRY_DELAYS_MS = [0, 2_000, 5_000];

export const CHECKOUT_TIERS = Object.freeze(
  Object.fromEntries(
    productConfig.plans.map((plan) => [
      plan.id,
      Object.freeze({
        amount: plan.amount,
        licenseTier: plan.licenseTier,
        title: plan.title
      })
    ])
  )
);

export class PaymentError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function encodePayseraData(payload) {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(payload)) {
    query.set(name, String(value));
  }
  return Buffer.from(query.toString(), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function decodePayseraData(data) {
  if (typeof data !== 'string' || !data) {
    throw new PaymentError(400, 'Paysera callback is missing payment data.');
  }

  const standardBase64 = data.replace(/-/g, '+').replace(/_/g, '/');
  const padding = (4 - (standardBase64.length % 4)) % 4;
  let decoded;
  try {
    decoded = Buffer.from(`${standardBase64}${'='.repeat(padding)}`, 'base64')
      .toString('utf8');
  } catch {
    throw new PaymentError(400, 'Paysera callback contains invalid payment data.');
  }
  if (!decoded || /�/.test(decoded)) {
    throw new PaymentError(400, 'Paysera callback contains invalid payment data.');
  }
  return new URLSearchParams(decoded);
}

export function createPayseraSignature(data, password) {
  return createHash('md5').update(`${data}${password}`).digest('hex');
}

export function verifyPayseraSignature(data, signature, password) {
  if (!password || typeof data !== 'string' || typeof signature !== 'string' ||
      !/^[a-f0-9]{32}$/i.test(signature)) {
    return false;
  }
  const expected = Buffer.from(createPayseraSignature(data, password), 'hex');
  const supplied = Buffer.from(signature, 'hex');
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

function createOrderId() {
  return `ord_${randomBytes(24).toString('hex')}`;
}

function assertAbsoluteHttpUrl(value, message) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new PaymentError(503, message);
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new PaymentError(503, message);
  }
  return url.toString().replace(/\/+$/, '');
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function checkoutOrder(db, orderId) {
  return db.prepare(`
    SELECT order_id, email, tier, expected_amount_eur, currency, status,
      provider_status, payment_id, license_key, email_status, email_locked_until,
      email_sent_at, created_at, updated_at
    FROM checkout_orders
    WHERE order_id = ?
  `).get(orderId);
}

function parseOrderId(value) {
  if (typeof value !== 'string' || !/^ord_[a-f0-9]{48}$/.test(value)) {
    throw new PaymentError(400, 'Enter a valid checkout order ID.');
  }
  return value;
}

function paymentIdFrom(params) {
  const value = params.get('requestid') || params.get('paymentid') || params.get('orderid');
  if (!value || value.length > 128) {
    return null;
  }
  return value;
}

export async function dispatchLicenseEmailWithLock({
  db,
  sendEmail,
  orderId,
  sleep = delay,
  now = () => Date.now()
}) {
  const startedAt = now();
  const claimed = db.prepare(`
    UPDATE checkout_orders
    SET email_status = 'sending',
        email_locked_until = ?,
        updated_at = ?
    WHERE order_id = ?
      AND status = 'finished'
      AND email_status IN ('unsent', 'failed')
      AND (email_locked_until IS NULL OR email_locked_until < ?)
  `).run(
    startedAt + EMAIL_LOCK_DURATION_MS,
    new Date(startedAt).toISOString(),
    orderId,
    startedAt
  );
  if (claimed.changes !== 1) {
    return { sent: false, skipped: true, attempts: 0 };
  }

  const order = checkoutOrder(db, orderId);
  if (!order?.license_key) {
    db.prepare(`
      UPDATE checkout_orders
      SET email_status = 'failed', email_locked_until = NULL, updated_at = ?
      WHERE order_id = ? AND email_status = 'sending'
    `).run(new Date(now()).toISOString(), orderId);
    throw new Error(`Checkout order ${orderId} has no issued license key`);
  }

  let lastError;
  for (let attempt = 0; attempt < EMAIL_RETRY_DELAYS_MS.length; attempt += 1) {
    if (EMAIL_RETRY_DELAYS_MS[attempt] > 0) {
      await sleep(EMAIL_RETRY_DELAYS_MS[attempt]);
    }

    const attemptStartedAt = now();
    const refreshed = db.prepare(`
      UPDATE checkout_orders
      SET email_locked_until = ?, updated_at = ?
      WHERE order_id = ? AND status = 'finished' AND email_status = 'sending'
    `).run(
      attemptStartedAt + EMAIL_LOCK_DURATION_MS,
      new Date(attemptStartedAt).toISOString(),
      orderId
    );
    if (refreshed.changes !== 1) {
      return { sent: false, skipped: true, attempts: attempt };
    }

    try {
      await sendEmail({
        to: order.email,
        ...licenseEmail(order.license_key, false)
      });
      const sentAt = new Date(now()).toISOString();
      const delivered = db.prepare(`
        UPDATE checkout_orders
        SET email_status = 'sent',
            email_locked_until = NULL,
            email_sent_at = ?,
            updated_at = ?
        WHERE order_id = ? AND status = 'finished' AND email_status = 'sending'
      `).run(sentAt, sentAt, orderId);
      if (delivered.changes === 1) {
        db.prepare(`
          UPDATE processed_payments
          SET email_sent = 1
          WHERE payment_provider = 'paysera' AND order_id = ?
        `).run(orderId);
      }
      return { sent: delivered.changes === 1, skipped: false, attempts: attempt + 1 };
    } catch (error) {
      lastError = error;
    }
  }

  const failedAt = new Date(now()).toISOString();
  db.prepare(`
    UPDATE checkout_orders
    SET email_status = 'failed', email_locked_until = NULL, updated_at = ?
    WHERE order_id = ? AND email_status = 'sending'
  `).run(failedAt, orderId);
  console.error(
    `License email delivery failed (paysera, ${orderId}):`,
    lastError instanceof Error ? lastError.message : 'Unknown email provider error'
  );
  return { sent: false, skipped: false, attempts: EMAIL_RETRY_DELAYS_MS.length };
}

function fulfillFinishedPayment(db, params) {
  const orderId = params.get('orderid');
  const paymentId = paymentIdFrom(params);
  if (!paymentId) {
    throw new PaymentError(400, 'Paysera callback is missing a valid payment reference.');
  }

  const transaction = db.transaction(() => {
    const order = checkoutOrder(db, orderId);
    if (!order) {
      return { unknown: true };
    }
    if (order.status !== 'pending') {
      return { duplicate: true, email: order.email, licenseKey: order.license_key };
    }

    const existingPaymentOrder = db.prepare(`
      SELECT order_id FROM checkout_orders WHERE payment_id = ? LIMIT 1
    `).get(paymentId);
    if (existingPaymentOrder && existingPaymentOrder.order_id !== orderId) {
      return { duplicate: true, paymentConflict: true };
    }

    const now = new Date();
    const timestamp = now.toISOString();
    const claimed = db.prepare(`
      UPDATE checkout_orders
      SET status = 'finished',
          provider_status = '1',
          payment_id = ?,
          updated_at = ?
      WHERE order_id = ? AND status = 'pending'
    `).run(paymentId, timestamp, orderId);
    if (claimed.changes !== 1) {
      return { duplicate: true };
    }

    const tier = CHECKOUT_TIERS[order.tier];
    if (!tier || !Object.hasOwn(TIERS, tier.licenseTier)) {
      throw new Error(`Checkout order ${orderId} contains an invalid tier`);
    }
    const licenseKey = generateLicenseKey();
    const expiresAt = addDays(now, TIERS[tier.licenseTier].days).toISOString();
    const amountCents = Number(params.get('amount'));

    db.prepare(`
      INSERT INTO licenses (
        "key", hwid, status, expires_at, created_at, activated_at,
        last_seen_at, activation_count, note, email, payment_provider, provider_event_id
      ) VALUES (?, NULL, 'active', ?, ?, NULL, NULL, 0, ?, ?, 'paysera', ?)
    `).run(
      licenseKey,
      expiresAt,
      timestamp,
      'Purchased via Paysera',
      order.email,
      paymentId
    );
    db.prepare(`
      INSERT INTO processed_payments (
        payment_provider, provider_event_id, license_key, email,
        is_renewal, email_sent, created_at, order_id, amount, currency
      ) VALUES ('paysera', ?, ?, ?, 0, 0, ?, ?, ?, 'EUR')
    `).run(paymentId, licenseKey, order.email, timestamp, orderId, amountCents / 100);
    db.prepare(`
      UPDATE checkout_orders
      SET license_key = ?, updated_at = ?
      WHERE order_id = ?
    `).run(licenseKey, timestamp, orderId);

    return { duplicate: false, email: order.email, licenseKey };
  });

  try {
    return transaction.immediate();
  } catch (error) {
    if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      console.warn(`Rejected duplicate Paysera payment reference: ${paymentId}`);
      return { duplicate: true, paymentConflict: true };
    }
    throw error;
  }
}

function callbackValue(request, name) {
  return request.query?.[name] ?? request.body?.[name];
}

function callbackOk(response) {
  response.status(200).type('text/plain').send('OK');
}

export function createPaymentHandlers({
  db,
  sendEmail,
  payseraProjectId = '',
  payseraSignPassword = '',
  payseraTestMode = '0',
  frontendUrl = '',
  backendUrl = '',
  sleep
}) {
  return {
    createCheckoutSession(request, response) {
      const email = normalizeEmail(request.body?.email);
      const tier = typeof request.body?.tier === 'string' ? request.body.tier : '';
      const checkoutTier = CHECKOUT_TIERS[tier];
      if (!email) {
        throw new PaymentError(400, 'Enter a valid email address.');
      }
      if (!checkoutTier) {
        throw new PaymentError(400, 'Choose a valid license tier.');
      }
      if (!payseraProjectId || !payseraSignPassword) {
        throw new PaymentError(503, 'Paysera checkout is not configured.');
      }
      if (!['0', '1'].includes(String(payseraTestMode))) {
        throw new PaymentError(503, 'PAYSERA_TEST_MODE must be 0 or 1.');
      }

      const safeFrontendUrl = assertAbsoluteHttpUrl(
        frontendUrl,
        'Paysera checkout frontend URL is not configured.'
      );
      const safeBackendUrl = assertAbsoluteHttpUrl(
        backendUrl,
        'Paysera checkout callback URL is not configured.'
      );
      const orderId = createOrderId();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO checkout_orders (
          order_id, email, tier, expected_amount_eur, currency,
          status, provider_status, email_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'EUR', 'pending', 'created', 'unsent', ?, ?)
      `).run(orderId, email, tier, checkoutTier.amount, now, now);

      const data = encodePayseraData({
        projectid: payseraProjectId,
        orderid: orderId,
        amount: Math.round(checkoutTier.amount * 100),
        currency: 'EUR',
        p_email: email,
        accepturl: `${safeFrontendUrl}/payment/success?order_id=${encodeURIComponent(orderId)}`,
        cancelurl: `${safeFrontendUrl}/payment/cancel`,
        callbackurl: `${safeBackendUrl}/api/webhooks/paysera`,
        version: '1.6',
        test: String(payseraTestMode)
      });
      const sign = createPayseraSignature(data, payseraSignPassword);
      response.status(201).json({
        redirectUrl: `https://bank.paysera.com/pay/?data=${data}&sign=${sign}`,
        orderId
      });
    },

    getCheckoutStatus(request, response) {
      const orderId = parseOrderId(request.query?.order_id);
      const order = checkoutOrder(db, orderId);
      if (!order) {
        throw new PaymentError(404, 'Checkout order not found.');
      }
      response.json({
        status: order.status,
        providerStatus: order.provider_status,
        licenseKey: order.status === 'finished' ? order.license_key : null
      });
    },

    async payseraCallback(request, response) {
      if (!payseraSignPassword) {
        throw new PaymentError(503, 'Paysera callbacks are not configured.');
      }
      const data = callbackValue(request, 'data');
      const signature = callbackValue(request, 'ss1');
      if (!verifyPayseraSignature(data, signature, payseraSignPassword)) {
        console.warn('Rejected Paysera callback with an invalid signature.');
        throw new PaymentError(401, 'Invalid Paysera callback signature.');
      }

      const params = decodePayseraData(data);
      const orderId = parseOrderId(params.get('orderid'));
      const order = checkoutOrder(db, orderId);
      if (!order) {
        console.warn(`Ignoring Paysera callback for unknown order ID: ${orderId}`);
        callbackOk(response);
        return;
      }

      const providerStatus = params.get('status') || 'unknown';
      if (providerStatus !== '1') {
        db.prepare(`
          UPDATE checkout_orders
          SET provider_status = ?, updated_at = ?
          WHERE order_id = ? AND status = 'pending'
        `).run(providerStatus, new Date().toISOString(), orderId);
        callbackOk(response);
        return;
      }

      const amountCents = Number(params.get('amount'));
      const currency = (params.get('currency') || '').toUpperCase();
      const expectedAmountCents = Math.round(order.expected_amount_eur * 100);
      if (!Number.isInteger(amountCents) ||
          amountCents !== expectedAmountCents ||
          currency !== order.currency.toUpperCase()) {
        db.prepare(`
          UPDATE checkout_orders
          SET status = 'amount_mismatch',
              provider_status = '1',
              updated_at = ?
          WHERE order_id = ? AND status = 'pending'
        `).run(new Date().toISOString(), orderId);
        console.warn(`Paysera amount or currency mismatch for order ${orderId}`);
        callbackOk(response);
        return;
      }

      const fulfillment = fulfillFinishedPayment(db, params);
      if (!fulfillment.unknown && !fulfillment.paymentConflict) {
        await dispatchLicenseEmailWithLock({
          db,
          sendEmail,
          orderId,
          ...(sleep ? { sleep } : {})
        });
      }
      callbackOk(response);
    },

    async retryLicenseEmail(request, response) {
      const orderId = parseOrderId(request.params?.orderId);
      const order = checkoutOrder(db, orderId);
      if (!order) {
        throw new PaymentError(404, 'Checkout order not found.');
      }
      if (order.status !== 'finished' || !order.license_key) {
        throw new PaymentError(409, 'This checkout does not have an issued license.');
      }
      const delivery = await dispatchLicenseEmailWithLock({
        db,
        sendEmail,
        orderId,
        ...(sleep ? { sleep } : {})
      });
      response.json(delivery);
    }
  };
}
