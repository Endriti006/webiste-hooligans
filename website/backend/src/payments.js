import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { addDays, generateLicenseKey, normalizeContactEmail, normalizeEmail, TIERS } from './license.js';
import { licenseEmail } from './email.js';
import { productConfig } from './productConfig.js';

const EMAIL_LOCK_DURATION_MS = 2 * 60 * 1000;
const EMAIL_RETRY_DELAYS_MS = [0, 2_000, 5_000];
const WHOP_CHECKOUT_URL = 'https://api.whop.com/api/v1/checkout_configurations';
const WHOP_PLAN_ENV = Object.freeze({
  '1m': 'WHOP_PLAN_1M',
  '6m': 'WHOP_PLAN_6M',
  '9m': 'WHOP_PLAN_9M',
  '1y': 'WHOP_PLAN_1Y',
  test: 'WHOP_PLAN_TEST'
});

export const CHECKOUT_TIERS = Object.freeze({
  ...Object.fromEntries(
    productConfig.plans.map((plan) => [
      plan.id,
      Object.freeze({
        amount: plan.amount,
        licenseTier: plan.licenseTier,
        title: plan.title
      })
    ])
  ),
  test: Object.freeze({ amount: 1, currency: 'USD', days: 3 })
});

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

async function whopRequest(fetchImpl, options) {
  let response;
  try {
    response = await fetchImpl(WHOP_CHECKOUT_URL, options);
  } catch (error) {
    console.error(
      '[Whop] Checkout request failed:',
      error instanceof Error ? error.message : 'Unknown network error'
    );
    throw new PaymentError(502, 'Could not start secure checkout. Please try again.');
  }

  let responseBody;
  try {
    responseBody = await readResponseBody(response);
  } catch (error) {
    console.error('[Whop] Could not read checkout response:', error);
    throw new PaymentError(502, 'Could not start secure checkout. Please try again.');
  }
  if (!response.ok) {
    console.error(`[Whop] Checkout failed with HTTP ${response.status}.`);
    throw new PaymentError(502, 'Whop rejected the checkout request.');
  }

  try {
    return responseBody ? JSON.parse(responseBody) : {};
  } catch {
    console.error(`[Whop] Checkout returned invalid JSON with HTTP ${response.status}.`);
    throw new PaymentError(502, 'Whop returned an invalid checkout response.');
  }
}

