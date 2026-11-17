import { createHmac, timingSafeEqual } from 'node:crypto';
import { addDays, generateLicenseKey, normalizeEmail, TIERS } from './license.js';
import { licenseEmail } from './email.js';

export class PaymentError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function signatureMatches(expected, candidate, encoding) {
  if (typeof candidate !== 'string') {
    return false;
  }
  if (encoding === 'hex' && !/^[a-f0-9]{64}$/i.test(candidate)) {
    return false;
  }
  if (encoding === 'base64' &&
      (!/^[A-Za-z0-9+/]+={0,2}$/.test(candidate) ||
       Buffer.from(candidate, 'base64').toString('base64').replace(/=+$/, '') !==
         candidate.replace(/=+$/, ''))) {
    return false;
  }
  const supplied = Buffer.from(candidate, encoding);
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}

function verifyAgentaOSWebhookSignature(rawBody, headers, secret, now = Date.now()) {
  if (typeof rawBody !== 'string' || !rawBody || typeof secret !== 'string' || !secret) {
    return false;
  }

  const svixSignature = headers['svix-signature'];
  if (typeof svixSignature === 'string') {
    const messageId = headers['svix-id'];
    const timestamp = headers['svix-timestamp'];
    const timestampSeconds = Number(timestamp);
    if (typeof messageId !== 'string' ||
        !messageId ||
        !Number.isSafeInteger(timestampSeconds) ||
        Math.abs(Math.floor(now / 1000) - timestampSeconds) > 5 * 60) {
      return false;
    }

    let signingSecret;
    if (secret.startsWith('whsec_')) {
      const encodedSecret = secret.slice(6);
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encodedSecret)) {
        return false;
      }
      signingSecret = Buffer.from(encodedSecret, 'base64');
      if (!signingSecret.length ||
          signingSecret.toString('base64').replace(/=+$/, '') !== encodedSecret.replace(/=+$/, '')) {
        return false;
      }
    } else {
      signingSecret = Buffer.from(secret);
    }

    const expected = createHmac('sha256', signingSecret)
      .update(`${messageId}.${timestamp}.${rawBody}`)
      .digest();
    return svixSignature
      .split(/\s+/)
      .map((part) => part.split(','))
      .filter(([version, value]) => version === 'v1' && value)
      .some(([, value]) => signatureMatches(expected, value, 'base64'));
  }

  const signature = headers['x-agentaos-signature'] || headers['webhook-signature'];
  if (typeof signature !== 'string') {
    return false;
  }
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  return signature
    .split(/[,\s]+/)
    .map((part) => part.replace(/^sha256=/i, '').replace(/^v1=/i, ''))
    .some((candidate) =>
      signatureMatches(expected, candidate, 'hex') ||
      signatureMatches(expected, candidate, 'base64')
    );
}

function tierFromLabel(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const label = value.trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (/\b(1m|1 month|monthly)\b/.test(label)) return '1m';
  if (/\b(6m|6 months)\b/.test(label)) return '6m';
  if (/\b(9m|9 months)\b/.test(label)) return '9m';
  if (/\b(12m|12 months|1 year|yearly|annual)\b/.test(label)) return '12m';
  return null;
}

function agentaOSTier(payment) {
  const metadata = payment.metadata || payment.custom_data || {};
  const lineItem = payment.line_items?.[0] || payment.items?.[0] || {};
  const explicitTier = [
    metadata.tier,
    metadata.plan,
    payment.tier,
    typeof payment.plan === 'string' ? payment.plan : payment.plan?.name,
    payment.product?.name,
    lineItem.name,
    lineItem.description,
    lineItem.plan?.name,
    lineItem.price?.nickname
  ].map(tierFromLabel).find(Boolean);
  if (explicitTier) {
    return explicitTier;
  }

  const money = [
    payment.amount,
    payment.total,
    payment.amount_total,
    payment.total_amount,
    payment.price,
    lineItem.amount,
    lineItem.price?.unit_amount
  ].find((value) => value !== undefined && value !== null);
  const amountValue = typeof money === 'object'
    ? money.value ?? money.amount ?? money.total
    : money;
  const currencyValue = (
    payment.currency ||
    payment.currency_code ||
    (typeof money === 'object' && (money.currency || money.currency_code)) ||
    lineItem.currency
  );
  const currency = typeof currencyValue === 'string'
    ? currencyValue.trim().toUpperCase()
    : '';
  if (currency !== 'EUR') {
    return null;
  }

  const amount = typeof amountValue === 'number'
    ? amountValue
    : typeof amountValue === 'string' && /^\d+(?:\.\d{1,2})?$/.test(amountValue)
      ? Number(amountValue)
      : NaN;
  const euroAmounts = new Map([
    [59, '1m'],
    [295, '6m'],
    [413, '9m'],
    [531, '12m'],
    [5900, '1m'],
    [29500, '6m'],
    [41300, '9m'],
    [53100, '12m']
  ]);
  return euroAmounts.get(amount) || null;
}

