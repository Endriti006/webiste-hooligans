import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, generateLicenseKey, getPriceConfiguration, licenseReference, normalizeEmail, referencesMatch, TIERS } from '../src/license.js';
import { InMemoryRateLimiter } from '../src/rate-limit.js';

test('license keys use four groups of five uppercase letters and digits', () => {
  for (let count = 0; count < 100; count += 1) {
    const key = generateLicenseKey();
    assert.match(key, /^[A-Z0-9]{5}(?:-[A-Z0-9]{5}){3}$/);
  }
});

test('tier configuration has the four required day counts and distinct Stripe prices', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(TIERS).map(([tier, config]) => [tier, config.days])),
    { '3d': 3, '7d': 7, '30d': 30, '365d': 365 }
  );

  const prices = getPriceConfiguration({
    STRIPE_PRICE_3D: 'price_3',
    STRIPE_PRICE_7D: 'price_7',
    STRIPE_PRICE_30D: 'price_30',
    STRIPE_PRICE_365D: 'price_365'
  });
  assert.equal(prices.get('price_30'), '30d');
  assert.throws(() => getPriceConfiguration({}), /STRIPE_PRICE_3D/);
  assert.throws(() => getPriceConfiguration({
    STRIPE_PRICE_3D: 'same',
    STRIPE_PRICE_7D: 'same',
    STRIPE_PRICE_30D: 'price_30',
    STRIPE_PRICE_365D: 'price_365'
  }), /unique Stripe Price ID/);
});

test('license references are stable and do not compare equal for a different key', () => {
  const reference = licenseReference('ABCDE-FGHIJ-KLMNO-PQRST', 'a'.repeat(32));
  assert.equal(referencesMatch(reference, reference), true);
  assert.equal(referencesMatch(reference, licenseReference('ABCDE-FGHIJ-KLMNO-QRSTU', 'a'.repeat(32))), false);
  assert.equal(referencesMatch(reference, 'invalid'), false);
});

test('date extension adds whole days and email normalization is predictable', () => {
  assert.equal(addDays(new Date('2026-01-01T00:00:00.000Z'), 3).toISOString(), '2026-01-04T00:00:00.000Z');
  assert.equal(normalizeEmail('  Customer@Example.com  '), 'customer@example.com');
  assert.equal(normalizeEmail('invalid address'), null);
});

test('in-memory rate limiter blocks requests after its configured allowance', () => {
  const limiter = new InMemoryRateLimiter();
  assert.equal(limiter.consume('email:user', 2, 1000, 100).allowed, true);
  assert.equal(limiter.consume('email:user', 2, 1000, 200).allowed, true);
  assert.deepEqual(limiter.consume('email:user', 2, 1000, 300), {
    allowed: false,
    retryAfterSeconds: 1
  });
});
