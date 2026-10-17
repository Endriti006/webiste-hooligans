const paddleScriptUrl = 'https://cdn.paddle.com/paddle/v2/paddle.js';
const paddleListeners = new Set();

let paddleScriptPromise;
let paddleInitializationPromise;
let paddleInitializationKey;

function loadPaddle() {
  if (window.Paddle) {
    return Promise.resolve(window.Paddle);
  }
  if (paddleScriptPromise) {
    return paddleScriptPromise;
  }

  paddleScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = paddleScriptUrl;
    script.async = true;
    script.onload = () => window.Paddle
      ? resolve(window.Paddle)
      : reject(new Error('Paddle.js did not initialize.'));
    script.onerror = () => reject(new Error('Paddle.js could not be loaded.'));
    document.head.appendChild(script);
  }).catch((error) => {
    paddleScriptPromise = null;
    throw error;
  });

  return paddleScriptPromise;
}

export function initializePaddle({ token, environment }) {
  if (!token || !['sandbox', 'production'].includes(environment)) {
    return Promise.reject(new Error('Paddle checkout is not configured correctly.'));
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
  paddleInitializationPromise = loadPaddle().then((paddle) => {
    if (environment === 'sandbox') {
      paddle.Environment.set('sandbox');
    }
    paddle.Initialize({
      token,
      eventCallback: (event) => {
        for (const listener of paddleListeners) {
          listener(event);
        }
      }
    });
    return paddle;
  }).catch((error) => {
    paddleInitializationPromise = null;
    paddleInitializationKey = null;
    throw error;
  });

  return paddleInitializationPromise;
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
        theme: 'dark',
        successUrl: `${window.location.origin}/success?provider=paddle`
      }
    });
  } catch (error) {
    unsubscribe();
    throw error;
  }

  return unsubscribe;
}
