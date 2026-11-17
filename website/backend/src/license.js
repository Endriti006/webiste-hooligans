import { randomInt, createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const TIERS = Object.freeze({
  '1m': Object.freeze({ days: 30, title: 'SkinPreview Studio — 1 Month License', paddlePriceEnv: 'PADDLE_PRICE_1M', paypalPriceEnv: 'PAYPAL_PRICE_1M' }),
  '6m': Object.freeze({ days: 180, title: 'SkinPreview Studio — 6 Months License', paddlePriceEnv: 'PADDLE_PRICE_6M', paypalPriceEnv: 'PAYPAL_PRICE_6M' }),
  '9m': Object.freeze({ days: 270, title: 'SkinPreview Studio — 9 Months License', paddlePriceEnv: 'PADDLE_PRICE_9M', paypalPriceEnv: 'PAYPAL_PRICE_9M' }),
  '12m': Object.freeze({ days: 365, title: 'SkinPreview Studio — 1 Year License', paddlePriceEnv: 'PADDLE_PRICE_12M', paypalPriceEnv: 'PAYPAL_PRICE_12M' })
});

const KEY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export function generateLicenseKey() {
  const characters = Array.from(
    { length: 20 },
    () => KEY_ALPHABET[randomInt(KEY_ALPHABET.length)]
  );

  return [0, 5, 10, 15]
    .map((start) => characters.slice(start, start + 5).join(''))
    .join('-');
}

export function addDays(date, days) {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

export function createTestLicense(db, { days = 1, note = 'admin-1day-test' } = {}) {
  if (!Number.isInteger(days) || days < 1) {
    throw new TypeError('days must be a positive integer');
  }
  if (typeof note !== 'string' || note.length > 120) {
    throw new TypeError('note must be a string of at most 120 characters');
  }

  const cappedDays = Math.min(days, 365);
  const now = new Date();
  const expiresAt = addDays(now, cappedDays).toISOString();
  const licenseKey = generateLicenseKey();
  db.prepare(`
    INSERT INTO licenses ("key", status, expires_at, created_at, note)
    VALUES (?, 'active', ?, ?, ?)
  `).run(licenseKey, expiresAt, now.toISOString(), note);

  return { licenseKey, expiresAt, days: cappedDays, note };
}

export function adminSecretsMatch(configured, candidate) {
  if (typeof configured !== 'string' || !configured || typeof candidate !== 'string') {
    return false;
  }

  const configuredHash = createHash('sha256').update(configured).digest();
  const candidateHash = createHash('sha256').update(candidate).digest();
  return timingSafeEqual(configuredHash, candidateHash);
}

export function createAdminTestKeyHandler({ db, limiter, getAdminSecret = () => process.env.ADMIN_SECRET }) {
  return function createAdminTestKey(request, response) {
    const ip = request.ip || request.socket?.remoteAddress || 'unknown';
    const limits = limiter.consume(
      `admin-test-key:ip:${ip}`,
      10,
      15 * 60 * 1000
    );
    if (!limits.allowed) {
      response.set('Retry-After', String(limits.retryAfterSeconds));
      response.status(429).json({ error: 'Too many key requests. Please try again later.' });
      return;
    }

    const suppliedSecret = request.get('x-admin-secret') || request.body?.secret;
    if (!adminSecretsMatch(getAdminSecret(), suppliedSecret)) {
      response.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const requestedDays = request.body?.days === undefined ? 1 : request.body.days;
    const note = request.body?.note === undefined ? 'admin-1day-test' : request.body.note;
    try {
      if (!Number.isInteger(requestedDays) || requestedDays < 1) {
        response.status(400).json({ error: 'days must be a positive integer.' });
        return;
      }
      if (typeof note !== 'string' || note.length > 120) {
        response.status(400).json({ error: 'note must be a string of at most 120 characters.' });
        return;
      }

      response.status(201).json(createTestLicense(db, {
        days: requestedDays,
        note
      }));
    } catch (error) {
      console.error('Admin test license creation failed:', error);
      response.status(500).json({ error: 'The test license could not be created.' });
    }
  };
}

export function getPaddlePriceConfiguration(env) {
  const priceIds = new Map();

  for (const [tier, { paddlePriceEnv }] of Object.entries(TIERS)) {
    const priceId = env[paddlePriceEnv]?.trim();
    if (!priceId) {
      throw new Error(`Missing required environment variable ${paddlePriceEnv}`);
    }
    if (priceIds.has(priceId)) {
      throw new Error(`${paddlePriceEnv} must use a unique Paddle Price ID`);
    }
    priceIds.set(priceId, tier);
  }

  return priceIds;
}

export function getPayPalPriceConfiguration(env) {
  const currency = (env.PAYPAL_CURRENCY || 'USD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new Error('PAYPAL_CURRENCY must be a three-letter currency code');
  }

  const prices = new Map();
  for (const [tier, { paypalPriceEnv }] of Object.entries(TIERS)) {
    const amount = env[paypalPriceEnv]?.trim();
    if (!amount) {
      throw new Error(`Missing required environment variable ${paypalPriceEnv}`);
    }
    if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amount) ||
        !Number.isFinite(Number(amount)) || Number(amount) <= 0) {
      throw new Error(`${paypalPriceEnv} must be a positive amount with at most two decimal places`);
    }
    prices.set(tier, { amount: Number(amount).toFixed(2), currency });
  }

  return prices;
}

export function getPayPalConfiguration(env) {
  const clientId = env.PAYPAL_CLIENT_ID?.trim() || '';
  const clientSecret = env.PAYPAL_CLIENT_SECRET?.trim() || '';
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error('Set both PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET, or leave both unset to disable PayPal');
  }

  if (!clientId) {
    return {
      enabled: false,
      clientId: null,
      clientSecret: null,
      environment: null,
      currency: 'USD',
      prices: new Map()
    };
  }

  const environment = env.PAYPAL_ENV?.trim().toLowerCase();
  if (!environment) {
    throw new Error('Missing required environment variable PAYPAL_ENV');
  }
  if (!['sandbox', 'live'].includes(environment)) {
    throw new Error('PAYPAL_ENV must be either sandbox or live');
  }

  const currency = (env.PAYPAL_CURRENCY || 'USD').trim().toUpperCase();
  const prices = getPayPalPriceConfiguration({
    ...env,
    PAYPAL_CURRENCY: currency
  });

  return {
    enabled: true,
    clientId,
    clientSecret,
    environment,
    currency,
    prices
  };
}

export function renewalProof(email, licenseRef, tier, secret) {
  return createHmac('sha256', secret)
    .update(`renew:${email}:${licenseRef}:${tier}`)
    .digest('hex')
    .slice(0, 32);
}

export function isValidRenewalProof(email, licenseRef, tier, secret, proof) {
  if (typeof proof !== 'string' || !/^[a-f0-9]{32}$/i.test(proof)) {
    return false;
  }

  const expected = renewalProof(email, licenseRef, tier, secret);
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(proof, 'hex'));
}

export function licenseReference(key, secret) {
  return createHmac('sha256', secret).update(`license:${key}`).digest('hex');
}

export function referencesMatch(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) {
    return false;
  }

  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

export function normalizeEmail(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return null;
  }

  return email;
}