function agentaOSPayment(event) {
  const data = event.data || event;
  return data.object || data.payment || data.checkout || data;
}

function agentaOSCustomerEmail(payment) {
  const metadata = payment.metadata || payment.custom_data || {};
  return [
    payment.customer_email,
    payment.customerEmail,
    payment.email,
    payment.customer?.email,
    payment.customer_details?.email,
    payment.billing_details?.email,
    payment.buyer?.email,
    payment.contact?.email,
    metadata.email
  ].map(normalizeEmail).find(Boolean) || null;
}

function paymentAlreadyRecorded(db, eventId) {
  return db.prepare(`
    SELECT license_key, email, is_renewal, email_sent
    FROM processed_payments
    WHERE payment_provider = 'agentaos' AND provider_event_id = ?
  `).get(eventId);
}

const inFlightEmailDeliveries = new Map();

async function deliverPaymentEmail(db, sendEmail, eventId) {
  const pendingDelivery = inFlightEmailDeliveries.get(eventId);
  if (pendingDelivery) {
    await pendingDelivery;
    return;
  }

  const delivery = (async () => {
    const payment = paymentAlreadyRecorded(db, eventId);
    if (!payment || payment.email_sent) {
      return;
    }

    try {
      await sendEmail({
        to: payment.email,
        ...licenseEmail(payment.license_key, Boolean(payment.is_renewal))
      });
    } catch (error) {
      console.error(
        `License email delivery failed (agentaos, ${eventId}):`,
        error instanceof Error ? error.message : 'Unknown email provider error'
      );
      return;
    }

    db.prepare(`
      UPDATE processed_payments SET email_sent = 1
      WHERE payment_provider = 'agentaos' AND provider_event_id = ?
    `).run(eventId);
  })();
  inFlightEmailDeliveries.set(eventId, delivery);
  try {
    await delivery;
  } finally {
    if (inFlightEmailDeliveries.get(eventId) === delivery) {
      inFlightEmailDeliveries.delete(eventId);
    }
  }
}

function createAndEmailLicense({ db, sendEmail }) {
  return async function issuePaidLicense({ providerEventId, tier, email }) {
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail) {
      throw new Error('The completed AgentaOS payment did not provide a valid customer email');
    }
    if (!Object.hasOwn(TIERS, tier)) {
      throw new Error('The completed AgentaOS payment used an invalid tier');
    }
    if (typeof providerEventId !== 'string' || !providerEventId || providerEventId.length > 128) {
      throw new Error('The completed AgentaOS payment did not provide a valid event ID');
    }

    const existing = paymentAlreadyRecorded(db, providerEventId);
    if (existing) {
      await deliverPaymentEmail(db, sendEmail, providerEventId);
      return { licenseKey: existing.license_key, duplicate: true };
    }

    const now = new Date();
    const timestamp = now.toISOString();
    const transaction = db.transaction(() => {
      const concurrentDuplicate = paymentAlreadyRecorded(db, providerEventId);
      if (concurrentDuplicate) {
        return concurrentDuplicate;
      }

      const licenseKey = generateLicenseKey();
      const expiresAt = addDays(now, TIERS[tier].days).toISOString();
      db.prepare(`
        INSERT INTO licenses (
          "key", hwid, status, expires_at, created_at, activated_at,
          last_seen_at, activation_count, note, email, payment_provider, provider_event_id
        ) VALUES (?, NULL, 'active', ?, ?, NULL, NULL, 0, ?, ?, 'agentaos', ?)
      `).run(licenseKey, expiresAt, timestamp, 'Purchased via AgentaOS', normalizedEmail, providerEventId);
      db.prepare(`
        INSERT INTO processed_payments (
          payment_provider, provider_event_id, license_key, email, is_renewal, email_sent, created_at
        ) VALUES ('agentaos', ?, ?, ?, 0, 0, ?)
      `).run(providerEventId, licenseKey, normalizedEmail, timestamp);

      return { license_key: licenseKey };
    });

    const payment = transaction.immediate();
    await deliverPaymentEmail(db, sendEmail, providerEventId);
    return { licenseKey: payment.license_key, duplicate: false };
  };
}

