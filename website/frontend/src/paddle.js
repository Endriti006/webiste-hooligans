import { initializePaddle as initializePaddleJs } from '@paddle/paddle-js';

const paddleListeners = new Set();
const tierIds = ['1m', '6m', '9m', '12m'];

let paddleInitializationPromise;
let paddleInitializationKey;
let activePaddle;

export function initializePaddle({ token, environment }) {
  if (!token || !['sandbox', 'production'].includes(environment)) {
    return Promise.reject(new Error('Paddle checkout is not configured correctly.'));
  }
  if (environment === 'sandbox' && !token.startsWith('test_')) {
    return Promise.reject(new Error('Sandbox Paddle checkout requires a test_ client-side token.'));
  }

  const initializationKey = `${environment}:${token}`;
  if (paddleInitializationPromise) {
    if (paddleInitializationKey !== initializationKey) {
      return Promise.reject(new Error(
        'Paddle.js is already initialized with a different environment or client token.'
      ));
    }
    return paddleInitializationPromise;
  }

  paddleInitializationKey = initializationKey;
  paddleInitializationPromise = initializePaddleJs({
    token,
    environment,
    eventCallback: (event) => {
      for (const listener of paddleListeners) {
        listener(event);
      }
    }
  }).then((paddle) => {
    if (!paddle) {
      throw new Error('Paddle.js failed to initialize.');
    }
    activePaddle = paddle;
    return paddle;
  }).catch((error) => {
    paddleInitializationPromise = null;
    paddleInitializationKey = null;
    activePaddle = null;
    throw error;
  });

  return paddleInitializationPromise;
}

export function closePaddleCheckout() {
  activePaddle?.Checkout?.close?.();
}

export async function getPaddlePricePreviews(config) {
  const paddle = await initializePaddle(config);
  const priceIdByTier = Object.fromEntries(
    Object.entries(config.paddlePrices || {}).map(([priceId, tier]) => [tier, priceId])
  );

  const previews = await Promise.all(tierIds.map(async (tier) => {
    const priceId = priceIdByTier[tier];
    if (!priceId) {
      throw new Error(`Paddle price for the ${tier} license pass is not configured.`);
    }

    const preview = await paddle.PricePreview({
      items: [{ priceId, quantity: 1 }],
      ...(config.countryCode ? { address: { countryCode: config.countryCode } } : {})
    });
    const formattedTotal = preview.data?.details?.lineItems?.[0]?.formattedTotals?.total;
    if (typeof formattedTotal !== 'string' || !formattedTotal) {
      throw new Error(`Paddle did not return a price for the ${tier} license pass.`);
    }
    return [tier, formattedTotal];
  }));

  return Object.fromEntries(previews);
}

export function addPaddleEventListener(listener) {
  paddleListeners.add(listener);
  return () => paddleListeners.delete(listener);
}

export async function openPaddleCheckout(
  config,
  { priceId, customerEmail, customData },
  eventHandler
) {
  const paddle = await initializePaddle(config);
  let unsubscribe = () => {};
  if (eventHandler) {
    unsubscribe = addPaddleEventListener((event) => {
      eventHandler(event);
      if (['checkout.closed', 'checkout.completed', 'checkout.error'].includes(event.name)) {
        unsubscribe();
      }
    });
  }

  try {
    paddle.Checkout.open({
      items: [{ priceId, quantity: 1 }],
      ...(customData ? { customData } : {}),
      ...(customerEmail ? { customer: { email: customerEmail } } : {}),
      settings: {
        displayMode: 'overlay',
        variant: 'one-page',
        theme: 'dark'
      }
    });
  } catch (error) {
    unsubscribe();
    throw error;
  }

  return unsubscribe;
}

export async function openPaddleTransaction(
  config,
  { transactionId, customerEmail },
  eventHandler
) {
  const paddle = await initializePaddle(config);
  let unsubscribe = () => {};
  if (eventHandler) {
    unsubscribe = addPaddleEventListener((event) => {
      eventHandler(event);
      if (['checkout.closed', 'checkout.completed', 'checkout.error'].includes(event.name)) {
        unsubscribe();
      }
    });
  }

  try {
    paddle.Checkout.open({
      transactionId,
      ...(customerEmail ? { customer: { email: customerEmail } } : {}),
      settings: {
        displayMode: 'overlay',
        variant: 'one-page',
        theme: 'dark'
      }
    });
  } catch (error) {
    unsubscribe();
    throw error;
  }

  return unsubscribe;
}
