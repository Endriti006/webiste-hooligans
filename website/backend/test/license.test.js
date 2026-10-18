import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, generateLicenseKey, getPaddlePriceConfiguration, getPayPalConfiguration, getPayPalPriceConfiguration, isValidRenewalProof, licenseReference, normalizeEmail, referencesMatch, renewalProof, TIERS } from '../src/license.js';
import { InMemoryRateLimiter } from '../src/rate-limit.js';

test('license keys use four groups of five uppercase letters and digits', () => {
  for (let count = 0; count < 100; count += 1) {
    const key = generateLicenseKey();
    assert.match(key, /^[A-Z0-9]{5}(?:-[A-Z0-9]{5}){3}$/);
  }
});

test('tier configuration maps all four durations to distinct Paddle prices', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(TIERS).map(([tier, config]) => [tier, config.days])),
    { '1m': 30, '6m': 180, '9m': 270, '12m': 365 }
  );

  const prices = getPaddlePriceConfiguration({
    PADDLE_PRICE_1M: 'pri_01m561f841xt3cr8gey0804ycm',
    PADDLE_PRICE_6M: 'pri_01m561h1d7b1nh80zqd3wtpzpt',
    PADDLE_PRICE_9M: 'pri_01m561hns8f0e0753pap8mh55q',
    PADDLE_PRICE_12M: 'pri_01m561j9anw2bvdhc71vdfpp94'
  });
  assert.equal(prices.get('pri_01m561f841xt3cr8gey0804ycm'), '1m');
  assert.throws(() => getPaddlePriceConfiguration({}), /PADDLE_PRICE_1M/);
  assert.throws(() => getPaddlePriceConfiguration({
    PADDLE_PRICE_1M: 'same',
    PADDLE_PRICE_6M: 'same',
    PADDLE_PRICE_9M: 'pri_01m561hns8f0e0753pap8mh55q',
    PADDLE_PRICE_12M: 'pri_01m561j9anw2bvdhc71vdfpp94'
  }), /unique Paddle Price ID/);
});

test('PayPal price configuration validates fixed amounts and currency', () => {
  const prices = getPayPalPriceConfiguration({
    PAYPAL_CURRENCY: 'eur',
    PAYPAL_PRICE_1M: '50',
    PAYPAL_PRICE_6M: '250',
    PAYPAL_PRICE_9M: '350',
    PAYPAL_PRICE_12M: '450'
  });
  assert.deepEqual(prices.get('1m'), { amount: '50.00', currency: 'EUR' });
  assert.throws(() => getPayPalPriceConfiguration({
    PAYPAL_PRICE_1M: '0',
    PAYPAL_PRICE_6M: '250',
    PAYPAL_PRICE_9M: '350',
    PAYPAL_PRICE_12M: '450'
  }), /positive amount/);
  assert.throws(() => getPayPalPriceConfiguration({
    PAYPAL_CURRENCY: 'EURO',
    PAYPAL_PRICE_1M: '50',
    PAYPAL_PRICE_6M: '250',
    PAYPAL_PRICE_9M: '350',
    PAYPAL_PRICE_12M: '450'
  }), /three-letter/);
});

test('PayPal can be omitted for Paddle-only startup but requires complete configuration when enabled', () => {
  const disabled = getPayPalConfiguration({});
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.clientId, null);
  assert.equal(disabled.clientSecret, null);
  assert.equal(disabled.environment, null);
  assert.deepEqual(Object.fromEntries(disabled.prices), {});

  assert.throws(() => getPayPalConfiguration({
    PAYPAL_CLIENT_ID: 'client-id'
  }), /Set both PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET/);
  assert.throws(() => getPayPalConfiguration({
    PAYPAL_CLIENT_SECRET: 'client-secret'
  }), /Set both PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET/);

  const enabled = getPayPalConfiguration({
    PAYPAL_CLIENT_ID: ' client-id ',
    PAYPAL_CLIENT_SECRET: ' client-secret ',
    PAYPAL_ENV: 'SANDBOX',
    PAYPAL_CURRENCY: 'eur',
    PAYPAL_PRICE_1M: '50',
    PAYPAL_PRICE_6M: '250',
    PAYPAL_PRICE_9M: '350',
    PAYPAL_PRICE_12M: '450'
  });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.clientId, 'client-id');
  assert.equal(enabled.clientSecret, 'client-secret');
  assert.equal(enabled.environment, 'sandbox');
  assert.equal(enabled.currency, 'EUR');
  assert.deepEqual(enabled.prices.get('1m'), { amount: '50.00', currency: 'EUR' });
  assert.throws(() => getPayPalConfiguration({
    PAYPAL_CLIENT_ID: 'client-id',
    PAYPAL_CLIENT_SECRET: 'client-secret'
  }), /PAYPAL_ENV/);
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

test('renewal proofs bind account email, license reference, and tier', () => {
  const proof = renewalProof('owner@example.com', 'a'.repeat(64), '1m', 'secret');
  assert.equal(isValidRenewalProof('owner@example.com', 'a'.repeat(64), '1m', 'secret', proof), true);
  assert.equal(isValidRenewalProof('other@example.com', 'a'.repeat(64), '1m', 'secret', proof), false);
  assert.equal(isValidRenewalProof('owner@example.com', 'a'.repeat(64), '6m', 'secret', proof), false);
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
