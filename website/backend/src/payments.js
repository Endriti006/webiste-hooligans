import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { EventName } from '@paddle/paddle-node-sdk';
import {
  addDays,
  generateLicenseKey,
  isValidRenewalProof,
  licenseReference,
  normalizeEmail,
  referencesMatch,
  renewalProof,
  TIERS
} from './license.js';
import { licenseEmail } from './email.js';
import { isAdminTestCheckout } from './admin-test-checkout.js';

export class PaymentError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function findLicenseOwnerByReference(db, reference, secret) {
  const rows = db.prepare(
    'SELECT "key", lower(email) AS email FROM licenses WHERE email IS NOT NULL'
  ).all();

  for (const row of rows) {
    if (referencesMatch(licenseReference(row.key, secret), reference)) {
      return { key: row.key, email: row.email };
    }
  }

  return null;
}

function customIdProof(value, secret) {
  return createHmac('sha256', secret).update(value).digest('hex').slice(0, 32);
}

function verifyCustomIdProof(value, proof, secret) {
  if (typeof proof !== 'string' || !/^[a-f0-9]{32}$/i.test(proof)) {
    return false;
  }
  return timingSafeEqual(
    Buffer.from(customIdProof(value, secret), 'hex'),
    Buffer.from(proof, 'hex')
  );
}

function verifyPaddleWebhookSignature(rawBody, signature, secret, now = Date.now()) {
  if (typeof signature !== 'string' || typeof rawBody !== 'string' || !rawBody) {
    return false;
  }
  const parts = signature.split(';').map((part) => part.trim());
  const timestampValue = parts.find((part) => part.startsWith('ts='))?.slice(3);
  const timestamp = Number(timestampValue);
  const hashes = parts
    .filter((part) => part.startsWith('h1='))
    .map((part) => part.slice(3))
    .filter((hash) => /^[a-f0-9]{64}$/i.test(hash));
  const currentSeconds = Math.floor(now / 1000);
  if (!Number.isSafeInteger(timestamp) ||
      Math.abs(currentSeconds - timestamp) > 5 * 60 ||
      hashes.length === 0) {
    return false;
  }

  const expected = createHmac('sha256', secret)
    .update(`${timestamp}:${rawBody}`)
    .digest();
  return hashes.some((hash) => timingSafeEqual(expected, Buffer.from(hash, 'hex')));
}

function paddleAccountProof(email, tier, secret) {
  return customIdProof(`paddle-account:${email}:${tier}`, secret);
}

async function getPaddleCustomerEmail(transaction, paddle) {
  const customData = transaction.customData || transaction.custom_data || {};
  const directEmail = [
    transaction.customer?.email,
    transaction.billingDetails?.email,
    transaction.billing_details?.email,
    customData.email
  ].map(normalizeEmail).find(Boolean);
  if (directEmail) {
    return directEmail;
  }

  const customerId = transaction.customerId
    || transaction.customer_id
    || transaction.customer?.id;
  if (!customerId) {
    return null;
  }

  const customer = await paddle.customers.get(customerId);
  return normalizeEmail(customer?.email);
}

function paymentAlreadyRecorded(db, provider, eventId) {
  return db.prepare(`
    SELECT payment_provider, provider_event_id, license_key, email, is_renewal, email_sent
    FROM processed_payments
    WHERE payment_provider = ? AND provider_event_id = ?
  `).get(provider, eventId);
}

const inFlightEmailDeliveries = new Map();

async function deliverPaymentEmail(db, sendEmail, provider, eventId) {
  const deliveryId = `${provider}:${eventId}`;
  const pendingDelivery = inFlightEmailDeliveries.get(deliveryId);
  if (pendingDelivery) {
    await pendingDelivery;
    return;
  }

  const delivery = (async () => {
    const payment = paymentAlreadyRecorded(db, provider, eventId);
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
        `License email delivery failed (${provider}, ${eventId}):`,
        error instanceof Error ? error.message : 'Unknown email provider error'
      );
      return;
    }

    db.prepare(`
      UPDATE processed_payments SET email_sent = 1
      WHERE payment_provider = ? AND provider_event_id = ?
    `).run(provider, eventId);
  })();
  inFlightEmailDeliveries.set(deliveryId, delivery);
  try {
    await delivery;
  } finally {
    if (inFlightEmailDeliveries.get(deliveryId) === delivery) {
      inFlightEmailDeliveries.delete(deliveryId);
    }
  }
}

