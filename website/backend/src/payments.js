import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { addDays, generateLicenseKey, normalizeEmail, TIERS } from './license.js';
import { licenseEmail } from './email.js';

const EMAIL_LOCK_DURATION_MS = 2 * 60 * 1000;
const EMAIL_RETRY_DELAYS_MS = [0, 2_000, 5_000];

export const CHECKOUT_TIERS = Object.freeze({
  '1m': { amount: 59, licenseTier: '1m' },
  '6m': { amount: 295, licenseTier: '6m' },
  '9m': { amount: 413, licenseTier: '9m' },
  '1y': { amount: 531, licenseTier: '12m' }
});

export class PaymentError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sortedJsonValue(value) {
  if (Array.isArray(value)) {
    return value.map(sortedJsonValue);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortedJsonValue(value[key])])
    );
  }
  return value;
}

export function sortedPaymentJson(payload) {
  return JSON.stringify(sortedJsonValue(payload));
}

export function createNowPaymentsSignature(payload, secret) {
  return createHmac('sha512', secret)
    .update(sortedPaymentJson(payload))
    .digest('hex');
}

export function verifyNowPaymentsSignature(payload, signature, secret) {
  if (!secret || typeof signature !== 'string' || !/^[a-f0-9]{128}$/i.test(signature)) {
    return false;
  }
  const expected = Buffer.from(createNowPaymentsSignature(payload, secret), 'hex');
  const supplied = Buffer.from(signature, 'hex');
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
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

function paymentIdFrom(payload) {
  const value = payload?.payment_id;
  if ((typeof value !== 'string' && typeof value !== 'number') ||
      !String(value) ||
      String(value).length > 128) {
    return null;
  }
  return String(value);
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
          WHERE payment_provider = 'nowpayments' AND order_id = ?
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
    `License email delivery failed (nowpayments, ${orderId}):`,
    lastError instanceof Error ? lastError.message : 'Unknown email provider error'
  );
  return { sent: false, skipped: false, attempts: EMAIL_RETRY_DELAYS_MS.length };
}

function fulfillFinishedPayment(db, payload) {
  const orderId = payload.order_id;
  const paymentId = paymentIdFrom(payload);
  if (!paymentId) {
    throw new PaymentError(400, 'NOWPayments webhook is missing a valid payment ID.');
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
          provider_status = 'finished',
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
    const amount = Number(payload.price_amount);
    const currency = String(payload.price_currency).toLowerCase();

    db.prepare(`
      INSERT INTO licenses (
        "key", hwid, status, expires_at, created_at, activated_at,
        last_seen_at, activation_count, note, email, payment_provider, provider_event_id
      ) VALUES (?, NULL, 'active', ?, ?, NULL, NULL, 0, ?, ?, 'nowpayments', ?)
    `).run(
      licenseKey,
      expiresAt,
      timestamp,
      'Purchased via NOWPayments',
      order.email,
      paymentId
    );
    db.prepare(`
      INSERT INTO processed_payments (
        payment_provider, provider_event_id, license_key, email,
        is_renewal, email_sent, created_at, order_id, amount, currency
      ) VALUES ('nowpayments', ?, ?, ?, 0, 0, ?, ?, ?, ?)
    `).run(paymentId, licenseKey, order.email, timestamp, orderId, amount, currency);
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
      console.warn(`Rejected duplicate NOWPayments payment ID: ${paymentId}`);
      return { duplicate: true, paymentConflict: true };
    }
    throw error;
  }
}

