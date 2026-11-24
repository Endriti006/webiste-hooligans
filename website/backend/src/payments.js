import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { addDays, generateLicenseKey, normalizeEmail, TIERS } from './license.js';
import { licenseEmail } from './email.js';
import { productConfig } from './productConfig.js';

const EMAIL_LOCK_DURATION_MS = 2 * 60 * 1000;
const EMAIL_RETRY_DELAYS_MS = [0, 2_000, 5_000];
const TOKEN_REFRESH_MARGIN_MS = 60 * 1000;
const PAYSERA_TOKEN_URL =
  'https://api.paysera.com/auth/realms/Paysera/protocol/openid-connect/token';
const PAYSERA_ORDER_URL =
  'https://api.paysera.com/merchant-order/integration/v1/orders';
const PAYSERA_PAYMENT_LINK_URL =
  'https://api.paysera.com/checkout-payment-link/integration/v1/payment-links';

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

async function readResponseBody(response) {
  if (typeof response.text === 'function') {
    return response.text();
  }
  if (typeof response.json === 'function') {
    return JSON.stringify(await response.json());
  }
  return '';
}

async function payseraRequest(fetchImpl, url, options, operation) {
  let response;
  try {
    response = await fetchImpl(url, options);
  } catch (error) {
    console.error(
      `[Paysera] ${operation} request failed:`,
      error instanceof Error ? error.message : 'Unknown network error'
    );
    throw new PaymentError(502, 'Could not start secure checkout. Please try again.');
  }

  const responseBody = await readResponseBody(response);
  if (!response.ok) {
    console.error(
      `[Paysera] ${operation} failed with HTTP ${response.status}: ${responseBody}`
    );
    throw new PaymentError(502, 'Paysera rejected the checkout request.');
  }

  try {
    return responseBody ? JSON.parse(responseBody) : {};
  } catch {
    console.error(
      `[Paysera] ${operation} returned invalid JSON with HTTP ${response.status}: ${responseBody}`
    );
    throw new PaymentError(502, 'Paysera returned an invalid checkout response.');
  }
}

export function createPayseraAccessTokenProvider({
  clientId = process.env.PAYSERA_CLIENT_ID?.trim() || '',
  clientSecret = process.env.PAYSERA_CLIENT_SECRET?.trim() || '',
  fetchImpl = globalThis.fetch,
  now = () => Date.now()
} = {}) {
  let cachedAccessToken = '';
  let expiresAt = 0;
  let refreshPromise = null;

  return async function getPayseraAccessToken() {
    if (!clientId || !clientSecret) {
      throw new PaymentError(503, 'Paysera checkout is not configured.');
    }
    if (typeof fetchImpl !== 'function') {
      throw new PaymentError(503, 'Paysera checkout is not available.');
    }
    if (cachedAccessToken && now() < expiresAt - TOKEN_REFRESH_MARGIN_MS) {
      return cachedAccessToken;
    }
    if (refreshPromise) {
      return refreshPromise;
    }

    refreshPromise = (async () => {
      const payload = new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret
      });
      const result = await payseraRequest(
        fetchImpl,
        PAYSERA_TOKEN_URL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: payload.toString()
        },
        'OAuth token'
      );
      const accessToken = typeof result.access_token === 'string'
        ? result.access_token.trim()
        : '';
      const expiresIn = Number(result.expires_in);
      if (!accessToken || !Number.isFinite(expiresIn) || expiresIn <= 0) {
        console.error('[Paysera] OAuth token response omitted a valid access_token or expires_in.');
        throw new PaymentError(502, 'Paysera returned an invalid access token response.');
      }

      cachedAccessToken = accessToken;
      expiresAt = now() + expiresIn * 1000;
      return cachedAccessToken;
    })();

    try {
      return await refreshPromise;
    } finally {
      refreshPromise = null;
    }
  };
}

export function verifyPayseraWebhookSignature(rawBody, signature, clientSecret) {
  if (!Buffer.isBuffer(rawBody) ||
      typeof signature !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(signature) ||
      !clientSecret) {
    return false;
  }

  const expected = createHmac('sha256', clientSecret).update(rawBody).digest();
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

function assertPayseraPaymentUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new Error('Unsupported protocol');
    }
    return url.toString();
  } catch {
    console.error('[Paysera] Payment link response omitted a valid payment_URL.');
    throw new PaymentError(502, 'Paysera returned an invalid payment link.');
  }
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

