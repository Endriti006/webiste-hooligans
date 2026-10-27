import { createHmac, timingSafeEqual } from 'node:crypto';

export function createAdminTestCheckoutProof(nonce, secret) {
  return createHmac('sha256', secret)
    .update(`admin-paddle-test:${nonce}`)
    .digest('hex');
}

export function isAdminTestCheckout(customData, secret) {
  const testData = customData?.admin_test_checkout;
  if (!testData || typeof testData !== 'object' ||
      typeof testData.nonce !== 'string' ||
      !/^[a-f0-9-]{36}$/i.test(testData.nonce) ||
      typeof testData.proof !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(testData.proof)) {
    return false;
  }

  const expected = Buffer.from(createAdminTestCheckoutProof(testData.nonce, secret), 'hex');
  const supplied = Buffer.from(testData.proof, 'hex');
  return timingSafeEqual(expected, supplied);
}
