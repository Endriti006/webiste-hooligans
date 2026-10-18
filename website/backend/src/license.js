import { randomInt, createHmac, timingSafeEqual } from 'node:crypto';

export const TIERS = Object.freeze({
  '1m': Object.freeze({ days: 30, paddlePriceEnv: 'PADDLE_PRICE_1M', paypalPriceEnv: 'PAYPAL_PRICE_1M' }),
  '6m': Object.freeze({ days: 180, paddlePriceEnv: 'PADDLE_PRICE_6M', paypalPriceEnv: 'PAYPAL_PRICE_6M' }),
  '9m': Object.freeze({ days: 270, paddlePriceEnv: 'PADDLE_PRICE_9M', paypalPriceEnv: 'PAYPAL_PRICE_9M' }),
  '12m': Object.freeze({ days: 365, paddlePriceEnv: 'PADDLE_PRICE_12M', paypalPriceEnv: 'PAYPAL_PRICE_12M' })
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