function checkoutOrderByReference(db, merchantOrderId, payseraOrderId) {
  if (merchantOrderId) {
    const merchantOrder = checkoutOrder(db, String(merchantOrderId));
    if (merchantOrder) {
      return merchantOrder;
    }
  }
  if (payseraOrderId) {
    return db.prepare(`
      SELECT order_id, email, tier, expected_amount_eur, currency, status,
        provider_status, payment_id, license_key, email_status, email_locked_until,
        email_sent_at, created_at, updated_at
      FROM checkout_orders
      WHERE payment_id = ?
    `).get(String(payseraOrderId));
  }
  return undefined;
}

function parseOrderId(value) {
  if (typeof value !== 'string' || !/^ord_[a-f0-9]{48}$/.test(value)) {
    throw new PaymentError(400, 'Enter a valid checkout order ID.');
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

function fulfillFinishedPayment(db, order, payseraOrderId, callbackId) {
  const providerOrderId = String(payseraOrderId || order.payment_id || '');
  const providerEventId = String(callbackId || providerOrderId);
  if (!providerOrderId || !providerEventId) {
    return { paymentConflict: true };
  }

  const transaction = db.transaction(() => {
    const currentOrder = checkoutOrder(db, order.order_id);
    if (!currentOrder) {
      return { unknown: true };
    }
    if (currentOrder.status !== 'pending') {
      return {
        duplicate: true,
        email: currentOrder.email,
        licenseKey: currentOrder.license_key
      };
    }
    if (currentOrder.payment_id &&
        currentOrder.payment_id !== providerOrderId) {
      return { duplicate: true, paymentConflict: true };
    }

    const now = new Date();
    const timestamp = now.toISOString();
    const claimed = db.prepare(`
      UPDATE checkout_orders
      SET status = 'finished',
          provider_status = 'paid',
          payment_id = ?,
          updated_at = ?
      WHERE order_id = ? AND status = 'pending'
    `).run(providerOrderId, timestamp, currentOrder.order_id);
    if (claimed.changes !== 1) {
      return { duplicate: true };
    }

    const tier = CHECKOUT_TIERS[currentOrder.tier];
    if (!tier || !Object.hasOwn(TIERS, tier.licenseTier)) {
      throw new Error(`Checkout order ${currentOrder.order_id} contains an invalid tier`);
    }
    const licenseKey = generateLicenseKey();
    const expiresAt = addDays(now, TIERS[tier.licenseTier].days).toISOString();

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
      currentOrder.email,
      providerEventId
    );
    db.prepare(`
      INSERT INTO processed_payments (
        payment_provider, provider_event_id, license_key, email,
        is_renewal, email_sent, created_at, order_id, amount, currency
      ) VALUES ('paysera', ?, ?, ?, 0, 0, ?, ?, ?, 'EUR')
    `).run(
      providerEventId,
      licenseKey,
      currentOrder.email,
      timestamp,
      currentOrder.order_id,
      currentOrder.expected_amount_eur
    );
    db.prepare(`
      UPDATE checkout_orders
      SET license_key = ?, updated_at = ?
      WHERE order_id = ?
    `).run(licenseKey, timestamp, currentOrder.order_id);

    return {
      duplicate: false,
      email: currentOrder.email,
      licenseKey
    };
  });

  try {
    return transaction.immediate();
  } catch (error) {
    if (error?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      console.warn(`Rejected duplicate Paysera callback: ${providerEventId}`);
      return { duplicate: true, paymentConflict: true };
    }
    throw error;
  }
}

function callbackOk(response) {
  response.status(200).type('text/plain').send('OK');
}

export function createPaymentHandlers({
  db,
  sendEmail,
  payseraClientId = process.env.PAYSERA_CLIENT_ID?.trim() || '',
  payseraClientSecret = process.env.PAYSERA_CLIENT_SECRET?.trim() || '',
  frontendUrl = '',
  backendUrl = '',
  fetchImpl = globalThis.fetch,
  sleep
}) {
  const getAccessToken = createPayseraAccessTokenProvider({
    clientId: payseraClientId,
    clientSecret: payseraClientSecret,
    fetchImpl
  });

  return {
    async createCheckoutSession(request, response) {
      const email = normalizeEmail(request.body?.email);
      const tier = typeof request.body?.tier === 'string' ? request.body.tier : '';
      const checkoutTier = CHECKOUT_TIERS[tier];
      if (!email) {
        throw new PaymentError(400, 'Enter a valid email address.');
      }
      if (!checkoutTier) {
        throw new PaymentError(400, 'Choose a valid license tier.');
      }

      const safeFrontendUrl = assertAbsoluteHttpUrl(
        frontendUrl,
        'Paysera checkout frontend URL is not configured.'
      );
      const safeBackendUrl = assertAbsoluteHttpUrl(
        backendUrl,
        'Paysera checkout callback URL is not configured.'
      );
      const merchantOrderId = createOrderId();
      const amountInCents = Math.round(checkoutTier.amount * 100);
      if (!Number.isInteger(amountInCents)) {
        throw new PaymentError(500, 'The configured checkout amount is invalid.');
      }
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO checkout_orders (
          order_id, email, tier, expected_amount_eur, currency,
          status, provider_status, email_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'EUR', 'pending', 'created', 'unsent', ?, ?)
      `).run(merchantOrderId, email, tier, checkoutTier.amount, now, now);

      const accessToken = await getAccessToken();
      const orderResult = await payseraRequest(
        fetchImpl,
        PAYSERA_ORDER_URL,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            redirect_urls: {
              success_url: `${safeFrontendUrl}/payment/success?order_id=${encodeURIComponent(merchantOrderId)}`,
              failure_url: `${safeFrontendUrl}/payment/cancel?order_id=${encodeURIComponent(merchantOrderId)}`,
              callback_url: `${safeBackendUrl}/api/webhooks/paysera`
            },
            purchase: {
              reference: merchantOrderId,
              amount: amountInCents,
              currency: 'EUR'
            }
          })
        },
        'order creation'
      );
      const payseraOrderId = orderResult.order_id == null
        ? ''
        : String(orderResult.order_id);
      if (!payseraOrderId || payseraOrderId.length > 128) {
        console.error('[Paysera] Order creation response omitted a valid order_id.');
        throw new PaymentError(502, 'Paysera returned an invalid order response.');
      }

      const linkedAt = new Date().toISOString();
      db.prepare(`
        UPDATE checkout_orders
        SET payment_id = ?, provider_status = 'order_created', updated_at = ?
        WHERE order_id = ? AND status = 'pending'
      `).run(payseraOrderId, linkedAt, merchantOrderId);

      const paymentLinkResult = await payseraRequest(
        fetchImpl,
        PAYSERA_PAYMENT_LINK_URL,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            order_id: payseraOrderId,
            name: checkoutTier.title,
            lifetime: 3600,
            experience: { language: 'en' },
            purchase: { amount: amountInCents }
          })
        },
        'payment link creation'
      );
      const paymentUrl = assertPayseraPaymentUrl(paymentLinkResult.payment_URL);
      response.status(201).json({
        redirectUrl: paymentUrl,
        orderId: merchantOrderId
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
      if (!payseraClientSecret) {
        response.status(503).type('text/plain').send('Paysera webhook is not configured');
        return;
      }
      const signature = request.get('x-paysera-signature');
      if (!verifyPayseraWebhookSignature(
        request.body,
        signature,
        payseraClientSecret
      )) {
        console.warn('Rejected Paysera callback with an invalid signature.');
        response.status(401).type('text/plain').send('Invalid signature');
        return;
      }

      let payload;
      try {
        payload = JSON.parse(request.body.toString('utf8'));
      } catch {
        throw new PaymentError(400, 'Invalid Paysera callback payload.');
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new PaymentError(400, 'Invalid Paysera callback payload.');
      }

      const providerOrder = payload.data?.order;
      const order = checkoutOrderByReference(
        db,
        providerOrder?.merchant_order_id,
        providerOrder?.paysera_order_id
      );
      if (!order) {
        console.warn('Ignoring Paysera callback for an unknown order.');
        callbackOk(response);
        return;
      }

      const providerStatus = typeof providerOrder?.status === 'string'
        ? providerOrder.status.toLowerCase()
        : 'unknown';
      if (providerStatus !== 'paid') {
        db.prepare(`
          UPDATE checkout_orders
          SET provider_status = ?, updated_at = ?
          WHERE order_id = ? AND status = 'pending'
        `).run(providerStatus, new Date().toISOString(), order.order_id);
        callbackOk(response);
        return;
      }

      const callbackId = request.get('x-paysera-callback-id');
      const fulfillment = fulfillFinishedPayment(
        db,
        order,
        providerOrder?.paysera_order_id,
        callbackId
      );
      if (fulfillment.paymentConflict) {
        console.warn(`Rejected Paysera callback with a mismatched payment order for ${order.order_id}`);
      } else if (!fulfillment.unknown) {
        await dispatchLicenseEmailWithLock({
          db,
          sendEmail,
          orderId: order.order_id,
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