export function createPaymentHandlers({
  db,
  sendEmail,
  agentaosWebhookSecret,
  agentaosCheckoutUrl
}) {
  const issuePaidLicense = createAndEmailLicense({ db, sendEmail });

  return {
    getPaymentConfig(request, response) {
      response.json({ agentaosCheckoutUrl: agentaosCheckoutUrl || null });
    },

    async getCheckoutStatus(request, response) {
      if (request.query?.provider && request.query.provider !== 'agentaos') {
        throw new PaymentError(400, 'Unsupported payment provider.');
      }
      const transactionId = request.query?.transactionId;
      if (typeof transactionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(transactionId)) {
        throw new PaymentError(400, 'Enter a valid payment transaction ID.');
      }

      const getPayment = () => db.prepare(`
        SELECT p.email, p.email_sent, p.created_at,
          l."key" AS license_key, l.expires_at
        FROM processed_payments p
        JOIN licenses l ON l."key" = p.license_key
        WHERE p.payment_provider = 'agentaos' AND p.provider_event_id = ?
        LIMIT 1
      `).get(transactionId);

      let payment = getPayment();
      if (!payment) {
        response.json({
          status: 'pending',
          licenseKey: null,
          expiresAt: null,
          emailMasked: null,
          emailSent: false
        });
        return;
      }

      if (!payment.email_sent) {
        await deliverPaymentEmail(db, sendEmail, transactionId);
        payment = getPayment();
      }

      const [localPart, domain] = payment.email.split('@');
      const emailMasked = `${localPart.slice(0, 1)}***@${domain}`;
      const paymentCreatedAt = new Date(payment.created_at).getTime();
      const paymentAge = Date.now() - paymentCreatedAt;
      const isWithinRevealWindow = Number.isFinite(paymentCreatedAt) &&
        paymentAge >= 0 &&
        paymentAge <= 30 * 60 * 1000;
      const signedInAsOwner = normalizeEmail(request.account?.email) === normalizeEmail(payment.email);
      response.json({
        status: 'completed',
        licenseKey: isWithinRevealWindow || signedInAsOwner
          ? payment.license_key
          : null,
        expiresAt: payment.expires_at,
        emailMasked,
        emailSent: Boolean(payment.email_sent),
        ...(isWithinRevealWindow || signedInAsOwner
          ? {}
          : { message: 'Sign in to your account to view your license key.' })
      });
    },

    async agentaosWebhook(request, response) {
      if (!agentaosWebhookSecret) {
        throw new PaymentError(503, 'AgentaOS webhooks are not configured.');
      }
      const rawBody = request.body?.toString('utf8');
      if (!verifyAgentaOSWebhookSignature(
        rawBody,
        request.headers || {},
        agentaosWebhookSecret
      )) {
        console.warn('Rejected AgentaOS webhook with an invalid signature or timestamp.');
        throw new PaymentError(401, 'Invalid AgentaOS webhook signature.');
      }

      let event;
      try {
        event = JSON.parse(rawBody);
      } catch {
        throw new PaymentError(400, 'Invalid AgentaOS webhook payload.');
      }
      if (!event || typeof event !== 'object' || Array.isArray(event)) {
        throw new PaymentError(400, 'Invalid AgentaOS webhook payload.');
      }

      const eventType = String(
        event.type || event.event_type || event.event || event.name || ''
      ).toLowerCase();
      if (!['payment.succeeded', 'checkout.completed'].includes(eventType)) {
        response.json({ received: true });
        return;
      }

      const payment = agentaOSPayment(event);
      if (!payment || typeof payment !== 'object' || Array.isArray(payment)) {
        throw new PaymentError(400, 'AgentaOS payment is missing a valid ID, plan, or customer email.');
      }
      const providerEventId = payment.payment_id ||
        payment.transaction_id ||
        payment.checkout_id ||
        payment.id ||
        event.id ||
        event.event_id;
      const tier = agentaOSTier(payment);
      const email = agentaOSCustomerEmail(payment);
      if (typeof providerEventId !== 'string' ||
          !providerEventId ||
          providerEventId.length > 128 ||
          !tier ||
          !email) {
        throw new PaymentError(400, 'AgentaOS payment is missing a valid ID, plan, or customer email.');
      }

      await issuePaidLicense({ providerEventId, tier, email });
      response.json({ received: true });
    }
  };
}