export function verifyWhopWebhookSignature(rawBody, webhookId, timestamp, signature, secret, now = Date.now()) {
  if (!Buffer.isBuffer(rawBody) || typeof webhookId !== 'string' || !webhookId ||
      typeof signature !== 'string' || !signature || !secret ||
      typeof timestamp !== 'string' || !/^\d+$/.test(timestamp)) {
    return false;
  }
  const timestampMs = Number(timestamp) * 1000;
  if (!Number.isSafeInteger(timestampMs) || Math.abs(now - timestampMs) > 5 * 60 * 1000) {
    return false;
  }
  const expected = Buffer.from(
    createHmac('sha256', secret)
      .update(`${webhookId}.${timestamp}.`)
      .update(rawBody)
      .digest('base64'),
    'utf8'
  );
  return signature.split(/\s+/).some((entry) => {
    if (!entry.startsWith('v1,')) return false;
    const supplied = Buffer.from(entry.slice(3), 'utf8');
    return supplied.length === expected.length && timingSafeEqual(expected, supplied);
  });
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

function assertWhopPaymentUrl(value) {
  try {
    if (typeof value !== 'string') throw new Error('Missing URL');
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new Error('Unsupported protocol');
    }
    return value;
  } catch {
    console.error('[Whop] Checkout response omitted a valid purchase_url.');
    throw new PaymentError(502, 'Whop returned an invalid payment link.');
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function checkoutOrder(db, orderId) {
  return db.prepare(`
    SELECT order_id, email, tier, expected_amount_eur, currency, status,
      provider_status, payment_id, license_key, email_status, email_locked_until,
      email_sent_at, created_at, updated_at, referral_code
    FROM checkout_orders
    WHERE order_id = ?
  `).get(orderId);
}

function isValidOrderId(value) {
  return typeof value === 'string' && /^ord_[a-f0-9]{48}$/.test(value);
}

function parseOrderId(value) {
  if (!isValidOrderId(value)) {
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
          WHERE order_id = ?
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
    `License email delivery failed (${orderId}):`,
    lastError instanceof Error ? lastError.message : 'Unknown email provider error'
  );
  return { sent: false, skipped: false, attempts: EMAIL_RETRY_DELAYS_MS.length };
}

function creditReferral(db, order, referralCode, now) {
  if (!['1m', '6m', '9m', '1y'].includes(order.tier) ||
      typeof referralCode !== 'string' || !/^[A-Z0-9]{8}$/.test(referralCode)) return;
  const referrer = db.prepare(
    'SELECT email, canonical_email FROM users WHERE referral_code = ?'
  ).get(referralCode);
  const buyer = normalizeEmail(order.email);
  if (!referrer || !buyer || buyer === referrer.canonical_email) return;
  const timestamp = now.toISOString();
  const inserted = db.prepare(`
    INSERT INTO referrals (referrer_user_id, referred_canonical_email, order_id, plan, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT DO NOTHING
  `).run(referrer.email, buyer, order.order_id, order.tier, timestamp);
  if (!inserted.changes) return;

  const pending = db.prepare(`
    SELECT id FROM referrals WHERE referrer_user_id = ? AND rewarded_at IS NULL
    ORDER BY created_at, id LIMIT 3
  `).all(referrer.email);
  if (pending.length < 3) return;

  const license = db.prepare(`
    SELECT "key", expires_at FROM licenses
    WHERE lower(email) = ? AND plan != 'trial'
      AND status IN ('active', 'suspicious') AND julianday(expires_at) > julianday(?)
    ORDER BY julianday(expires_at) DESC, "key" LIMIT 1
  `).get(referrer.email, timestamp);
  let licenseKey;
  if (license) {
    licenseKey = license.key;
    db.prepare('UPDATE licenses SET expires_at = ? WHERE "key" = ?')
      .run(addDays(new Date(license.expires_at), 30).toISOString(), licenseKey);
  } else {
    licenseKey = generateLicenseKey();
    db.prepare(`
      INSERT INTO licenses ("key", status, expires_at, created_at, email, plan, note)
      VALUES (?, 'active', ?, ?, ?, 'paid', 'Referral reward')
    `).run(licenseKey, addDays(now, 30).toISOString(), timestamp, referrer.email);
  }
  const mark = db.prepare('UPDATE referrals SET rewarded_at = ? WHERE id = ? AND rewarded_at IS NULL');
  for (const referral of pending) mark.run(timestamp, referral.id);
  db.prepare(`
    INSERT INTO referral_rewards
      (referrer_user_id, license_key, days_added, created_at, order_id, new_license)
    VALUES (?, ?, 30, ?, ?, ?)
  `).run(referrer.email, licenseKey, timestamp, order.order_id, license ? 0 : 1);
}

async function dispatchReferralRewardEmail(db, sendEmail, rewardId) {
  const now = Date.now();
  const claimed = db.prepare(`
    UPDATE referral_rewards SET email_status = 'sending', email_locked_until = ?
    WHERE id = ? AND email_status != 'sent'
      AND (email_locked_until IS NULL OR email_locked_until < ?)
  `).run(now + EMAIL_LOCK_DURATION_MS, rewardId, now);
  if (!claimed.changes) return;
  const reward = db.prepare('SELECT * FROM referral_rewards WHERE id = ?').get(rewardId);
  try {
    const keyText = reward.new_license ? ` Your new license key is ${reward.license_key}. Keep it private.` : '';
    await sendEmail({
      to: reward.referrer_user_id,
      subject: `Your ${productConfig.brandName} referral reward`,
      text: `Thank you for referring three customers! You earned 30 days of access.${keyText}`,
      html: `<p>Thank you for referring three customers! You earned 30 days of access.</p>${reward.new_license ? `<p>Your new license key: <strong>${reward.license_key}</strong>. Keep it private.</p>` : ''}`
    });
    db.prepare(`
      UPDATE referral_rewards SET email_status = 'sent', email_locked_until = NULL, email_sent_at = ?
      WHERE id = ? AND email_locked_until = ?
    `).run(new Date().toISOString(), rewardId, now + EMAIL_LOCK_DURATION_MS);
  } catch {
    db.prepare(`
      UPDATE referral_rewards SET email_status = 'pending', email_locked_until = ?
      WHERE id = ? AND email_locked_until = ?
    `).run(Date.now() + 60_000, rewardId, now + EMAIL_LOCK_DURATION_MS);
    console.error(`Referral reward email delivery failed for reward ${rewardId}.`);
  }
}

function fulfillFinishedPayment(db, order, paymentId, providerEventId) {
  const transaction = db.transaction(() => {
    const processed = db.prepare(`
      SELECT order_id FROM processed_payments
      WHERE payment_provider = 'whop' AND provider_event_id = ?
    `).get(providerEventId);
    if (processed && processed.order_id !== order.order_id) {
      return { duplicate: true, paymentConflict: true };
    }
    let currentOrder = checkoutOrder(db, order.order_id);
    const previousPayment = db.prepare(`
      SELECT license_key, email, email_sent, amount, currency
      FROM processed_payments
      WHERE payment_provider = 'whop' AND order_id = ?
      LIMIT 1
    `).get(order.order_id);
    if (previousPayment) {
      if (previousPayment.email !== order.email) {
        return { duplicate: true, paymentConflict: true };
      }
      if (!currentOrder) {
        if (!db.prepare('SELECT 1 FROM licenses WHERE "key" = ?').get(previousPayment.license_key)) {
          throw new Error(`Previously issued license is missing for order ${order.order_id}`);
        }
        const timestamp = new Date().toISOString();
        db.prepare(`
          INSERT INTO checkout_orders (
            order_id, email, tier, expected_amount_eur, currency, status,
            provider_status, payment_id, license_key, email_status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'finished', 'paid', ?, ?, ?, ?, ?)
        `).run(
          order.order_id, order.email, order.tier, previousPayment.amount,
          previousPayment.currency, paymentId, previousPayment.license_key,
          previousPayment.email_sent ? 'sent' : 'failed', timestamp, timestamp
        );
      } else if (currentOrder.status !== 'finished') {
        if (!db.prepare('SELECT 1 FROM licenses WHERE "key" = ?').get(previousPayment.license_key)) {
          throw new Error(`Previously issued license is missing for order ${order.order_id}`);
        }
        db.prepare(`
          UPDATE checkout_orders
          SET status = 'finished', provider_status = 'paid', license_key = ?,
              email_status = ?, updated_at = ?
          WHERE order_id = ?
        `).run(previousPayment.license_key, previousPayment.email_sent ? 'sent' : 'failed',
          new Date().toISOString(), order.order_id);
      }
      return { duplicate: true };
    }
    if (!currentOrder) {
      const tier = CHECKOUT_TIERS[order.tier];
      const timestamp = new Date().toISOString();
      db.prepare(`
        INSERT INTO checkout_orders (
          order_id, email, tier, expected_amount_eur, currency,
          status, provider_status, email_status, created_at, updated_at, referral_code
        ) VALUES (?, ?, ?, ?, ?, 'pending', 'created', 'unsent', ?, ?, ?)
      `).run(order.order_id, order.email, order.tier, tier.amount, tier.currency || 'EUR', timestamp, timestamp, order.referral_code || null);
      currentOrder = checkoutOrder(db, order.order_id);
    }
    if (currentOrder.status !== 'pending') {
      return {
        duplicate: true,
        email: currentOrder.email,
        licenseKey: currentOrder.license_key
      };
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
    `).run(paymentId, timestamp, currentOrder.order_id);
    if (claimed.changes !== 1) {
      return { duplicate: true };
    }

    const tier = CHECKOUT_TIERS[currentOrder.tier];
    if (!tier || (!tier.days && !Object.hasOwn(TIERS, tier.licenseTier))) {
      throw new Error(`Checkout order ${currentOrder.order_id} contains an invalid tier`);
    }
    const licenseKey = generateLicenseKey();
    const expiresAt = addDays(now, tier.days || TIERS[tier.licenseTier].days).toISOString();

    db.prepare(`
      INSERT INTO licenses (
        "key", hwid, status, expires_at, created_at, activated_at,
        last_seen_at, activation_count, note, email, payment_provider, provider_event_id
      ) VALUES (?, NULL, 'active', ?, ?, NULL, NULL, 0, ?, ?, 'whop', ?)
    `).run(
      licenseKey,
      expiresAt,
      timestamp,
      'Purchased via Whop',
      currentOrder.email,
      providerEventId
    );
    db.prepare(`
      INSERT INTO processed_payments (
        payment_provider, provider_event_id, license_key, email,
        is_renewal, email_sent, created_at, order_id, amount, currency
      ) VALUES ('whop', ?, ?, ?, 0, 0, ?, ?, ?, ?)
    `).run(
      providerEventId,
      licenseKey,
      currentOrder.email,
      timestamp,
      currentOrder.order_id,
      currentOrder.expected_amount_eur,
      currentOrder.currency
    );
    db.prepare(`
      UPDATE checkout_orders
      SET license_key = ?, updated_at = ?
      WHERE order_id = ?
    `).run(licenseKey, timestamp, currentOrder.order_id);
    creditReferral(db, currentOrder, currentOrder.referral_code || order.referral_code, now);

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
      console.warn(`Rejected duplicate Whop payment or webhook: ${providerEventId}`);
      return { duplicate: true, paymentConflict: true };
    }
    throw error;
  }
}

function callbackOk(response) {
  response.status(200).type('text/plain').send('OK');
}

function recoverPlan(data, whopPlans) {
  const plan = data?.metadata?.plan;
  if (typeof plan === 'string' && Object.hasOwn(CHECKOUT_TIERS, plan)) {
    return plan;
  }
  const ids = [data?.plan_id, data?.plan?.id, data?.variant_id, data?.variant?.id,
    typeof data?.plan === 'string' ? data.plan : undefined,
    typeof data?.variant === 'string' ? data.variant : undefined];
  const matches = Object.entries(WHOP_PLAN_ENV).filter(([, name]) => {
    const configured = typeof whopPlans[name] === 'string' ? whopPlans[name].trim() : '';
    return configured && ids.includes(configured);
  });
  return matches.length === 1 ? matches[0][0] : null;
}

export function authorizeTestCheckout(adminAuthorize) {
  return (request, response, next) => {
    if (request.body?.plan === 'test' || request.body?.tier === 'test') {
      return adminAuthorize(request, response, next);
    }
    return next();
  };
}

export function createPaymentHandlers({
  db,
  sendEmail,
  whopApiKey = process.env.WHOP_API_KEY?.trim() || '',
  whopWebhookSecret = process.env.WHOP_WEBHOOK_SECRET || '',
  whopAccountId = process.env.WHOP_ACCOUNT_ID?.trim() || '',
  whopPlans = process.env,
  frontendUrl = '',
  backendUrl = process.env.BACKEND_URL?.trim() || '',
  installerPath,
  fetchImpl = globalThis.fetch,
  sleep
}) {
  return {
    async createCheckoutSession(request, response) {
      const email = normalizeContactEmail(request.body?.email);
      const { plan, tier: requestedTier } = request.body || {};
      if (plan !== undefined && requestedTier !== undefined && plan !== requestedTier) {
        throw new PaymentError(400, 'Choose a valid license tier.');
      }
      const tier = typeof plan === 'string' ? plan : typeof requestedTier === 'string' ? requestedTier : '';
      const checkoutTier = Object.hasOwn(CHECKOUT_TIERS, tier) ? CHECKOUT_TIERS[tier] : null;
      const planEnv = Object.hasOwn(WHOP_PLAN_ENV, tier) ? WHOP_PLAN_ENV[tier] : null;
      const planId = planEnv && typeof whopPlans[planEnv] === 'string'
        ? whopPlans[planEnv].trim()
        : '';
      if (!email) {
        throw new PaymentError(400, 'Enter a valid email address.');
      }
      let referralCode = null;
      if (request.body?.referralCode !== undefined && request.body.referralCode !== null &&
          request.body.referralCode !== '') {
        if (typeof request.body.referralCode !== 'string' ||
            !/^[A-Z0-9]{8}$/.test(request.body.referralCode)) {
          throw new PaymentError(400, 'Enter a valid referral code.');
        }
        referralCode = request.body.referralCode;
        const referrer = db.prepare('SELECT canonical_email FROM users WHERE referral_code = ?').get(referralCode);
        if (!referrer || referrer.canonical_email === normalizeEmail(email)) {
          throw new PaymentError(400, 'This referral code cannot be used for this email.');
        }
      }
      if (!checkoutTier) {
        throw new PaymentError(400, 'Choose a valid license tier.');
      }
      if (!planId) {
        console.error(`[Whop] Missing configured plan for tier ${tier}.`);
        throw new PaymentError(400, 'The selected license tier is unavailable.');
      }
      if (!whopApiKey || !whopAccountId || typeof fetchImpl !== 'function') {
        throw new PaymentError(503, 'Whop checkout is not configured.');
      }
      const safeFrontendUrl = assertAbsoluteHttpUrl(
        frontendUrl,
        'Whop checkout frontend URL is not configured.'
      );
      const merchantOrderId = createOrderId();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO checkout_orders (
          order_id, email, tier, expected_amount_eur, currency,
          status, provider_status, email_status, created_at, updated_at, referral_code
        ) VALUES (?, ?, ?, ?, ?, 'pending', 'created', 'unsent', ?, ?, ?)
      `).run(merchantOrderId, email, tier, checkoutTier.amount, checkoutTier.currency || 'EUR', now, now, referralCode);

      const data = await whopRequest(fetchImpl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${whopApiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `checkout-${merchantOrderId}`
        },
        body: JSON.stringify({
          account_id: whopAccountId,
          variant_id: planId,
          mode: 'payment',
          redirect_url: `${safeFrontendUrl}/payment/success?orderId=${encodeURIComponent(merchantOrderId)}`,
          metadata: { orderId: String(merchantOrderId), plan: String(tier), email: String(email),
            ...(referralCode ? { referralCode } : {}) }
        })
      });
      const paymentUrl = assertWhopPaymentUrl(data?.purchase_url);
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
      const paid = order.status === 'finished';
      response.set('Cache-Control', 'no-store');
      response.json({
        status: order.status,
        providerStatus: order.provider_status,
        licenseKey: paid ? order.license_key : null,
        ...(paid ? {
          downloadUrl: `${assertAbsoluteHttpUrl(backendUrl || 'https://nordicui-api.up.railway.app', 'Checkout download URL is not configured.')}/api/checkout/download?order_id=${encodeURIComponent(order.order_id)}`
        } : {})
      });
    },

    downloadCheckout(request, response, next) {
      const orderId = parseOrderId(request.query?.order_id ?? request.query?.orderId);
      const order = checkoutOrder(db, orderId);
      if (!order) {
        throw new PaymentError(404, 'Checkout order not found.');
      }
      if (order.status !== 'finished') {
        throw new PaymentError(403, 'Payment has not been completed.');
      }
      if (!installerPath) {
        throw new PaymentError(404, 'Setup file not found.');
      }
      response.set('Cache-Control', 'no-store');
      response.download(installerPath, 'setup.exe', (error) => {
        if (!error) return;
        if (!response.headersSent && error.code === 'ENOENT') {
          next(new PaymentError(404, 'Setup file not found.'));
          return;
        }
        next(error);
      });
    },

    async whopCallback(request, response) {
      const webhookId = request.get('webhook-id');
      const timestamp = request.get('webhook-timestamp');
      const signature = request.get('webhook-signature');
      if (!webhookId || !timestamp || !signature) {
        response.status(401).type('text/plain').send('Invalid signature');
        return;
      }
      if (!whopWebhookSecret) {
        console.error('[Whop] Webhook secret is not configured.');
        response.status(503).type('text/plain').send('Whop webhook is not configured');
        return;
      }
      if (!verifyWhopWebhookSignature(
        request.body,
        webhookId,
        timestamp,
        signature,
        whopWebhookSecret
      )) {
        console.warn('Rejected Whop callback with invalid signature or timestamp.');
        response.status(401).type('text/plain').send('Invalid signature');
        return;
      }

      let event;
      try {
        event = JSON.parse(request.body.toString('utf8'));
      } catch {
        throw new PaymentError(400, 'Invalid Whop callback payload.');
      }
      if (!event || typeof event !== 'object' || Array.isArray(event)) {
        throw new PaymentError(400, 'Invalid Whop callback payload.');
      }
      if (event.type !== 'payment.succeeded') {
        callbackOk(response);
        return;
      }
      const metadata = event.data?.metadata;
      if (!isValidOrderId(metadata?.orderId)) {
        console.warn('Ignoring Whop payment event with a missing or invalid order ID.');
        response.status(200).json({ received: true, ignored: true, reason: 'missing_order_id' });
        return;
      }
      const orderId = metadata.orderId;
      let order = checkoutOrder(db, orderId);
      const email = normalizeContactEmail(metadata?.email || event.data?.user?.email);
      if (!order) {
        const tier = recoverPlan(event.data, whopPlans);
        if (!tier || !email) {
          console.warn(`Cannot recover Whop order ${orderId}: missing or invalid plan or email.`);
          throw new PaymentError(400, 'Whop callback is missing a valid plan or email.');
        }
        order = { order_id: orderId, tier, email, referral_code: metadata?.referralCode };
        console.warn(`Recovering missing Whop order ${orderId}.`);
      } else if (metadata?.plan !== order.tier || !email || email !== order.email) {
        console.warn(`Whop callback metadata does not match order ${orderId}.`);
        throw new PaymentError(400, 'Whop callback metadata does not match the order.');
      }
      if (!order.referral_code && typeof metadata?.referralCode === 'string') {
        order.referral_code = metadata.referralCode;
      }
      const paymentId = typeof event.data?.id === 'string' && event.data.id
        ? event.data.id
        : null;
      const fulfillment = fulfillFinishedPayment(
        db,
        order,
        paymentId,
        webhookId
      );
      if (fulfillment.paymentConflict) {
        console.warn(`Rejected conflicting Whop callback for ${order.order_id}`);
        throw new PaymentError(409, 'Whop payment conflicts with an existing checkout.');
      }
      if (!fulfillment.duplicate) {
        void dispatchLicenseEmailWithLock({
          db,
          sendEmail,
          orderId: order.order_id,
          ...(sleep ? { sleep } : {})
        }).catch((error) => {
          console.error(`License email dispatch failed for ${order.order_id}:`, error);
        });
      }
      const reward = db.prepare('SELECT id FROM referral_rewards WHERE order_id = ?').get(orderId);
      if (reward) {
        void dispatchReferralRewardEmail(db, sendEmail, reward.id).catch(() => {
          console.error(`Referral reward email dispatch failed for reward ${reward.id}.`);
        });
      }
      callbackOk(response);
    },

    retryPendingReferralEmails() {
      const rewards = db.prepare(`
        SELECT id FROM referral_rewards WHERE email_status != 'sent'
          AND (email_locked_until IS NULL OR email_locked_until < ?)
        ORDER BY id LIMIT 20
      `).all(Date.now());
      for (const reward of rewards) {
        void dispatchReferralRewardEmail(db, sendEmail, reward.id).catch(() => {
          console.error(`Referral reward email dispatch failed for reward ${reward.id}.`);
        });
      }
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
