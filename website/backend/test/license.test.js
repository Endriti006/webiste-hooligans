import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, generateLicenseKey, licenseReference, normalizeEmail, referencesMatch, TIERS } from '../src/license.js';
import { InMemoryRateLimiter } from '../src/rate-limit.js';

test('license keys use four groups of five uppercase letters and digits', () => {
  for (let count = 0; count < 100; count += 1) {
    const key = generateLicenseKey();
    assert.match(key, /^[A-Z0-9]{5}(?:-[A-Z0-9]{5}){3}$/);
  }
});

test('license tiers preserve their supported durations', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(TIERS).map(([tier, config]) => [tier, config.days])),
    { '1m': 30, '6m': 180, '9m': 270, '12m': 365 }
  );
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
