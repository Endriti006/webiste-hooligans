import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { getPaddlePricePreviews, openPaddleCheckout } from './paddle.js';
import { normalizePaddlePaymentConfig } from './payment-config.js';

const plans = [
  { id: '1m', days: '1 Month', detail: 'One month of full access' },
  { id: '6m', days: '6 Months', detail: 'Six months of full access' },
  { id: '9m', days: '9 Months', detail: 'Nine months of full access' },
  { id: '12m', days: '1 Year', detail: 'Best for long-term use' }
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
    throw new Error(result.error || 'Something went wrong. Please try again.');
  }
  return result;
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
      <Link to="/faq">Policies &amp; FAQ</Link>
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
            navigate('/success?provider=paddle');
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
          <h1>Choose your plan</h1>
          <p>One key, one PC, full access. Pick the one-time pass that fits how long you&apos;re playing.</p>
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
                  {pricePreviews[plan.id] || 'Loading price…'}
                  <span> one-time</span>
                </div>
                <button
                  className={highlighted ? 'button button-primary button-full' : 'button button-outline button-full'}
                  onClick={() => buyPlan(plan.id)}
                  disabled={!paymentConfig || !pricePreviews[plan.id] || Boolean(busyTier)}
                >
                  {busyTier === plan.id ? 'Opening checkout…' : 'Get started'}
                </button>
                <Link className="text-link plan-alternate-checkout" to={`/checkout?tier=${plan.id}`}>
                  Other payment options
                </Link>
                <div className="plan-divider" />
                <h3 className="included-heading">What&apos;s included</h3>
                <ul className="plan-features">
                  <li><FeatureCheck />Full license access</li>
                  <li><FeatureCheck />One PC activation</li>
                  <li><FeatureCheck />License key emailed after payment</li>
                  <li><FeatureCheck />Account access to view expiry</li>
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
        <p className="payment-note">Secure checkout via Paddle. Keys are emailed after payment is confirmed.</p>
        <ProductNotice />
      </main>

      <section className="section how-section" id="how-it-works">
        <div className="page-wrap">
          <div className="section-heading">
            <div><div className="eyebrow">UP AND RUNNING</div><h2>Three steps. Then go.</h2></div>
            <p>Pay securely using Paddle or, when configured, PayPal. Payment details stay with your chosen provider.</p>
          </div>
          <div className="steps-grid">
            <article><span>01</span><h3>Choose a pass</h3><p>Select the duration and pay securely with Paddle&apos;s hosted checkout or, when configured, PayPal.</p></article>
            <article><span>02</span><h3>Check your inbox</h3><p>We&apos;ll email your license key to the address used at checkout. Keep it somewhere private.</p></article>
            <article><span>03</span><h3>Install and activate</h3><p>Follow the product&apos;s installation instructions, enter your key in the plugin, and activate.</p></article>
          </div>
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
            navigate('/welcome');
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
              navigate('/success?provider=paypal');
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
          <button className="button button-primary button-full" onClick={beginPaddleCheckout} disabled={busy || !paymentConfig}>
            {busy && provider === 'paddle' ? 'Opening Paddle…' : 'Pay with card (Paddle)'} <span>↗</span>
          </button>
          {paymentConfig?.paypalEnabled && (
            <button className="button button-outline button-full" onClick={() => { setProvider('paypal'); setError(''); }} disabled={busy}>
              Pay with PayPal <span>↗</span>
            </button>
          )}
        </div>
        {provider === 'paypal' && <div className="paypal-buttons" ref={paypalButtonsRef} aria-label="PayPal checkout buttons" />}
        {!paymentConfig && !error && <p className="form-hint">Loading payment options…</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        {searchParams.has('cancelled') && <p className="form-hint">Checkout was cancelled; no payment was made.</p>}
      </div>
    </main>
  );
}

function SuccessPage() {
  return (
    <main className="narrow-page success-page">
      <span className="success-mark" aria-hidden="true">✓</span>
      <div className="eyebrow">PAYMENT COMPLETE</div>
      <h1>Check your email<br />for your key.</h1>
      <p className="muted">Your license details will arrive at the email address you used at checkout. If it doesn&apos;t show up soon, check your spam folder.</p>
      <Link className="button button-primary" to="/account">Go to my account <span>↗</span></Link>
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
    question: 'What happens if I reinstall or change PCs?',
    answer: 'Reinstalling on the same PC does not require a license reset. If you move to another PC, sign in to your account and use “Move to a new PC” to clear the current hardware binding. This self-service reset is limited to once every 24 hours per license.'
  },
  {
    question: 'What happens when my pass expires?',
    answer: 'The license expires at the date shown in your account and will no longer be accepted for activation or checks after that time. Passes do not renew automatically. You can buy another pass from your account.'
  },
  {
    question: 'What is the refund policy?',
    answer: 'You may request a refund within 14 days of purchase if the license has not been activated or used. Once a key has been activated or used, the purchase is non-refundable. This policy does not limit any rights that cannot legally be waived where you live. Contact support with your purchase email and Paddle or PayPal receipt.'
  },
  {
    question: 'Where is my license key?',
    answer: 'We send the key to the email address entered during Paddle or PayPal checkout. Check your spam or promotions folder. You can also sign in to this website using that email to see your masked key, status, and expiry.'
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
            <p>{item.answer}</p>
          </details>
        ))}
      </div>
      <p className="policy-note">This website sells third-party software licenses. Always review the target game&apos;s terms and use the software at your own risk.</p>
    </main>
  );
}

export default function App() {
  return (
    <div className="app-shell">
      <Header />
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/checkout" element={<CheckoutPage />} />
        <Route path="/welcome" element={<SuccessPage />} />
        <Route path="/success" element={<SuccessPage />} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/faq" element={<FaqPage />} />
        <Route path="*" element={<LandingPage />} />
      </Routes>
      <Footer />
    </div>
  );
}