export function createPaymentHandlers({
  db,
  sendEmail,
  nowpaymentsApiKey = '',
  nowpaymentsIpnSecret = '',
  nowpaymentsApiBase = 'https://api.nowpayments.io/v1',
  publicBaseUrl = '',
  fetchImpl = globalThis.fetch,
  sleep
}) {
  const apiBase = nowpaymentsApiBase.replace(/\/+$/, '');

  return {
    async createNowPaymentsCheckout(request, response) {
      const email = normalizeEmail(request.body?.email);
      const tier = typeof request.body?.tier === 'string' ? request.body.tier : '';
      const checkoutTier = CHECKOUT_TIERS[tier];
      if (!email) {
        throw new PaymentError(400, 'Enter a valid email address.');
      }
      if (!checkoutTier) {
        throw new PaymentError(400, 'Choose a valid license tier.');
      }
      if (!nowpaymentsApiKey) {
        throw new PaymentError(503, 'NOWPayments checkout is not configured.');
      }
      if (typeof fetchImpl !== 'function') {
        throw new PaymentError(503, 'NOWPayments checkout is not available.');
      }

      const baseUrl = assertAbsoluteHttpUrl(
        publicBaseUrl,
        'NOWPayments checkout public URL is not configured.'
      );
      assertAbsoluteHttpUrl(
        apiBase,
        'NOWPayments API base URL is invalid.'
      );
      const orderId = createOrderId();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO checkout_orders (
          order_id, email, tier, expected_amount_eur, currency,
          status, provider_status, email_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'eur', 'pending', 'created', 'unsent', ?, ?)
      `).run(orderId, email, tier, checkoutTier.amount, now, now);

      let invoiceResponse;
      try {
        invoiceResponse = await fetchImpl(`${apiBase}/invoice`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': nowpaymentsApiKey
          },
          body: JSON.stringify({
            price_amount: checkoutTier.amount,
            price_currency: 'eur',
            order_id: orderId,
            order_description: 'SkinPreview Studio Pro License',
            ipn_callback_url: `${baseUrl}/api/webhooks/nowpayments`,
            success_url: `${baseUrl}/?checkout=success&order_id=${encodeURIComponent(orderId)}`,
            cancel_url: `${baseUrl}/?checkout=cancelled`
          })
        });
      } catch (error) {
        console.error('NOWPayments invoice request failed:', error);
        throw new PaymentError(502, 'Could not start secure checkout. Please try again.');
      }

      if (!invoiceResponse?.ok) {
        console.error(`NOWPayments invoice request returned status ${invoiceResponse?.status}.`);
        throw new PaymentError(502, 'Could not start secure checkout. Please try again.');
      }
      let invoice;
      try {
        invoice = await invoiceResponse.json();
      } catch (error) {
        console.error('NOWPayments returned an invalid invoice response:', error);
        throw new PaymentError(502, 'Could not start secure checkout. Please try again.');
      }
      const invoiceUrl = typeof invoice?.invoice_url === 'string'
        ? invoice.invoice_url
        : '';
      try {
        assertAbsoluteHttpUrl(invoiceUrl, 'NOWPayments returned an invalid invoice URL.');
      } catch {
        throw new PaymentError(502, 'Could not start secure checkout. Please try again.');
      }

      response.status(201).json({ invoiceUrl, orderId });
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

    async nowPaymentsWebhook(request, response) {
      if (!nowpaymentsIpnSecret) {
        throw new PaymentError(503, 'NOWPayments webhooks are not configured.');
      }

      let payload;
      try {
        const rawBody = Buffer.isBuffer(request.body)
          ? request.body.toString('utf8')
          : typeof request.body === 'string'
            ? request.body
            : JSON.stringify(request.body);
        payload = JSON.parse(rawBody);
      } catch {
        throw new PaymentError(400, 'Invalid NOWPayments webhook payload.');
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new PaymentError(400, 'Invalid NOWPayments webhook payload.');
      }
      if (!verifyNowPaymentsSignature(
        payload,
        request.headers?.['x-nowpayments-sig'],
        nowpaymentsIpnSecret
      )) {
        console.warn('Rejected NOWPayments webhook with an invalid signature.');
        throw new PaymentError(401, 'Invalid NOWPayments webhook signature.');
      }

      const orderId = typeof payload.order_id === 'string' ? payload.order_id : '';
      let order;
      try {
        order = checkoutOrder(db, parseOrderId(orderId));
      } catch {
        console.warn(`Ignoring NOWPayments webhook for invalid order ID: ${orderId}`);
        response.json({ received: true });
        return;
      }
      if (!order) {
        console.warn(`Ignoring NOWPayments webhook for unknown order ID: ${orderId}`);
        response.json({ received: true });
        return;
      }

      const providerStatus = typeof payload.payment_status === 'string'
        ? payload.payment_status.toLowerCase()
        : '';
      const now = new Date().toISOString();
      if (providerStatus !== 'finished') {
        db.prepare(`
          UPDATE checkout_orders
          SET provider_status = ?, updated_at = ?
          WHERE order_id = ? AND status = 'pending'
        `).run(providerStatus || 'unknown', now, orderId);
        response.json({ received: true });
        return;
      }

      const priceAmount = Number(payload.price_amount);
      const payAmount = Number(payload.pay_amount);
      const actuallyPaid = Number(payload.actually_paid);
      const expectedCurrency = String(payload.price_currency).toLowerCase();
      const amountMatches = Number.isFinite(priceAmount) &&
        expectedCurrency === order.currency.toLowerCase() &&
        priceAmount >= order.expected_amount_eur - 0.01 &&
        Number.isFinite(payAmount) &&
        payAmount > 0 &&
        Number.isFinite(actuallyPaid) &&
        actuallyPaid >= payAmount * 0.995;

      if (!amountMatches) {
        const mismatched = db.prepare(`
          UPDATE checkout_orders
          SET status = 'amount_mismatch',
              provider_status = 'finished',
              updated_at = ?
          WHERE order_id = ? AND status = 'pending'
        `).run(now, orderId);
        if (mismatched.changes === 1) {
          console.warn(
            `NOWPayments security alert: amount or currency mismatch for order ${orderId}`
          );
        }
        response.json({ received: true });
        return;
      }

      const fulfillment = fulfillFinishedPayment(db, payload);
      if (!fulfillment.paymentConflict) {
        await dispatchLicenseEmailWithLock({
          db,
          sendEmail,
          orderId,
          ...(sleep ? { sleep } : {})
        });
      }
      response.json({ received: true });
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
