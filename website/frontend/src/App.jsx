import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { closePaddleCheckout, getPaddlePricePreviews, openPaddleCheckout, openPaddleTransaction } from './paddle.js';
import { normalizePaddlePaymentConfig } from './payment-config.js';

const plans = [
  { id: '1m', days: '1 Month', price: '€50', detail: 'One month of full access' },
  { id: '6m', days: '6 Months', price: '€250', detail: 'Six months of full access' },
  { id: '9m', days: '9 Months', price: '€350', detail: 'Nine months of full access' },
  { id: '12m', days: '1 Year', price: '€450', detail: 'Best for long-term use' }
];

const bundleFeatures = [
  'HooligansBot focus modes (F2–F5), smart bus recovery, curb climbing, and global anti-stuck watchdog',
  'SkinPreview in-game skin and class preview UI (F6)',
  'One-click Windows installer for BepInEx, both plugins, and the standalone License Activator',
  'Self-service HWID reset from your account, once every 24 hours'
];

function formatPrice(price) {
  if (!price) return null;
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: price.currency
  }).format(Number(price.amount));
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    credentials: 'same-origin',
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers
    }
  });

  if (response.status === 204) {
    return null;
  }
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Something went wrong. Please try again.');
    error.status = response.status;
    error.retryAfterSeconds = Number(response.headers.get('Retry-After')) || 0;
    throw error;
  }
  return result;
}

function finishPaddleCheckout(transactionId, navigate) {
  if (!transactionId) {
    window.setTimeout(() => {
      try {
        closePaddleCheckout();
      } finally {
        navigate('/success?provider=paddle');
      }
    }, 3000);
    return;
  }

  const statusUrl = `/api/checkout-status?provider=paddle&transactionId=${encodeURIComponent(transactionId)}`;
  void (async () => {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      try {
        const status = await api(statusUrl);
        if (status.status === 'completed') return;
      } catch (error) {
        console.error('Could not prefetch Paddle checkout status:', error);
        return;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
  })();

  window.setTimeout(() => {
    try {
      closePaddleCheckout();
    } finally {
      navigate(`/success?provider=paddle&transactionId=${encodeURIComponent(transactionId)}`);
    }
  }, 3000);
}

const sdkLoads = new Map();

function loadSdk(url, globalName) {
  if (window[globalName]) {
    return Promise.resolve(window[globalName]);
  }
  if (sdkLoads.has(url)) {
    return sdkLoads.get(url);
  }

  const loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.onload = () => window[globalName]
      ? resolve(window[globalName])
      : reject(new Error(`${globalName} did not initialize`));
    script.onerror = () => reject(new Error(`Could not load ${globalName}`));
    document.head.appendChild(script);
  }).catch((error) => {
    sdkLoads.delete(url);
    throw error;
  });
  sdkLoads.set(url, loading);
  return loading;
}

function Header() {
  return (
    <header className="site-header">
      <Link className="brand" to="/" aria-label="HooligansBot home">
        <span className="brand-mark">H</span>
        <span>HooligansBot</span>
      </Link>
      <nav aria-label="Main navigation">
        <NavLink to="/#how-it-works">How it works</NavLink>
        <Link to="/faq">FAQ</Link>
        <Link to="/account">Account</Link>
        <Link className="nav-signin" to="/account">Sign in</Link>
      </nav>
    </header>
  );
}

function Footer() {
  return (
    <footer className="site-footer">
      <Link className="brand footer-brand" to="/">
        <span className="brand-mark">H</span>
        <span>HooligansBot</span>
      </Link>
      <p>Independent third-party software. Use responsibly and at your own risk.</p>
      <nav className="footer-links" aria-label="Legal and help">
        <Link to="/terms">Terms &amp; Conditions</Link>
        <Link to="/privacy">Privacy Policy</Link>
        <Link to="/refund-policy">Refund Policy</Link>
        <Link to="/faq">FAQ</Link>
        <a href="mailto:hooligansgamebot@gmail.com">hooligansgamebot@gmail.com</a>
      </nav>
    </footer>
  );
}

function ProductNotice() {
  return (
    <aside className="notice" role="note">
      <span className="notice-icon" aria-hidden="true">!</span>
      <p>
        <strong>Important:</strong> HooligansBot is third-party automation software.
        Use it at your own risk and check the target game&apos;s rules before use.
        It is not affiliated with or endorsed by the game&apos;s developer.
      </p>
    </aside>
  );
}

function InstallerSafetyNote() {
  return (
    <aside className="installer-safety-note" aria-label="Windows SmartScreen and browser download note">
      <h3>Windows SmartScreen / Browser Note</h3>
      <p>Because HooligansBot is an independent Unity mod, your browser or Windows Defender may show an &quot;Unrecognized app&quot; prompt.</p>
      <ol>
        <li>If downloading the ZIP, extract <code>HooligansBot-Setup.exe</code> and open it. If downloading the EXE directly, click <strong>Keep</strong>, then <strong>Keep anyway</strong> in your browser.</li>
        <li>When Windows SmartScreen appears, click <strong>More info</strong>, then <strong>Run anyway</strong> to launch setup.</li>
      </ol>
    </aside>
  );
}

