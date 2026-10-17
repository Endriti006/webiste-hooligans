import test from 'node:test';
import assert from 'node:assert/strict';

test('Paddle checkout initializes once and opens each configured one-time price at quantity one', async () => {
  const originalWindow = globalThis.window;
  const events = [];
  const opens = [];
  const environments = [];
  let initializeCount = 0;
  let paddleEventCallback;
  const paddle = {
    Environment: { set: (environment) => environments.push(environment) },
    Initialize: ({ eventCallback }) => {
      initializeCount += 1;
      paddleEventCallback = eventCallback;
    },
    Checkout: { open: (options) => opens.push(options) }
  };
  globalThis.window = {
    Paddle: paddle,
    location: { origin: 'http://localhost:5173' }
  };

  try {
    const { openPaddleCheckout } = await import(
      `../../frontend/src/paddle.js?test=${Date.now()}`
    );
    const prices = [
      ['1m', 'pri_01m561f841xt3cr8gey0804ycm'],
      ['6m', 'pri_01m561h1d7b1nh80zqd3wtpzpt'],
      ['9m', 'pri_01m561hns8f0e0753pap8mh55q'],
      ['12m', 'pri_01m561j9anw2bvdhc71vdfpp94']
    ];

    for (const [tier, priceId] of prices) {
      const unsubscribe = await openPaddleCheckout(
        { token: 'test_sandbox_token', environment: 'sandbox' },
        { priceId, customData: { tier } },
        (event) => events.push(event.name)
      );
      unsubscribe();
    }

    const cancellationUnsubscribe = await openPaddleCheckout(
      { token: 'test_sandbox_token', environment: 'sandbox' },
      { priceId: prices[0][1] },
      (event) => events.push(event.name)
    );
    paddleEventCallback({ name: 'checkout.closed' });

    assert.equal(initializeCount, 1);
    assert.deepEqual(environments, ['sandbox']);
    assert.deepEqual(
      opens.map(({ items }) => items),
      [...prices, ['1m', prices[0][1]]].map(([, priceId]) => [{ priceId, quantity: 1 }])
    );
    assert.deepEqual(opens.slice(0, 4).map(({ customData }) => customData.tier), prices.map(([tier]) => tier));
    assert.deepEqual(events, ['checkout.closed']);
    cancellationUnsubscribe();
  } finally {
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  }
});