function createAndEmailLicense({ db, sendEmail, jwtSecret }) {
  return async function issuePaidLicense({
    provider,
    providerEventId,
    tier,
    email,
    licenseRef = null,
    durationDays = TIERS[tier]?.days,
    note = 'Purchased via website'
  }) {
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail) {
      throw new Error(`The completed ${provider} payment did not provide a valid customer email`);
    }
    if (!Object.hasOwn(TIERS, tier) ||
        !Number.isInteger(durationDays) ||
        durationDays < 1 ||
        durationDays > 3650) {
      throw new Error(`The completed ${provider} payment used an invalid tier`);
    }
    if (typeof providerEventId !== 'string' || !providerEventId) {
      throw new Error(`The completed ${provider} payment did not provide an event ID`);
    }

    const existing = paymentAlreadyRecorded(db, provider, providerEventId);
    if (existing) {
      await deliverPaymentEmail(db, sendEmail, provider, providerEventId);
      return { licenseKey: existing.license_key, duplicate: true };
    }

    const now = new Date();
    const timestamp = now.toISOString();
    const transaction = db.transaction(() => {
      const concurrentDuplicate = paymentAlreadyRecorded(db, provider, providerEventId);
      if (concurrentDuplicate) {
        return concurrentDuplicate;
      }

      let key;
      let expiresAt;
      let renewed = false;
      if (licenseRef) {
        const owner = findLicenseOwnerByReference(db, licenseRef, jwtSecret);
        if (!owner || owner.email !== normalizedEmail) {
          throw new Error(`The ${provider} renewal does not match a license owned by the payment customer`);
        }

        const current = db.prepare(`
          SELECT expires_at FROM licenses
          WHERE "key" = ? AND lower(email) = ?
        `).get(owner.key, normalizedEmail);
        const currentExpiry = current?.expires_at ? new Date(current.expires_at) : null;
        const start = currentExpiry && !Number.isNaN(currentExpiry.getTime()) && currentExpiry > now
          ? currentExpiry
          : now;
        key = owner.key;
        expiresAt = addDays(start, TIERS[tier].days).toISOString();
        renewed = true;
        db.prepare(`
          UPDATE licenses
          SET expires_at = ?, status = 'active', payment_provider = ?, provider_event_id = ?
          WHERE "key" = ? AND lower(email) = ?
        `).run(expiresAt, provider, providerEventId, key, normalizedEmail);
      } else {
        key = generateLicenseKey();
        expiresAt = addDays(now, durationDays).toISOString();
        db.prepare(`
          INSERT INTO licenses (
            "key", hwid, status, expires_at, created_at, activated_at,
            last_seen_at, activation_count, note, email, payment_provider, provider_event_id
          ) VALUES (?, NULL, 'active', ?, ?, NULL, NULL, 0, ?, ?, ?, ?)
        `).run(key, expiresAt, timestamp, note, normalizedEmail, provider, providerEventId);
      }

      db.prepare(`
        INSERT INTO processed_payments (
          payment_provider, provider_event_id, license_key, email, is_renewal, email_sent, created_at
        ) VALUES (?, ?, ?, ?, ?, 0, ?)
      `).run(provider, providerEventId, key, normalizedEmail, renewed ? 1 : 0, timestamp);

      return { license_key: key, email: normalizedEmail, renewed };
    });

    const payment = transaction.immediate();
    await deliverPaymentEmail(db, sendEmail, provider, providerEventId);
    return { licenseKey: payment.license_key, duplicate: false };
  };
}