function LandingPage() {
  const navigate = useNavigate();
  const [paymentConfig, setPaymentConfig] = useState(null);
  const [pricePreviews, setPricePreviews] = useState({});
  const [configError, setConfigError] = useState('');
  const [pricePreviewError, setPricePreviewError] = useState('');
  const [checkoutError, setCheckoutError] = useState('');
  const [busyTier, setBusyTier] = useState('');
  const [checkoutMessage, setCheckoutMessage] = useState('');
  const checkoutListenerRef = useRef(null);

  useEffect(() => {
    let active = true;
    api('/api/payment-config')
      .then((config) => { if (active) setPaymentConfig(config); })
      .catch((error) => { if (active) setConfigError(error.message); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!paymentConfig) return undefined;
    if (!paymentConfig.paddleEnabled) {
      setPricePreviews(Object.fromEntries(plans.map((plan) => [plan.id, plan.price])));
      return undefined;
    }
    let active = true;
    setPricePreviews({});
    setPricePreviewError('');
    getPaddlePricePreviews(normalizePaddlePaymentConfig(paymentConfig))
      .then((previews) => { if (active) setPricePreviews(previews); })
      .catch((error) => { if (active) setPricePreviewError(error.message); });
    return () => { active = false; };
  }, [paymentConfig]);

  useEffect(() => () => checkoutListenerRef.current?.(), []);

  async function buyPlan(tier) {
    if (!paymentConfig?.paddleEnabled) {
      if (paymentConfig?.paypalEnabled) {
        navigate(`/checkout?tier=${tier}`);
      } else {
        setCheckoutError('Checkout is not available right now. Please check back soon.');
      }
      return;
    }
    setBusyTier(tier);
    setCheckoutMessage('');
    setCheckoutError('');
    try {
      const checkout = await api('/api/checkout/paddle', {
        method: 'POST',
        body: JSON.stringify({ tier })
      });
      checkoutListenerRef.current = await openPaddleCheckout(
        {
          token: paymentConfig.paddleClientToken,
          environment: paymentConfig.paddleEnvironment
        },
        checkout,
        (event) => {
        if (event.name === 'checkout.completed') {
          const transactionId = event.data?.transaction_id
            || event.data?.transactionId;
          finishPaddleCheckout(transactionId, navigate);
          } else if (event.name === 'checkout.closed') {
            setCheckoutMessage('Checkout closed. No payment was made.');
          } else if (
            event.name === 'checkout.error' ||
            event.name === 'checkout.payment.error' ||
            event.name === 'checkout.payment.failed'
          ) {
            console.error('Paddle checkout error:', event.name, event.code);
            setCheckoutError('Paddle checkout encountered an error. Please try again.');
          } else if (event.type === 'checkout.warning') {
            console.warn('Paddle checkout warning:', event.detail);
          }
        }
      );
    } catch (checkoutError) {
      setCheckoutError(checkoutError.message);
    } finally {
      setBusyTier('');
    }
  }

  return (
    <>
      <main className="pricing-page">
        <section className="pricing-intro" id="passes">
          <h1>One key unlocks the full bundle.</h1>
          <p>Get HooligansBot and SkinPreview together, plus a one-click Windows installer. Pick the one-time pass that fits how long you&apos;re playing.</p>
        </section>

        <section className="plan-grid" aria-label="License plans">
          {plans.map((plan, index) => {
            const highlighted = plan.id === '12m';
            return (
              <article className={`plan-card ${highlighted ? 'plan-featured' : ''}`} key={plan.id}>
                {highlighted && <span className="plan-ribbon">BEST VALUE</span>}
                <h2>{plan.days}</h2>
                <p className="plan-description">{plan.detail}</p>
                <div className="plan-price" aria-live="polite">
                  {pricePreviews[plan.id]
                    || (paymentConfig?.paddleEnabled
                      ? (pricePreviewError ? 'Price unavailable' : 'Loading price…')
                      : plan.price)}
                  {!paymentConfig?.paddleEnabled && <span> one-time</span>}
                  {paymentConfig?.paddleEnabled && pricePreviews[plan.id] && <span> one-time</span>}
                </div>
                <button
                  className={highlighted ? 'button button-primary button-full' : 'button button-outline button-full'}
                  onClick={() => buyPlan(plan.id)}
                  disabled={!paymentConfig || (!paymentConfig.paddleEnabled && !paymentConfig.paypalEnabled) || Boolean(busyTier)}
                >
                  {busyTier === plan.id ? 'Opening checkout…' : 'Get started'}
                </button>
                <Link className="text-link plan-alternate-checkout" to={`/checkout?tier=${plan.id}`}>
                  Other payment options
                </Link>
                <div className="plan-divider" />
                <h3 className="included-heading">What&apos;s included</h3>
                <ul className="plan-features">
                  {bundleFeatures.map((feature) => (
                    <li key={feature}><FeatureCheck />{feature}</li>
                  ))}
                  <li><FeatureCheck />One license key unlocks both products</li>
                </ul>
              </article>
            );
          })}
        </section>
        {checkoutMessage && <p className="form-hint" role="status">{checkoutMessage}</p>}
        {configError
          ? <p className="price-note" role="alert">Payment options could not be loaded: {configError}</p>
          : pricePreviewError
            ? <p className="price-note" role="alert">Localized prices could not be loaded: {pricePreviewError}</p>
            : <p className="price-note">One-time payment. Paddle displays the total in your local currency.</p>}
        {checkoutError && <p className="form-error" role="alert">{checkoutError}</p>}
        <p className="payment-note">One license key unlocks HooligansBot and SkinPreview. Keys appear on screen after payment confirmation and are also emailed.</p>
        <ProductNotice />
      </main>

      <section className="section how-section" id="how-it-works">
        <div className="page-wrap">
          <div className="section-heading">
            <div><div className="eyebrow">UP AND RUNNING</div><h2>Three steps. Then go.</h2></div>
            <p>Pay securely using Paddle or, when configured, PayPal. Payment details stay with your chosen provider.</p>
          </div>
          <div className="steps-grid">
            <article><span>01</span><h3>Choose a bundle pass</h3><p>One key covers HooligansBot focus modes (F2–F5), smart bus recovery, curb climbing, the global anti-stuck watchdog, and SkinPreview (F6).</p></article>
            <article><span>02</span><h3>Download the installer</h3><p>HooligansBot-Setup.exe installs BepInEx, both plugins, and the standalone License Activator tool on Windows.</p></article>
            <article><span>03</span><h3>Activate and play</h3><p>Use the emailed or on-screen key in License Activator. Manage your license and reset its HWID from your account once every 24 hours.</p></article>
          </div>
          <div className="preinstall-download">
            <p>Already have a key or want to pre-install? Download HooligansBot-Setup.exe here (requires an active license key to activate in-game).</p>
            <div className="download-options">
              <a className="button button-primary" href="/download/HooligansBot-Setup.zip">Download ZIP (Recommended - No Browser Block)</a>
              <a className="button button-outline" href="/download/HooligansBot-Setup.exe">Download EXE directly</a>
            </div>
          </div>
          <InstallerSafetyNote />
        </div>
      </section>
      <section className="closing-cta page-wrap">
        <div><div className="eyebrow">YOUR ACCOUNT, YOUR KEYS</div><h2>Need a hand with a device move?</h2><p>Sign in to view your license status, expiry, and PC move options.</p></div>
        <Link className="button button-primary" to="/account">Manage my account <span>↗</span></Link>
      </section>
    </>
  );
}

function FeatureCheck() {
  return (
    <svg className="feature-check" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 8.5L6.5 12L13 4.5" />
    </svg>
  );
}

function CheckoutPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [paymentConfig, setPaymentConfig] = useState(null);
  const [provider, setProvider] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const paypalButtonsRef = useRef(null);
  const paddleListenerRef = useRef(null);
  const tier = searchParams.get('tier') || '1m';
  const licenseRef = searchParams.get('license');
  const selected = plans.find((plan) => plan.id === tier);

  useEffect(() => () => paddleListenerRef.current?.(), []);

  useEffect(() => {
    let active = true;
    api('/api/payment-config')
      .then((config) => { if (active) setPaymentConfig(config); })
      .catch((configError) => { if (active) setError(configError.message); });
    return () => { active = false; };
  }, []);

  async function beginPaddleCheckout() {
    setProvider('paddle');
    setBusy(true);
    setError('');
    try {
      const checkout = await api('/api/checkout/paddle', {
        method: 'POST',
        body: JSON.stringify({ tier, ...(licenseRef ? { licenseRef } : {}) })
      });
      paddleListenerRef.current = await openPaddleCheckout(
        {
          token: paymentConfig.paddleClientToken,
          environment: paymentConfig.paddleEnvironment
        },
        checkout,
        (event) => {
          if (event.name === 'checkout.completed') {
            const transactionId = event.data?.transaction_id
              || event.data?.transactionId;
            finishPaddleCheckout(transactionId, navigate);
          } else if (event.name === 'checkout.closed') {
            setError('Checkout was closed. No payment was made.');
            setBusy(false);
          } else if (
            event.name === 'checkout.error' ||
            event.name === 'checkout.payment.error' ||
            event.name === 'checkout.payment.failed'
          ) {
            console.error('Paddle checkout error:', event.name, event.code);
            setError(paymentConfig.paypalEnabled
              ? 'Paddle checkout encountered an error. Please try again or choose PayPal.'
              : 'Paddle checkout encountered an error. Please try again.');
            setBusy(false);
          } else if (event.type === 'checkout.warning') {
            console.warn('Paddle checkout warning:', event.detail);
          }
        }
      );
      setBusy(false);
    } catch (checkoutError) {
      if (checkoutError.message.includes('sign in')) {
        navigate('/account');
        return;
      }
      setError(checkoutError.message);
      setBusy(false);
    }
  }

  useEffect(() => {
    if (provider !== 'paypal' || !paymentConfig?.paypalEnabled || !paypalButtonsRef.current) {
      return undefined;
    }

    let active = true;
    let buttons;
    const sdkUrl = new URL('https://www.paypal.com/sdk/js');
    sdkUrl.searchParams.set('client-id', paymentConfig.paypalClientId);
    sdkUrl.searchParams.set('currency', paymentConfig.paypalCurrency);
    sdkUrl.searchParams.set('intent', 'capture');
    sdkUrl.searchParams.set('components', 'buttons');

    loadSdk(sdkUrl.toString(), 'paypal')
      .then((paypal) => {
        if (!active) return;
        buttons = paypal.Buttons({
          createOrder: async () => {
            const order = await api('/api/paypal/create-order', {
              method: 'POST',
              body: JSON.stringify({ tier, ...(licenseRef ? { licenseRef } : {}) })
            });
            return order.orderId;
          },
          onApprove: async (data) => {
            setBusy(true);
            setError('');
            try {
              await api('/api/paypal/capture-order', {
                method: 'POST',
                body: JSON.stringify({ orderId: data.orderID })
              });
              navigate(`/success?provider=paypal&transactionId=${encodeURIComponent(data.orderID)}`);
            } catch (captureError) {
              setError(captureError.message);
              setBusy(false);
            }
          },
          onError: (paypalError) => {
            setError(paypalError?.message || 'PayPal checkout could not be completed.');
            setBusy(false);
          }
        });
        return buttons.render(paypalButtonsRef.current);
      })
      .catch((sdkError) => {
        if (active) setError(sdkError.message);
      });

    return () => {
      active = false;
      if (buttons) {
        buttons.close().catch((closeError) => {
          console.error('Could not close PayPal checkout buttons:', closeError);
        });
      }
    };
  }, [provider, paymentConfig, tier, licenseRef, navigate]);

  const price = paymentConfig?.paypalPrices?.[tier];
  const displayPrice = formatPrice(price) || selected?.price || '$__.__';

  return (
    <main className="narrow-page">
      <Link className="back-link" to={licenseRef ? '/account' : '/'}>← Back</Link>
      <div className="eyebrow">SECURE CHECKOUT</div>
      <h1>One last step.</h1>
      <p className="muted">{paymentConfig?.paypalEnabled
        ? 'Choose a provider below. Paddle opens its secure card checkout; PayPal uses its official payment buttons.'
        : 'Paddle opens its secure card checkout.'}</p>
      <div className="checkout-card">
        <div><span className="eyebrow">{licenseRef ? 'RENEWAL PASS' : 'YOUR PASS'}</span><h2>{selected?.days || '30 days'}</h2></div>
        <span className="checkout-placeholder">{displayPrice}</span>
        <p>{licenseRef ? 'The time will be added to your existing license after payment.' : 'Your new license key will be emailed after payment.'}</p>
        <div className="checkout-options">
          {paymentConfig?.paddleEnabled && (
            <button className="button button-primary button-full" onClick={beginPaddleCheckout} disabled={busy}>
              {busy && provider === 'paddle' ? 'Opening Paddle…' : 'Pay with card (Paddle)'} <span>↗</span>
            </button>
          )}
          {paymentConfig?.paypalEnabled && (
            <button className="button button-outline button-full" onClick={() => { setProvider('paypal'); setError(''); }} disabled={busy}>
              Pay with PayPal <span>↗</span>
            </button>
          )}
        </div>
        {provider === 'paypal' && <div className="paypal-buttons" ref={paypalButtonsRef} aria-label="PayPal checkout buttons" />}
        {!paymentConfig && !error && <p className="form-hint">Loading payment options…</p>}
        {paymentConfig && !paymentConfig.paddleEnabled && !paymentConfig.paypalEnabled && (
          <p className="form-hint" role="status">Payment options are being configured. Please check back soon.</p>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        {searchParams.has('cancelled') && <p className="form-hint">Checkout was cancelled; no payment was made.</p>}
      </div>
    </main>
  );
}

function SuccessPage() {
  const [searchParams] = useSearchParams();
  const [checkout, setCheckout] = useState(null);
  const [error, setError] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const [pollingStopped, setPollingStopped] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [refreshCooldownSeconds, setRefreshCooldownSeconds] = useState(0);
  const transactionId = searchParams.get('transactionId')
    || searchParams.get('transaction_id')
    || searchParams.get('token');
  const validTransactionId = transactionId && /^[A-Za-z0-9_-]{1,128}$/.test(transactionId)
    ? transactionId
    : null;
  const provider = searchParams.get('provider') === 'paypal' ? 'paypal' : 'paddle';
  const providerTransactionIdValid = provider === 'paddle'
    ? Boolean(validTransactionId && /^txn_[a-z0-9]{20,35}$/i.test(validTransactionId))
    : Boolean(validTransactionId && /^[A-Za-z0-9-]{5,64}$/.test(validTransactionId));

  useEffect(() => {
    if (!providerTransactionIdValid) return undefined;
    let active = true;
    let timeout;
    const startedAt = Date.now();
    const maximumDurationMs = 2 * 60 * 1000;
    setPollingStopped(false);

    async function checkStatus() {
      const elapsedMs = Date.now() - startedAt;
      if (elapsedMs >= maximumDurationMs) {
        setPollingStopped(true);
        return;
      }

      let nextDelayMs = elapsedMs < 15_000 ? 3_000 : 5_000;
      try {
        const result = await api(
          `/api/checkout-status?provider=${provider}&transactionId=${encodeURIComponent(validTransactionId)}`
        );
        if (!active) return;
        setError('');
        if (result.status === 'completed') {
          setCheckout(result);
          return;
        }
      } catch (statusError) {
        if (!active) return;
        if (statusError.status === 429) {
          nextDelayMs = Math.max(10_000, statusError.retryAfterSeconds * 1000);
          setError(`Status checks are temporarily limited. We'll retry in ${Math.ceil(nextDelayMs / 1000)} seconds.`);
        } else {
          setError(statusError.message);
        }
      }

      if (active) {
        const remainingMs = maximumDurationMs - (Date.now() - startedAt);
        if (remainingMs <= 0) {
          setPollingStopped(true);
          return;
        }
        timeout = window.setTimeout(
          checkStatus,
          Math.min(nextDelayMs, remainingMs)
        );
      }
    }

    checkStatus();
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [providerTransactionIdValid, provider, validTransactionId]);

  useEffect(() => {
    if (refreshCooldownSeconds <= 0) return undefined;
    const timeout = window.setTimeout(
      () => setRefreshCooldownSeconds((remaining) => Math.max(0, remaining - 1)),
      1000
    );
    return () => window.clearTimeout(timeout);
  }, [refreshCooldownSeconds]);

  async function refreshStatus() {
    if (!providerTransactionIdValid || manualRefreshing || refreshCooldownSeconds > 0) return;
    setManualRefreshing(true);
    try {
      const result = await api(
        `/api/checkout-status?provider=${provider}&transactionId=${encodeURIComponent(validTransactionId)}`
      );
      if (result.status === 'completed') {
        setCheckout(result);
        setError('');
      } else {
        setError('Payment is still being confirmed. Please refresh again in a few seconds.');
        setRefreshCooldownSeconds(3);
      }
    } catch (refreshError) {
      setError(refreshError.message);
      setRefreshCooldownSeconds(refreshError.status === 429
        ? Math.max(10, refreshError.retryAfterSeconds)
        : 3);
    } finally {
      setManualRefreshing(false);
    }
  }

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(checkout.licenseKey);
      setCopyMessage('Key copied to clipboard.');
    } catch (copyError) {
      console.error('Could not copy the license key:', copyError);
      setCopyMessage('Copy failed. Select the key above and copy it manually.');
    }
  }

  async function downloadInstaller() {
    try {
      await navigator.clipboard.writeText(checkout.licenseKey);
      setCopyMessage('License key auto-copied to clipboard for setup!');
    } catch (copyError) {
      console.error('Could not auto-copy the license key for setup:', copyError);
      setCopyMessage('Key could not be copied automatically. Copy it above before setup.');
    }
  }

  return (
    <main className="narrow-page success-page">
      <span className="success-mark" aria-hidden="true">✓</span>
      <div className="eyebrow">PAYMENT COMPLETE</div>
      <h1>{checkout ? 'Your license is ready.' : 'Confirming your payment…'}</h1>
      <p className="muted">
        {checkout
          ? `License details for ${checkout.emailMasked}.`
          : 'We are waiting for the payment provider to confirm your purchase. This page checks automatically.'}
      </p>
      {checkout && (
        <section className="success-onboarding" aria-label="Installation steps">
          <ol>
            <li>
              <span className="onboarding-number">01</span>
              <div className="onboarding-content">
                <h2>Copy your activation key</h2>
                <code id="license-key">{checkout.licenseKey}</code>
                <button className="button button-outline" onClick={copyKey}>Copy Key</button>
                {copyMessage && <p className="onboarding-message" role="status">{copyMessage}</p>}
                <p className="form-hint">
                  Expires {formatDate(checkout.expiresAt)}. {checkout.emailSent
                    ? 'A copy was also sent to your checkout email.'
                    : 'Email delivery is pending or unavailable; your key is safely stored in your account.'}
                </p>
              </div>
            </li>
            <li>
              <span className="onboarding-number">02</span>
              <div className="onboarding-content">
                <h2>Download the installer</h2>
                <div className="download-options">
                  <a
                    className="button button-primary"
                    href="/download/HooligansBot-Setup.zip"
                    onClick={downloadInstaller}
                  >
                    Download ZIP (Recommended - No Browser Block)
                  </a>
                  <a
                    className="button button-outline"
                    href="/download/HooligansBot-Setup.exe"
                    onClick={downloadInstaller}
                  >
                    Download EXE directly
                  </a>
                </div>
                <InstallerSafetyNote />
              </div>
            </li>
            <li>
              <span className="onboarding-number">03</span>
              <div className="onboarding-content">
                <h2>Run the installer and launch Hooligans</h2>
                <p>Paste your key with Ctrl+V when prompted, then launch Hooligans.</p>
              </div>
            </li>
          </ol>
        </section>
      )}
      {!checkout && !providerTransactionIdValid && (
        <p className="form-hint" role="status">
          Payment completed. We&apos;re finalizing your license. If the key does not appear shortly, check your email or sign in to your account.
        </p>
      )}
      {error && <p className={error.includes('temporarily limited') ? 'form-hint' : 'form-error'} role={error.includes('temporarily limited') ? 'status' : 'alert'}>{error}</p>}
      {pollingStopped && !checkout && providerTransactionIdValid && (
        <div className="status-refresh">
          <p className="form-hint">We couldn&apos;t confirm the license automatically. You can check again manually.</p>
          <button
            className="button button-outline"
            onClick={refreshStatus}
            disabled={manualRefreshing || refreshCooldownSeconds > 0}
          >
            {manualRefreshing
              ? 'Refreshing…'
              : refreshCooldownSeconds > 0
                ? `Refresh in ${refreshCooldownSeconds}s`
                : 'Refresh Status'}
          </button>
        </div>
      )}
      <div className="success-actions">
        <Link className="button button-outline" to="/account">Go to my account <span>↗</span></Link>
      </div>
    </main>
  );
}

function AdminTestPage() {
  const [secret, setSecret] = useState('');
  const [days, setDays] = useState('1');
  const [note, setNote] = useState('1-day-test');
  const [license, setLicense] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function generateKey(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    setLicense(null);
    try {
      const result = await api('/api/admin/create-test-key', {
        method: 'POST',
        headers: { 'x-admin-secret': secret },
        body: JSON.stringify({ days: Number(days), note })
      });
      setLicense(result);
      setSecret('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(license.licenseKey);
      setMessage('Key copied to clipboard.');
    } catch (copyError) {
      console.error('Could not copy the test license key:', copyError);
      setMessage('Copy failed. Select the key above and copy it manually.');
    }
  }

  return (
    <main className="narrow-page admin-test-page">
      <div className="eyebrow">PRIVATE ADMIN TOOL</div>
      <h1>Generate a test key</h1>
      <p className="muted">Creates an active test license in the shared license database.</p>
      <form className="admin-test-card" onSubmit={generateKey}>
        <label htmlFor="admin-secret">Admin Secret</label>
        <input
          id="admin-secret"
          type="password"
          autoComplete="current-password"
          required
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
        />
        <label htmlFor="test-key-days">Duration</label>
        <select id="test-key-days" value={days} onChange={(event) => setDays(event.target.value)}>
          <option value="1">1 Day (Test)</option>
          <option value="7">7 Days</option>
          <option value="30">30 Days</option>
          <option value="90">90 Days</option>
          <option value="365">365 Days</option>
        </select>
        <label htmlFor="test-key-note">Note <span>(optional)</span></label>
        <input
          id="test-key-note"
          type="text"
          maxLength="120"
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <button className="button button-primary button-full" disabled={busy}>
          {busy ? 'Generating…' : 'Generate 1-Day Test Key'}
        </button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {license && (
        <section className="admin-test-result" aria-label="Generated test license key">
          <div className="eyebrow">TEST KEY CREATED</div>
          <code>{license.licenseKey}</code>
          <p>Expires <time dateTime={license.expiresAt}>{new Date(license.expiresAt).toLocaleString()}</time></p>
          <p>{license.days} day{license.days === 1 ? '' : 's'} · {license.note || 'No note'}</p>
          <button className="button button-outline" onClick={copyKey}>Copy Key</button>
          {message && <p className="form-hint" role="status">{message}</p>}
        </section>
      )}
    </main>
  );
}

function AdminPage() {
  const navigate = useNavigate();
  const [secret, setSecret] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [days, setDays] = useState('30');
  const [customDays, setCustomDays] = useState('30');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [license, setLicense] = useState(null);
  const [licenses, setLicenses] = useState([]);
  const [paymentConfig, setPaymentConfig] = useState(null);
  const [testEmail, setTestEmail] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function adminApi(path, options = {}) {
    return api(path, {
      ...options,
      headers: {
        ...options.headers,
        'x-admin-secret': secret
      }
    });
  }

  async function loadDashboard() {
    const [licenseResult, config] = await Promise.all([
      adminApi('/api/admin/licenses'),
      api('/api/payment-config')
    ]);
    setLicenses(licenseResult.licenses);
    setPaymentConfig(config);
  }

  async function login(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/admin/session', {
        method: 'POST',
        body: JSON.stringify({ secret })
      });
      setAuthenticated(true);
      const [licenseResult, config] = await Promise.all([
        api('/api/admin/licenses', { headers: { 'x-admin-secret': secret } }),
        api('/api/payment-config')
      ]);
      setLicenses(licenseResult.licenses);
      setPaymentConfig(config);
    } catch (requestError) {
      setAuthenticated(false);
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function generateLicense(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    setLicense(null);
    try {
      const result = await adminApi('/api/admin/licenses', {
        method: 'POST',
        body: JSON.stringify({
          days: Number(days === 'custom' ? customDays : days),
          email,
          note
        })
      });
      setLicense(result);
      setMessage('License key created.');
      await loadDashboard();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function resetHwid(key) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await adminApi(`/api/admin/licenses/${encodeURIComponent(key)}/reset-hwid`, {
        method: 'POST'
      });
      setMessage(`Hardware binding reset for ${key}.`);
      await loadDashboard();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function startTestPayment(event) {
    event.preventDefault();
    if (!window.confirm(
      'Paddle will charge €1.00 if this site is configured for production. Continue?'
    )) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await adminApi('/api/admin/test-checkout', {
        method: 'POST',
        body: JSON.stringify({ email: testEmail })
      });
      const eventHandler = (eventData) => {
        if (eventData.name === 'checkout.completed') {
          const transactionId = eventData.data?.transaction_id
            || eventData.data?.transactionId
            || result.transactionId;
          finishPaddleCheckout(transactionId, navigate);
        }
      };
      const config = normalizePaddlePaymentConfig(paymentConfig);
      if (result.priceId) {
        await openPaddleCheckout(config, {
          priceId: result.priceId,
          customerEmail: result.checkoutEmail,
          customData: result.customData
        }, eventHandler);
      } else {
        await openPaddleTransaction(config, {
          transactionId: result.transactionId,
          customerEmail: result.checkoutEmail
        }, eventHandler);
      }
      setMessage(`Checkout opened in ${result.environment} mode.`);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function copyLicenseKey(key) {
    try {
      await navigator.clipboard.writeText(key);
      setMessage('Key copied to clipboard.');
    } catch (copyError) {
      console.error('Could not copy the license key:', copyError);
      setMessage('Copy failed. Select the key above and copy it manually.');
    }
  }

  if (!authenticated) {
    return (
      <main className="narrow-page admin-test-page">
        <div className="eyebrow">PRIVATE ADMIN</div>
        <h1>Admin Login</h1>
        <p className="muted">Sign in with the configured ADMIN_SECRET token.</p>
        <form className="admin-test-card" onSubmit={login}>
          <label htmlFor="admin-login-secret">Admin secret / token</label>
          <input
            id="admin-login-secret"
            type="password"
            autoComplete="current-password"
            required
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
          />
          <button className="button button-primary button-full" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        {error && <p className="form-error" role="alert">{error}</p>}
      </main>
    );
  }

  return (
    <main className="narrow-page admin-test-page">
      <div className="eyebrow">PRIVATE ADMIN DASHBOARD</div>
      <h1>Admin Panel</h1>
      <button className="text-link" onClick={() => {
        setAuthenticated(false);
        setSecret('');
      }}>Sign out</button>
      <form className="admin-test-card" onSubmit={generateLicense}>
        <h2>Create License Key</h2>
        <label htmlFor="admin-license-duration">Duration</label>
        <select id="admin-license-duration" value={days} onChange={(event) => setDays(event.target.value)}>
          <option value="30">1 Month</option>
          <option value="180">6 Months</option>
          <option value="270">9 Months</option>
          <option value="365">1 Year</option>
          <option value="custom">Custom days</option>
        </select>
        {days === 'custom' && (
          <>
            <label htmlFor="admin-custom-days">Custom duration (1–3650 days)</label>
            <input id="admin-custom-days" type="number" min="1" max="3650" required value={customDays} onChange={(event) => setCustomDays(event.target.value)} />
          </>
        )}
        <label htmlFor="admin-license-email">Email <span>(optional)</span></label>
        <input id="admin-license-email" type="email" maxLength="254" value={email} onChange={(event) => setEmail(event.target.value)} />
        <label htmlFor="admin-license-note">Note <span>(optional)</span></label>
        <input id="admin-license-note" type="text" maxLength="120" value={note} onChange={(event) => setNote(event.target.value)} />
        <button className="button button-primary button-full" disabled={busy}>
          {busy ? 'Working…' : 'Generate Key'}
        </button>
      </form>
      {license && (
        <section className="admin-test-result" aria-label="Generated license key">
          <div className="eyebrow">LICENSE KEY CREATED</div>
          <code>{license.licenseKey}</code>
          <p>Expires <time dateTime={license.expiresAt}>{new Date(license.expiresAt).toLocaleString()}</time></p>
          <button className="button button-outline" onClick={() => copyLicenseKey(license.licenseKey)}>Copy Key</button>
        </section>
      )}
      <form className="admin-test-card" onSubmit={startTestPayment}>
        <h2>Test €1.00 Payment (Paddle Checkout)</h2>
        <p className="form-hint">
          Mode: {paymentConfig?.paddleEnvironment || 'Paddle unavailable'}.
          A completed checkout creates a one-day test key and sends the normal license email.
        </p>
        <label htmlFor="admin-payment-email">Checkout email</label>
        <input id="admin-payment-email" type="email" maxLength="254" required value={testEmail} onChange={(event) => setTestEmail(event.target.value)} />
        <button className="button button-primary button-full" disabled={busy || !paymentConfig?.paddleEnabled}>
          {busy ? 'Opening checkout…' : 'Test €1.00 Live Payment'}
        </button>
      </form>
      <section className="admin-test-card admin-license-list" aria-label="Existing licenses">
        <h2>Existing Keys / Reset HWID</h2>
        {licenses.length === 0 && <p className="form-hint">No licenses found.</p>}
        {licenses.map((row) => (
          <article className="admin-license-row" key={row.key}>
            <code>{row.key}</code>
            <p>{row.email || 'No email'} · {row.status} · expires {new Date(row.expires_at).toLocaleDateString()}</p>
            <p>PC: {row.hwid || 'Not activated'} · {row.activation_count} activations · {row.note || 'No note'}</p>
            <div className="admin-license-actions">
              <button className="button button-outline" onClick={() => copyLicenseKey(row.key)}>Copy Key</button>
              <button className="button button-outline" disabled={busy || !row.hwid} onClick={() => resetHwid(row.key)}>Reset HWID</button>
            </div>
          </article>
        ))}
      </section>
      {message && <p className="form-hint" role="status">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </main>
  );
}

function AccountPage() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [accountEmail, setAccountEmail] = useState('');
  const [licenses, setLicenses] = useState([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState('');
  const navigate = useNavigate();

  async function loadAccount() {
    try {
      const result = await api('/api/account/licenses');
      setLicenses(result.licenses);
      setAccountEmail(email);
      setError('');
    } catch (loadError) {
      if (loadError.message.includes('sign in') || loadError.message.includes('session')) {
        setAccountEmail('');
        return;
      }
      setError(loadError.message);
    }
  }

  useEffect(() => { loadAccount(); }, []);

  async function requestCode(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await api('/api/account/request-login', {
        method: 'POST',
        body: JSON.stringify({ email })
      });
      setCodeSent(true);
      setMessage(result.message);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function signIn(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/account/login', {
        method: 'POST',
        body: JSON.stringify({ email, code })
      });
      setAccountEmail(email);
      await loadAccount();
    } catch (loginError) {
      setError(loginError.message);
    } finally {
      setBusy(false);
    }
  }

  async function resetHardware(licenseRef) {
    setResetting(licenseRef);
    setError('');
    setMessage('');
    try {
      const result = await api('/api/account/reset-hwid', {
        method: 'POST',
        body: JSON.stringify({ licenseRef })
      });
      setMessage(result.message);
    } catch (resetError) {
      setError(resetError.message);
    } finally {
      setResetting('');
    }
  }

  async function signOut() {
    await api('/api/account/logout', { method: 'POST' });
    setAccountEmail('');
    setLicenses([]);
    setCode('');
    setCodeSent(false);
  }

  return (
    <main className="account-page page-wrap">
      <div className="eyebrow">CUSTOMER ACCOUNT</div>
      <h1>Your passes,<br /><span>all in one place.</span></h1>
      <section className="account-download">
        <p>Already have a key or want to pre-install? Download HooligansBot-Setup.exe here (requires an active license key to activate in-game).</p>
        <a className="button button-outline" href="/download/HooligansBot-Setup.exe">Download HooligansBot-Setup.exe</a>
      </section>
      {!accountEmail ? (
        <section className="account-panel">
          <h2>{codeSent ? 'Enter your sign-in code' : 'Sign in with email'}</h2>
          <p className="muted">No password needed. We&apos;ll email a one-time code that expires in 10 minutes.</p>
          <form onSubmit={codeSent ? signIn : requestCode} className="account-form">
            <label htmlFor="account-email">Email address</label>
            <input id="account-email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
            {codeSent && <>
              <label htmlFor="account-code">Six-digit code</label>
              <input id="account-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength="6" required value={code} onChange={(event) => setCode(event.target.value)} />
            </>}
            <button className="button button-primary button-full" disabled={busy}>{busy ? 'Please wait…' : codeSent ? 'Sign in' : 'Email me a sign-in code'}</button>
          </form>
          {codeSent && <button className="subtle-button" onClick={() => { setCodeSent(false); setCode(''); }}>Use a different email</button>}
        </section>
      ) : (
        <section className="licenses-section">
          <div className="account-toolbar"><p>Signed in as <strong>{accountEmail}</strong></p><button className="subtle-button" onClick={signOut}>Sign out</button></div>
          {licenses.length === 0 ? <p className="muted">No license keys are associated with this email yet.</p> : (
            <div className="license-list">
              {licenses.map((license) => (
                <article className="license-card" key={license.licenseRef}>
                  <div className="license-top"><span className={`status-pill ${license.status === 'active' ? 'is-active' : ''}`}>{license.status}</span><span className="license-created">Added {formatDate(license.createdAt)}</span></div>
                  <code>{license.maskedKey}</code>
                  <dl>
                    <div><dt>Expires</dt><dd>{formatDate(license.expiresAt)}</dd></div>
                    <div><dt>Activations</dt><dd>{license.activationCount ?? 0}</dd></div>
                  </dl>
                  <div className="license-actions">
                    <button className="button button-outline" onClick={() => resetHardware(license.licenseRef)} disabled={resetting === license.licenseRef}>
                      {resetting === license.licenseRef ? 'Moving…' : 'Move to a new PC'}
                    </button>
                    <button className="text-link" onClick={() => navigate(`/checkout?tier=1m&license=${license.licenseRef}`)}>Renew ↗</button>
                  </div>
                </article>
              ))}
            </div>
          )}
          <p className="form-hint">A PC move clears the current device binding. Each license can be moved once every 24 hours.</p>
        </section>
      )}
      {message && <p className="form-success" role="status">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </main>
  );
}

function formatDate(value) {
  if (!value) return 'Not yet activated';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unavailable';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

const faqs = [
  {
    question: 'What does one license key unlock?',
    answer: 'One key unlocks HooligansBot and SkinPreview. HooligansBot includes F2–F5 focus modes, smart bus recovery, curb climbing, and the global anti-stuck watchdog. SkinPreview adds an in-game skin and class preview UI on F6.'
  },
  {
    question: 'How do I install the bundle?',
    answer: 'Download HooligansBot-Setup.exe on Windows. The one-click installer installs BepInEx, both plugins, and the standalone License Activator tool. Use your purchase key in License Activator to activate.'
  },
  {
    question: 'What happens if I reinstall or change PCs?',
    answer: 'Reinstalling on the same PC does not require a license reset. If you move to another PC, sign in to your account and use “Move to a new PC” to clear the current hardware binding. This self-service reset is limited to once every 24 hours per license.'
  },
  {
    question: 'What happens when my pass expires?',
    answer: 'The license expires at the date shown in your account and will no longer be accepted for activation or checks after that time. Passes do not renew automatically. You can buy another pass from your account.'
  },
  {
    question: 'What is the refund policy?',
    answer: 'Consumers may exercise their right to cancel within 14 days of purchase, subject to applicable law. Where the law allows an exception for digital content supplied during that period, it applies only after the required prior express consent and acknowledgement. Paddle is the Merchant of Record for Paddle transactions and handles payment refunds under its terms. Contact us with your purchase email and receipt for help.'
  },
  {
    question: 'Where is my license key?',
    answer: 'We send the key to the email address entered during Paddle or PayPal checkout. Check your spam or promotions folder. You can also sign in to this website using that email to see your masked key, status, and expiry.'
  },
  {
    question: 'How do I contact support?',
    answer: 'Email us for purchase, activation, or account help. Include your purchase email and transaction reference, but never send payment card details.'
  },
  {
    question: 'Is HooligansBot endorsed by the game developer?',
    answer: 'No. HooligansBot is independent third-party automation software and is not affiliated with or endorsed by the target game’s developer. You are responsible for reviewing and following that game’s rules.'
  }
];

function FaqPage() {
  return (
    <main className="faq-page page-wrap">
      <div className="eyebrow">GOOD TO KNOW</div>
      <h1>Questions?<br /><span>We have answers.</span></h1>
      <div className="faq-list">
        {faqs.map((item) => (
          <details key={item.question}>
            <summary>{item.question}<span aria-hidden="true">+</span></summary>
            <p>
              {item.answer}
              {item.question === 'How do I contact support?' && (
                <> <a href="mailto:hooligansgamebot@gmail.com">hooligansgamebot@gmail.com</a>.</>
              )}
            </p>
          </details>
        ))}
      </div>
      <p className="policy-note">This website sells third-party software licenses. Always review the target game&apos;s terms and use the software at your own risk.</p>
    </main>
  );
}

const legalPolicies = {
  '/terms': {
    eyebrow: 'LEGAL',
    title: 'Terms of Service',
    sections: [
      ['The service', 'A purchase provides a time-limited license to use HooligansBot and SkinPreview, independent Unity plugin utility software. The selected duration is a one-time purchase and does not renew automatically. One license is intended for one PC; an account holder can clear its hardware binding once every 24 hours.'],
      ['Delivery and activation', 'After the payment provider confirms a purchase, a license key is stored with the account and displayed on the checkout confirmation page when available. A copy is also sent to the email address used at checkout. The Windows installer is provided as a convenience and installs BepInEx, both plugins, and the License Activator.'],
      ['Acceptable use', 'You are responsible for protecting your key, using the software lawfully, and checking the terms and rules of any game or third-party service you use it with. HooligansBot is independent software and is not affiliated with or endorsed by the game developer.'],
      ['Payments and availability', 'Payments are processed by Paddle or PayPal. Their checkout, privacy, and payment terms also apply to the parts of your transaction they handle. We may update or maintain the website and software; these terms do not limit consumer rights that cannot legally be excluded.'],
      ['Questions', 'For purchase or account questions, contact HooligansBot at hooligansgamebot@gmail.com. Include your purchase email and Paddle or PayPal receipt.']
    ]
  },
  '/privacy': {
    eyebrow: 'LEGAL',
    title: 'Privacy Policy',
    sections: [
      ['Who is responsible', 'HooligansBot is responsible for handling the personal information described in this policy. For privacy questions or requests, email hooligansgamebot@gmail.com.'],
      ['Information we handle', 'For license activation and support, we process the checkout email address and the hardware identifier (HWID) used to bind a license to a PC. We also retain the license key, purchase provider and transaction reference, license status and expiry, and account sign-in code hashes needed to deliver purchases and operate account features. The website may process limited request metadata for security. We do not receive or store full payment-card details.'],
      ['How information is used', 'We use this information to confirm purchases, deliver and validate licenses, provide account access, send sign-in and license emails, support the once-per-24-hour hardware reset, and protect the service.'],
      ['Service providers', 'Paddle or PayPal processes payment details as applicable; Paddle acts as Merchant of Record for Paddle transactions. Transactional email is delivered through our configured email provider. These providers handle information under their own terms and privacy policies.'],
      ['Storage and security', 'License, transaction-reference, and account records are retained as needed to operate the purchased service and provide support. We use access controls and security measures intended to protect these records, but no internet service can guarantee absolute security.'],
      ['Your choices', 'You may use your account to review license status and expiry or request an eligible hardware reset. For privacy questions or requests, email hooligansgamebot@gmail.com.'],
    ]
  },
  '/refund-policy': {
    eyebrow: 'LEGAL',
    title: 'Refund & Cancellation Policy',
    sections: [
      ['One-time purchases', 'Passes are one-time purchases and do not renew automatically. There is no recurring subscription to cancel.'],
      ['14-day right to cancel', 'If you are a consumer, you may cancel your purchase within 14 days from the day the contract is concluded, without giving a reason, subject to applicable law. To exercise this right, send us a clear statement before the cancellation period expires.'],
      ['Digital content', 'If you expressly request that digital content be supplied during the 14-day cancellation period, your cancellation right may end once supply begins only where applicable law permits and after you have given the required express consent and acknowledged that consequence. No general activation rule removes statutory cancellation rights.'],
      ['How to request a refund', 'Email HooligansBot at hooligansgamebot@gmail.com with your purchase email and transaction reference. Paddle is the Merchant of Record for Paddle purchases and handles the payment and refund process under its applicable terms. For PayPal purchases, contact us with your receipt and we will assist with the payment provider process.'],
      ['Consumer rights', 'Nothing in this policy limits mandatory consumer rights. Where Paddle is Merchant of Record, Paddle’s applicable consumer terms and refund process also apply.']
    ]
  }
};

function LegalPage({ policy }) {
  return (
    <main className="legal-page page-wrap">
      <div className="eyebrow">{policy.eyebrow}</div>
      <h1>{policy.title}</h1>
      <article className="legal-content">
        {policy.sections.map(([heading, content]) => (
          <section key={heading}>
            <h2>{heading}</h2>
            <p>{content}</p>
          </section>
        ))}
      </article>
      <nav className="legal-navigation" aria-label="Legal pages">
        <Link to="/terms">Terms &amp; Conditions</Link>
        <Link to="/privacy">Privacy Policy</Link>
        <Link to="/refund-policy">Refund Policy</Link>
        <Link to="/faq">FAQ</Link>
      </nav>
    </main>
  );
}

export default function App() {
  const location = useLocation();
  const isAdminPath = location.pathname.startsWith('/admin');
  return (
    <div className="app-shell">
      {!isAdminPath && <Header />}
      <Routes>
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/admin/*" element={<AdminPage />} />
        <Route path="/" element={<LandingPage />} />
        <Route path="/checkout" element={<CheckoutPage />} />
        <Route path="/welcome" element={<SuccessPage />} />
        <Route path="/success" element={<SuccessPage />} />
        <Route path="/admin-test" element={<AdminTestPage />} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/faq" element={<FaqPage />} />
        <Route path="/terms" element={<LegalPage policy={legalPolicies['/terms']} />} />
        <Route path="/privacy" element={<LegalPage policy={legalPolicies['/privacy']} />} />
        <Route path="/refund-policy" element={<LegalPage policy={legalPolicies['/refund-policy']} />} />
        <Route path="/refund" element={<LegalPage policy={legalPolicies['/refund-policy']} />} />
        <Route path="*" element={<LandingPage />} />
      </Routes>
      {!isAdminPath && <Footer />}
    </div>
  );
}
