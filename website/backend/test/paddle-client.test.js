import test from 'node:test';
import assert from 'node:assert/strict';

test('Paddle checkout initializes once and opens each configured one-time price at quantity one', async () => {
  const originalWindow = globalThis.window;
  const events = [];
  const opens = [];
  const environments = [];
  const pricePreviewRequests = [];
  let initializeCount = 0;
  let paddleEventCallback;
  const paddle = {
    Environment: { set: (environment) => environments.push(environment) },
    Initialize: ({ eventCallback }) => {
      initializeCount += 1;
      paddleEventCallback = eventCallback;
    },
    PricePreview: async (request) => {
      pricePreviewRequests.push(request);
      return {
        data: {
          details: {
            lineItems: [{ formattedTotals: { total: `localized-${request.items[0].priceId}` } }]
          }
        }
      };
    },
    Checkout: { open: (options) => opens.push(options) }
  };
  globalThis.window = {
    PaddleBillingV1: paddle,
    location: { origin: 'http://localhost:5173' }
  };

  try {
    const { getPaddlePricePreviews, openPaddleCheckout, openPaddleTransaction } = await import(
      `../../frontend/src/paddle.js?test=${Date.now()}`
    );
    const { normalizePaddlePaymentConfig } = await import(
      `../../frontend/src/payment-config.js?test=${Date.now()}`
    );
    const prices = [
      ['1m', 'pri_01m561f841xt3cr8gey0804ycm'],
      ['6m', 'pri_01m561h1d7b1nh80zqd3wtpzpt'],
      ['9m', 'pri_01m561hns8f0e0753pap8mh55q'],
      ['12m', 'pri_01m561j9anw2bvdhc71vdfpp94']
    ];
    const paymentConfig = {
      paddleClientToken: 'test_sandbox_token',
      paddleEnvironment: 'sandbox',
      countryCode: 'US',
      paddlePrices: Object.fromEntries(prices.map(([tier, priceId]) => [priceId, tier]))
    };
    const config = normalizePaddlePaymentConfig(paymentConfig);
    assert.equal(config.token, paymentConfig.paddleClientToken);
    assert.equal(config.environment, paymentConfig.paddleEnvironment);
    assert.equal(config.countryCode, paymentConfig.countryCode);
    assert.deepEqual(config.paddlePrices, paymentConfig.paddlePrices);
    const previews = await getPaddlePricePreviews(config);
    await getPaddlePricePreviews({ ...config, countryCode: undefined });

    for (const [tier, priceId] of prices) {
      const unsubscribe = await openPaddleCheckout(
        config,
        {
          priceId,
          customerEmail: tier === '1m' ? 'customer@example.com' : undefined,
          customData: { tier }
        },
        (event) => events.push(event.name)
      );
      unsubscribe();
    }

    const cancellationUnsubscribe = await openPaddleCheckout(
      config,
      { priceId: prices[0][1] },
      (event) => events.push(event.name)
    );
    paddleEventCallback({ name: 'checkout.closed' });
    const transactionUnsubscribe = await openPaddleTransaction(
      config,
      {
        transactionId: 'txn_12345678901234567890',
        customerEmail: 'buyer@example.com'
      },
      (event) => events.push(event.name)
    );
    paddleEventCallback({
      name: 'checkout.completed',
      data: { transaction_id: 'txn_12345678901234567890' }
    });

    assert.equal(initializeCount, 1);
    assert.deepEqual(environments, ['sandbox']);
    assert.deepEqual(
      previews,
      Object.fromEntries(prices.map(([tier, priceId]) => [tier, `localized-${priceId}`]))
    );
    assert.deepEqual(
      pricePreviewRequests,
      [
        ...prices.map(([, priceId]) => ({
          items: [{ priceId, quantity: 1 }],
          address: { countryCode: 'US' }
        })),
        ...prices.map(([, priceId]) => ({ items: [{ priceId, quantity: 1 }] }))
      ]
    );
    assert.deepEqual(
      opens.slice(0, 5).map(({ items }) => items),
      [...prices, ['1m', prices[0][1]]].map(([, priceId]) => [{ priceId, quantity: 1 }])
    );
    assert.deepEqual(opens.slice(0, 4).map(({ customData }) => customData.tier), prices.map(([tier]) => tier));
    assert.deepEqual(opens[0].customer, { email: 'customer@example.com' });
    assert.deepEqual(opens[0].settings, {
      displayMode: 'overlay',
      variant: 'one-page',
      theme: 'dark'
    });
    assert.equal(opens.at(-1).transactionId, 'txn_12345678901234567890');
    assert.deepEqual(opens.at(-1).customer, { email: 'buyer@example.com' });
    assert.deepEqual(events, ['checkout.closed', 'checkout.completed']);
    cancellationUnsubscribe();
    transactionUnsubscribe();
  } finally {
    if (originalWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
  }
});