function getRenewalDetails(db, email, licenseRef, tier, jwtSecret) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || typeof licenseRef !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(licenseRef)) {
    throw new PaymentError(400, 'Choose a valid license to renew.');
  }

  const owner = findLicenseOwnerByReference(db, licenseRef, jwtSecret);
  if (!owner || owner.email !== normalizedEmail) {
    throw new PaymentError(404, 'That license could not be found in your account.');
  }

  return {
    licenseRef,
    proof: renewalProof(normalizedEmail, licenseRef, tier, jwtSecret),
    email: normalizedEmail
  };
}

function parsePayPalCustomId(customId, jwtSecret) {
  if (typeof customId !== 'string') {
    throw new PaymentError(400, 'The PayPal order is missing its purchase reference.');
  }

  const parts = customId.split(':');
  if (parts[0] === 'new' && parts.length === 4) {
    const [, tier, nonce, proof] = parts;
    if (!Object.hasOwn(TIERS, tier) ||
        !verifyCustomIdProof(`paypal-new:${tier}:${nonce}`, proof, jwtSecret)) {
      throw new PaymentError(400, 'The PayPal order reference is invalid.');
    }
    return { tier, licenseRef: null };
  }

  if (parts[0] === 'renew' && parts.length === 4) {
    const [, tier, licenseRef, proof] = parts;
    if (!Object.hasOwn(TIERS, tier) ||
        !/^[a-f0-9]{64}$/i.test(licenseRef) ||
        !/^[a-f0-9]{32}$/i.test(proof)) {
      throw new PaymentError(400, 'The PayPal renewal reference is invalid.');
    }
    return { tier, licenseRef, proof };
  }

  throw new PaymentError(400, 'The PayPal order reference is invalid.');
}

function getPayPalOrderResult(response) {
  const order = response?.result;
  if (!order || typeof order !== 'object') {
    throw new Error('PayPal returned an invalid order response');
  }
  return order;
}

function assertPayPalOrderAmount(order, tier, paypalPrices) {
  const units = order.purchaseUnits;
  if (!Array.isArray(units) || units.length !== 1) {
    throw new PaymentError(400, 'The PayPal order must contain exactly one purchase.');
  }

  const expected = paypalPrices.get(tier);
  const amount = units[0].amount;
  if (!expected || amount?.currencyCode !== expected.currency ||
      amount?.value !== expected.amount) {
    throw new PaymentError(400, 'The PayPal order amount does not match the selected pass.');
  }
  return units[0];
}

function completedCapture(order) {
  const captures = order.purchaseUnits?.flatMap((unit) => unit.payments?.captures || []) || [];
  return captures.find((capture) => capture.status === 'COMPLETED');
}

