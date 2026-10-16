import { randomInt, createHmac, timingSafeEqual } from 'node:crypto';

export const TIERS = Object.freeze({
  '3d': Object.freeze({ days: 3, priceEnv: 'STRIPE_PRICE_3D' }),
  '7d': Object.freeze({ days: 7, priceEnv: 'STRIPE_PRICE_7D' }),
  '30d': Object.freeze({ days: 30, priceEnv: 'STRIPE_PRICE_30D' }),
  '365d': Object.freeze({ days: 365, priceEnv: 'STRIPE_PRICE_365D' })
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

export function getPriceConfiguration(env) {
  const priceIds = new Map();

  for (const [tier, { priceEnv }] of Object.entries(TIERS)) {
    const priceId = env[priceEnv]?.trim();
    if (!priceId) {
      throw new Error(`Missing required environment variable ${priceEnv}`);
    }
    if (priceIds.has(priceId)) {
      throw new Error(`${priceEnv} must use a unique Stripe Price ID`);
    }
    priceIds.set(priceId, tier);
  }

  return priceIds;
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