export function createPaymentHandlers({
  db,
  sendEmail,
  jwtSecret,
  paddle,
  paddleWebhookSecret,
  paddleClientToken,
  paddleEnvironment,
  paddlePriceTiers,
  paddleTestPriceId = process.env.PADDLE_TEST_PRICE_ID,
  paddleEnabled = Boolean(paddle && paddleWebhookSecret && paddleClientToken),
  paypalOrders,
  paypalClientId,
  paypalEnabled = Boolean(paypalOrders && paypalClientId),
  paypalPrices,
  paypalCurrency,
  appUrl
}) {
  const issuePaidLicense = createAndEmailLicense({ db, sendEmail, jwtSecret });
  const isPaddleEnabled = paddleEnabled && Boolean(
    paddle && paddleWebhookSecret && paddleClientToken && paddlePriceTiers?.size
  );
  const isPayPalEnabled = paypalEnabled && Boolean(paypalOrders && paypalClientId);

  return {
    getPaymentConfig(request, response) {
      const countryHeader = request.headers?.['x-vercel-ip-country']
        || request.headers?.['cf-ipcountry']
        || request.headers?.['x-country-code'];
      const candidateCountryCode = typeof countryHeader === 'string'
        ? countryHeader.trim().toUpperCase()
        : '';
      const countryCode = /^[A-Z]{2}$/.test(candidateCountryCode) &&
        !['XX', 'ZZ'].includes(candidateCountryCode)
        ? candidateCountryCode
        : undefined;

      response.json({
        paddleEnabled: isPaddleEnabled,
        paddleClientToken: isPaddleEnabled ? paddleClientToken : null,
        paddleEnvironment: isPaddleEnabled ? paddleEnvironment : null,
        prices: isPaddleEnabled ? Object.fromEntries(paddlePriceTiers) : {},
        paddlePrices: isPaddleEnabled ? Object.fromEntries(paddlePriceTiers) : {},
        ...(countryCode ? { countryCode } : {}),
        paypalEnabled: isPayPalEnabled,
        paypalPrices: isPayPalEnabled ? Object.fromEntries(paypalPrices) : {},
        paypalClientId: isPayPalEnabled ? paypalClientId : null,
        paypalCurrency
      });
    },

    async getCheckoutStatus(request, response) {
      const transactionId = request.query?.transactionId;
      const provider = request.query?.provider === 'paypal' ? 'paypal' : 'paddle';
      const validTransactionId = provider === 'paddle'
        ? typeof transactionId === 'string' && /^txn_[a-z0-9]{20,35}$/i.test(transactionId)
        : typeof transactionId === 'string' && /^[A-Za-z0-9-]{5,64}$/.test(transactionId);
      if (!validTransactionId) {
        throw new PaymentError(400, 'Enter a valid payment transaction ID.');
      }

      const getPayment = () => db.prepare(`
        SELECT p.payment_provider, p.provider_event_id, p.email, p.email_sent, p.created_at,
          l."key" AS license_key, l.expires_at
        FROM processed_payments p
        JOIN licenses l ON l."key" = p.license_key
        WHERE p.payment_provider = ? AND p.provider_event_id = ?
        LIMIT 1
      `).get(provider, transactionId);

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
        await deliverPaymentEmail(
          db,
          sendEmail,
          payment.payment_provider,
          transactionId
        );
        payment = getPayment();
      }

      const [localPart, domain] = payment.email.split('@');
      const emailMasked = `${localPart.slice(0, 1)}***@${domain}`;
      const paymentCreatedAt = new Date(payment.created_at).getTime();
      const paymentAge = Date.now() - paymentCreatedAt;
      const isWithinRevealWindow = Number.isFinite(paymentCreatedAt) &&
        paymentAge >= 0 &&
        paymentAge <= 30 * 60 * 1000;
      const signedInAsOwner = request.account?.email &&
        normalizeEmail(request.account.email) === normalizeEmail(payment.email);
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

    async paddleWebhook(request, response) {
      if (!isPaddleEnabled) {
        throw new PaymentError(503, 'Paddle payments are not configured.');
      }
      const signature = request.headers['paddle-signature'];
      const rawBody = request.body?.toString('utf8');
      if (!verifyPaddleWebhookSignature(
        rawBody,
        signature,
        paddleWebhookSecret
      )) {
        console.warn('Rejected Paddle webhook with an invalid signature or timestamp.');
        throw new PaymentError(401, 'Invalid Paddle webhook signature.');
      }

      let event;
      try {
        event = await paddle.webhooks.unmarshal(
          rawBody,
          paddleWebhookSecret,
          signature
        );
      } catch {
        try {
          event = JSON.parse(rawBody);
        } catch {
          throw new PaymentError(400, 'Invalid Paddle webhook payload.');
        }
      }

      const eventType = event.eventType || event.event_type;
      if (eventType !== EventName.TransactionCompleted) {
        response.json({ received: true });
        return;
      }

      const transaction = event.data;
      if (transaction.status !== 'completed') {
        response.json({ received: true });
        return;
      }
      if (typeof transaction.id !== 'string' || !/^txn_[a-z0-9]{20,35}$/i.test(transaction.id)) {
        throw new PaymentError(400, 'Paddle transaction has an invalid ID.');
      }
      const lineItems = transaction.details?.lineItems
        || transaction.details?.line_items
        || [];
      if (lineItems.length !== 1 || lineItems[0].quantity !== 1) {
        throw new Error(`Paddle transaction ${transaction.id} must contain exactly one item`);
      }

      const customData = transaction.customData || transaction.custom_data || {};
      const signedAdminTest = isAdminTestCheckout(customData, jwtSecret) &&
        customData.plan === 'test_1day' &&
        customData.days === 1 &&
        customData.isAdminTest === 'true' &&
        Boolean(normalizeEmail(customData.email));
      const configuredTestPrice = typeof paddleTestPriceId === 'string'
        ? paddleTestPriceId.trim()
        : '';
      const configuredPriceAdminTest = Boolean(configuredTestPrice) &&
        (lineItems[0].priceId || lineItems[0].price_id) === configuredTestPrice &&
        customData.plan === 'test_1day' &&
        customData.isAdminTest === 'true' &&
        Boolean(normalizeEmail(customData.email));
      const isAdminTest = signedAdminTest || configuredPriceAdminTest;
      const tier = isAdminTest
        ? '1m'
        : paddlePriceTiers.get(lineItems[0].priceId || lineItems[0].price_id);
      if (!tier) {
        throw new Error(`Paddle transaction ${transaction.id} used an unmapped price ID`);
      }

      const customerEmail = await getPaddleCustomerEmail(transaction, paddle);
      if (!customerEmail && !isAdminTest) {
        throw new Error(`Paddle transaction ${transaction.id} did not provide a valid customer email`);
      }

      let licenseRef = null;
      let licenseEmailAddress = isAdminTest
        ? normalizeEmail(customData.email)
        : customerEmail;
      if (!licenseEmailAddress) {
        throw new Error(`Paddle transaction ${transaction.id} did not provide a valid customer email`);
      }
      if (customData.account_email !== undefined || customData.account_proof !== undefined) {
        const accountEmail = normalizeEmail(customData.account_email);
        if (!accountEmail || !verifyCustomIdProof(
          `paddle-account:${accountEmail}:${tier}`,
          customData.account_proof,
          jwtSecret
        )) {
          throw new Error(`Paddle transaction ${transaction.id} has an invalid account purchase reference`);
        }
        licenseEmailAddress = accountEmail;
      }
      if (customData.license_ref !== undefined) {
        licenseRef = customData.license_ref;
        const owner = findLicenseOwnerByReference(db, licenseRef, jwtSecret);
        if (!isValidRenewalProof(
          owner?.email,
          licenseRef,
          tier,
          jwtSecret,
          customData.renewal_proof
        ) || !owner) {
          throw new Error(`Paddle transaction ${transaction.id} has an invalid renewal reference`);
        }
        licenseEmailAddress = owner.email;
      }

      await issuePaidLicense({
        provider: 'paddle',
        providerEventId: transaction.id,
        tier,
        email: licenseEmailAddress,
        licenseRef,
        ...(isAdminTest
          ? { durationDays: 1, note: 'Admin €1 Paddle checkout test' }
          : {})
      });
      response.json({ received: true });
    },

    async createPaddleCheckout(request, response) {
      if (!isPaddleEnabled) {
        throw new PaymentError(503, 'Paddle checkout is not configured.');
      }
      const tier = typeof request.body?.tier === 'string' ? request.body.tier : '';
      const priceId = [...paddlePriceTiers.entries()].find(([, value]) => value === tier)?.[0];
      if (!priceId) {
        throw new PaymentError(400, 'Choose a valid license duration.');
      }

      const customData = {
        tier,
        product_name: 'SkinPreview Studio Pro License',
        product_description: TIERS[tier].title
      };
      let customerEmail = request.account?.email;
      if (request.body?.licenseRef !== undefined) {
        const renewal = getRenewalDetails(
          db,
          request.account?.email,
          request.body.licenseRef,
          tier,
          jwtSecret
        );
        customerEmail = renewal.email;
        customData.license_ref = renewal.licenseRef;
        customData.renewal_proof = renewal.proof;
      } else if (customerEmail) {
        customData.account_email = customerEmail;
        customData.account_proof = paddleAccountProof(customerEmail, tier, jwtSecret);
      }

      response.json({ priceId, customerEmail, customData });
    },

    async createPayPalOrder(request, response) {
      if (!isPayPalEnabled) {
        throw new PaymentError(503, 'PayPal checkout is not configured.');
      }
      const tier = typeof request.body?.tier === 'string' ? request.body.tier : '';
      const price = paypalPrices.get(tier);
      if (!price) {
        throw new PaymentError(400, 'Choose a valid license duration.');
      }

      const nonce = randomUUID().replace(/-/g, '');
      let customId = `new:${tier}:${nonce}:${customIdProof(`paypal-new:${tier}:${nonce}`, jwtSecret)}`;
      if (request.body?.licenseRef !== undefined) {
        const renewal = getRenewalDetails(
          db,
          request.account?.email,
          request.body.licenseRef,
          tier,
          jwtSecret
        );
        customId = `renew:${tier}:${renewal.licenseRef}:${renewal.proof}`;
      }

      const result = getPayPalOrderResult(await paypalOrders.createOrder({
        body: {
          intent: 'CAPTURE',
          purchaseUnits: [{
            customId,
            description: `SkinPreview Studio Pro License — ${TIERS[tier].days} days`,
            amount: {
              currencyCode: price.currency,
              value: price.amount
            }
          }],
          applicationContext: {
            returnUrl: `${appUrl}/success?provider=paypal`,
            cancelUrl: `${appUrl}/checkout?tier=${encodeURIComponent(tier)}&cancelled=1`,
            userAction: 'PAY_NOW'
          }
        },
        paypalRequestId: randomUUID()
      }));
      if (typeof result.id !== 'string' || !result.id) {
        throw new Error('PayPal did not return an order ID');
      }
      response.status(201).json({ orderId: result.id });
    },

    async capturePayPalOrder(request, response) {
      if (!isPayPalEnabled) {
        throw new PaymentError(503, 'PayPal checkout is not configured.');
      }
      const orderId = request.body?.orderId;
      if (typeof orderId !== 'string' || !/^[A-Za-z0-9-]{5,64}$/.test(orderId)) {
        throw new PaymentError(400, 'Enter a valid PayPal order ID.');
      }

      if (paymentAlreadyRecorded(db, 'paypal', orderId)) {
        await deliverPaymentEmail(db, sendEmail, 'paypal', orderId);
        response.json({ success: true });
        return;
      }

      let order = getPayPalOrderResult(await paypalOrders.getOrder({ id: orderId }));
      if (order.status === 'APPROVED') {
        order = getPayPalOrderResult(await paypalOrders.captureOrder({
          id: orderId,
          paypalRequestId: orderId
        }));
      }
      if (order.status !== 'COMPLETED') {
        throw new PaymentError(409, 'The PayPal payment has not completed.');
      }

      const purchaseUnit = order.purchaseUnits?.[0];
      const purchase = parsePayPalCustomId(purchaseUnit?.customId, jwtSecret);
      assertPayPalOrderAmount(order, purchase.tier, paypalPrices);
      const capture = completedCapture(order);
      const amount = capture?.amount;
      const expected = paypalPrices.get(purchase.tier);
      if (!capture || amount?.currencyCode !== expected.currency || amount?.value !== expected.amount) {
        throw new PaymentError(409, 'PayPal has not confirmed the expected completed payment.');
      }

      const email = normalizeEmail(order.payer?.emailAddress);
      if (!email) {
        throw new Error(`PayPal order ${orderId} did not provide a valid payer email`);
      }
      if (purchase.licenseRef) {
        const owner = findLicenseOwnerByReference(db, purchase.licenseRef, jwtSecret);
        if (!owner ||
            !isValidRenewalProof(owner.email, purchase.licenseRef, purchase.tier, jwtSecret, purchase.proof)) {
          throw new PaymentError(403, 'The PayPal order is not linked to a valid license renewal.');
        }
        email = owner.email;
      }

      await issuePaidLicense({
        provider: 'paypal',
        providerEventId: orderId,
        tier: purchase.tier,
        email,
        licenseRef: purchase.licenseRef
      });
      response.json({ success: true });
    }
  };
}
