import { useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { storeConfig } from './config/storeConfig.js';

const {
  brandName,
  brandMark,
  brandDescription,
  features: productFeatures,
  plans,
  pricing,
  merchant
} = storeConfig;

const REFERRAL_STORAGE_KEY = 'nordicui-referral';
const REFERRAL_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

function storedReferralCode() {
  const stored = localStorage.getItem(REFERRAL_STORAGE_KEY);
  if (!stored) return null;
  const [code, expiry] = stored.split(':');
  if (!/^[A-Z0-9]{8}$/.test(code) || !/^\d+$/.test(expiry) || Number(expiry) <= Date.now()) {
    localStorage.removeItem(REFERRAL_STORAGE_KEY);
    return null;
  }
  return code;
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

function Header() {
  return (
    <header className="site-header">
      <Link className="brand" to="/" aria-label={`${brandName} home`}>
        <span className="brand-mark">{brandMark}</span>
        <span>{brandName}</span>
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
      <div className="footer-merchant">
        <Link className="brand footer-brand" to="/">
          <span className="brand-mark">{brandMark}</span>
          <span>{brandName}</span>
        </Link>
        <p>{brandDescription}</p>
        <dl className="merchant-details">
          <div><dt>Merchant</dt><dd>{merchant.businessName}</dd></div>
          <div><dt>Registration</dt><dd>{merchant.registrationNumber}</dd></div>
          <div><dt>Address</dt><dd>{merchant.address}</dd></div>
          <div><dt>Support</dt><dd><a href={`mailto:${merchant.supportEmail}`}>{merchant.supportEmail}</a> · {merchant.supportPhone}</dd></div>
        </dl>
      </div>
      <div className="footer-bottom">
        <nav className="footer-links" aria-label="Legal and help">
          <Link to="/terms">Terms of Service</Link>
          <Link to="/privacy">Privacy Policy</Link>
          <Link to="/refund-policy">Refund &amp; Delivery</Link>
          <Link to="/faq">FAQ</Link>
        </nav>
        <div className="payment-badges" aria-label="Accepted payment providers">
          <span>Visa</span>
          <span>Mastercard</span>
          <span>Apple Pay</span>
          <span>Google Pay</span>
          <span>Whop</span>
        </div>
      </div>
    </footer>
  );
}

function LandingPage() {
  const [checkoutError, setCheckoutError] = useState('');
  const [checkoutPending, setCheckoutPending] = useState(false);

  async function buyPlan(tier) {
    if (checkoutPending) return;
    const email = window.prompt('Enter the email address where we should deliver your license key:')?.trim();
    if (!email) {
      return;
    }
    setCheckoutError('');
    setCheckoutPending(true);
    try {
      const referralCode = storedReferralCode();
      const checkout = await api('/api/checkout/create-session', {
        method: 'POST',
        body: JSON.stringify({ tier, email, ...(referralCode ? { referralCode } : {}) })
      });
      window.location.assign(checkout.redirectUrl);
    } catch (error) {
      console.error('Could not open Whop checkout:', error);
      setCheckoutError(error.message || 'Whop checkout could not be opened. Please try again.');
      setCheckoutPending(false);
    }
  }

  return (
    <>
      <main className="pricing-page">
        <section className="pricing-intro" id="passes">
          <h1>{storeConfig.hero.heading}</h1>
          <p>{storeConfig.hero.description}</p>
          <Link className="button button-primary" to="/account">Start 3-Day Free Trial</Link>
        </section>

        <section className="plan-grid" aria-label="License plans">
          {plans.map((plan, index) => {
            const highlighted = plan.id === '1y';
            return (
              <article className={`plan-card ${highlighted ? 'plan-featured' : ''}`} key={plan.id}>
                {highlighted && <span className="plan-ribbon">BEST VALUE</span>}
                {plan.badge && (
                  <div className="plan-bonus">
                    <strong>{plan.badge}</strong>
                    {plan.savings && <span>{plan.savings}</span>}
                  </div>
                )}
                <h2>{plan.title}</h2>
                <p className="plan-description">{plan.detail}</p>
                <div className="plan-price" aria-live="polite">
                  {plan.price}<span> one-time</span>
                </div>
                <button
                  className={highlighted ? 'button button-primary button-full' : 'button button-outline button-full'}
                  onClick={() => buyPlan(plan.id)}
                  disabled={checkoutPending}
                >
                  {checkoutPending ? 'Opening checkout…' : 'Get started'}
                </button>
                <div className="plan-divider" />
                <h3 className="included-heading">{pricing.includedHeading}</h3>
                <ul className="plan-features">
                  {(plan.features || productFeatures.map((feature) => feature.title)).map((feature) => (
                    <li key={feature}><FeatureCheck />{feature}</li>
                  ))}
                </ul>
              </article>
            );
          })}
        </section>
        <p className="price-note">{pricing.paymentNote}</p>
        {checkoutError && <p className="form-error" role="alert">{checkoutError}</p>}
        <p className="payment-note">{pricing.deliveryNote}</p>
      </main>

      <section className="section how-section" id="how-it-works">
        <div className="page-wrap">
          <div className="section-heading">
            <div><div className="eyebrow">{pricing.sectionEyebrow}</div><h2>{pricing.sectionHeading}</h2></div>
            <p>{pricing.sectionDescription}</p>
          </div>
          <div className="steps-grid">
            {productFeatures.map((feature, index) => (
              <article key={feature.title}>
                <span>0{index + 1}</span>
                <h3>{feature.title}</h3>
                <p>{feature.description}</p>
              </article>
            ))}
          </div>
        </div>
      </section>
      <section className="closing-cta page-wrap">
        <div><div className="eyebrow">{pricing.accountEyebrow}</div><h2>{pricing.accountHeading}</h2><p>{pricing.accountDescription}</p></div>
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

function SuccessPage() {
  const [searchParams] = useSearchParams();
  const [checkout, setCheckout] = useState(null);
  const [checkoutStatus, setCheckoutStatus] = useState(null);
  const [error, setError] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const [pollingStopped, setPollingStopped] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [refreshCooldownSeconds, setRefreshCooldownSeconds] = useState(0);
  const orderId = searchParams.get('orderId')
    || searchParams.get('order_id')
    || searchParams.get('payment_id');
  const paymentStatus = searchParams.get('status');
  const validOrderId = orderId && /^ord_[a-f0-9]{48}$/.test(orderId)
    ? orderId
    : null;
  const providerOrderIdValid = Boolean(validOrderId);

  useEffect(() => {
    if (!providerOrderIdValid) return undefined;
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
          `/api/checkout/status?order_id=${encodeURIComponent(validOrderId)}`
        );
        if (!active) return;
        setError('');
        setCheckoutStatus(result);
        if (result.status === 'amount_mismatch') {
          setError('The provider reported an amount that does not match this checkout. Contact support with your order ID.');
          return;
        }
        if (result.status === 'finished' && result.licenseKey) {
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
  }, [providerOrderIdValid, validOrderId]);

  useEffect(() => {
    if (refreshCooldownSeconds <= 0) return undefined;
    const timeout = window.setTimeout(
      () => setRefreshCooldownSeconds((remaining) => Math.max(0, remaining - 1)),
      1000
    );
    return () => window.clearTimeout(timeout);
  }, [refreshCooldownSeconds]);

  async function refreshStatus() {
    if (!providerOrderIdValid || manualRefreshing || refreshCooldownSeconds > 0) return;
    setManualRefreshing(true);
    try {
      const result = await api(
        `/api/checkout/status?order_id=${encodeURIComponent(validOrderId)}`
      );
      setCheckoutStatus(result);
      if (result.status === 'amount_mismatch') {
        setError('The provider reported an amount that does not match this checkout. Contact support with your order ID.');
        return;
      }
      if (result.status === 'finished' && result.licenseKey) {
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

  return (
    <main className="narrow-page success-page">
      <span className="success-mark" aria-hidden="true">✓</span>
      <div className="eyebrow">PAYMENT COMPLETE</div>
      <h1>{checkout ? 'Your license is ready.' : 'Confirming your payment…'}</h1>
      <p className="muted">
        {checkout
          ? 'Your access key is ready below and has been queued for delivery to your checkout email.'
          : 'Payment received. We are confirming your purchase and your license key is being delivered by email.'}
      </p>
      {!checkout && checkoutStatus && (
        <p className="payment-note" role="status">
          Current payment status: <strong>{checkoutStatus.providerStatus}</strong>.
        </p>
      )}
      {checkout && (
        <section className="success-onboarding" aria-label="License activation">
          <ol>
            <li>
              <span className="onboarding-number">01</span>
              <div className="onboarding-content">
                <h2>Copy your access key</h2>
                <code id="license-key">{checkout.licenseKey}</code>
                <button className="button button-outline" onClick={copyKey}>Copy Key</button>
                {copyMessage && <p className="onboarding-message" role="status">{copyMessage}</p>}
                <p className="form-hint">
                  A copy is also delivered to your checkout email. Your key is stored in your account.
                </p>
              </div>
            </li>
            <li>
              <span className="onboarding-number">02</span>
              <div className="onboarding-content">
                <h2>Download &amp; install</h2>
                <p>Download the Windows installer and paste your access key when prompted.</p>
                <a
                  className="button button-primary"
                  href={checkout.downloadUrl || `https://nordicui-api.up.railway.app/api/checkout/download?order_id=${encodeURIComponent(orderId)}`}
                  download="setup.exe"
                >
                  Download setup.exe
                </a>
              </div>
            </li>
            <li>
              <span className="onboarding-number">03</span>
              <div className="onboarding-content">
                <h2>Manage your access</h2>
                <p>Review your license status or move it to a new device from your account. Device resets are available once every 24 hours.</p>
              </div>
            </li>
            <li>
              <span className="onboarding-number">04</span>
              <div className="onboarding-content">
                <h2>Keyboard shortcuts</h2>
                <p><strong>F1</strong> — Toggle the bot on/off (it starts on).</p>
                <p><strong>F2</strong> — Attack police only.</p>
                <p><strong>F3</strong> — Attack HoolJack, Halloween and zombie police.</p>
                <p><strong>F4</strong> — Attack police, other eligible NPCs and buses.</p>
                <p><strong>F5</strong> — Attack buses only.</p>
                <p><strong>F6</strong> — Skin preview: first go to the skin screen, then go in-game.</p>
              </div>
            </li>
          </ol>
        </section>
      )}
      {!checkout && !providerOrderIdValid && (
        <p className="form-hint" role="status">
          Payment completed. We&apos;re finalizing your access. Your license key is being delivered by email.
        </p>
      )}
      {error && <p className={error.includes('temporarily limited') ? 'form-hint' : 'form-error'} role={error.includes('temporarily limited') ? 'status' : 'alert'}>{error}</p>}
      {pollingStopped && !checkout && providerOrderIdValid && (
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

function CancelPage() {
  return (
    <main className="narrow-page success-page">
      <span className="success-mark cancelled-mark" aria-hidden="true">×</span>
      <div className="eyebrow">CHECKOUT CANCELLED</div>
      <h1>Your order was not completed.</h1>
      <p className="muted">No payment was recorded. You can return to the storefront and choose your plan again.</p>
      <div className="success-actions">
        <Link className="button button-primary" to="/">Return to plans</Link>
        <a className="button button-outline" href={`mailto:${merchant.supportEmail}`}>Contact support</a>
      </div>
    </main>
  );
}

function HomePage() {
  const [searchParams] = useSearchParams();
  return searchParams.get('checkout') === 'success' && searchParams.get('order_id')
    ? <SuccessPage />
    : <LandingPage />;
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
  const [secret, setSecret] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [days, setDays] = useState('30');
  const [customDays, setCustomDays] = useState('30');
  const [email, setEmail] = useState('');
  const [testEmail, setTestEmail] = useState('');
  const [note, setNote] = useState('');
  const [license, setLicense] = useState(null);
  const [licenses, setLicenses] = useState([]);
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
    const licenseResult = await adminApi('/api/admin/licenses');
    setLicenses(licenseResult.licenses);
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
      const licenseResult = await api('/api/admin/licenses', {
        headers: { 'x-admin-secret': secret }
      });
      setLicenses(licenseResult.licenses);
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

  async function runTestCheckout(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const checkout = await adminApi('/api/checkout/create-session', {
        method: 'POST',
        body: JSON.stringify({ plan: 'test', email: testEmail })
      });
      window.location.assign(checkout.redirectUrl);
    } catch (requestError) {
      setError(requestError.message);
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
      <form className="admin-test-card" onSubmit={runTestCheckout}>
        <h2>Test $1 Whop Payment</h2>
        <p className="form-hint">Creates a three-day license after a real payment.</p>
        <label htmlFor="admin-test-payment-email">Email</label>
        <input id="admin-test-payment-email" type="email" maxLength="254" required value={testEmail} onChange={(event) => setTestEmail(event.target.value)} />
        <button className="button button-primary button-full" disabled={busy}>
          {busy ? 'Working…' : 'Run $1 Test Checkout'}
        </button>
      </form>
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
  const [now, setNow] = useState(Date.now());
  const [referrals, setReferrals] = useState(null);

  async function loadAccount() {
    try {
      const result = await api('/api/account/licenses');
      setLicenses(result.licenses);
      setAccountEmail(result.email);
      setNow(Date.now());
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
  useEffect(() => {
    if (!accountEmail) {
      setReferrals(null);
      return undefined;
    }
    let active = true;
    api('/api/account/referrals')
      .then((result) => { if (active) setReferrals(result); })
      .catch((referralError) => { if (active) setError(referralError.message); });
    return () => { active = false; };
  }, [accountEmail]);
  useEffect(() => {
    if (!accountEmail) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => window.clearInterval(timer);
  }, [accountEmail]);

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
      const result = await api('/api/account/login', {
        method: 'POST',
        body: JSON.stringify({ email, code })
      });
      await loadAccount();
      if (result.trialEmailDeliveryFailed) {
        setMessage('Your trial is ready below, but the welcome email could not be sent.');
      }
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

  async function copyKey(key) {
    try {
      await navigator.clipboard.writeText(key);
      setMessage('Trial key copied.');
      setError('');
    } catch {
      setError('Could not copy the key. Please select and copy it manually.');
    }
  }

  async function copyReferralLink() {
    try {
      await navigator.clipboard.writeText(referrals.referralUrl);
      setMessage('Referral link copied.');
      setError('');
    } catch {
      setError('Could not copy the link. Please select and copy it manually.');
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
          <h2>{codeSent ? 'Enter your sign-in code' : 'Sign in or start your free trial'}</h2>
          <p className="muted">No password needed. We&apos;ll email a one-time code that expires in 10 minutes.</p>
          <p className="muted">New eligible accounts receive a 3-day free trial after email verification.</p>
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
                  <div className="license-top">
                    <span className={`status-pill ${license.status === 'active' && new Date(license.expiresAt).getTime() > now ? 'is-active' : ''}`}>
                      {license.plan === 'trial' ? trialRemaining(license.expiresAt, now) : license.status}
                    </span>
                    <span className="license-created">Added {formatDate(license.createdAt)}</span>
                  </div>
                  <code>{license.key || license.maskedKey}</code>
                  <dl>
                    <div><dt>Expires</dt><dd>{formatDate(license.expiresAt)}</dd></div>
                    <div><dt>Activations</dt><dd>{license.activationCount ?? 0}</dd></div>
                  </dl>
                  <div className="license-actions">
                    {license.plan === 'trial' ? (
                      <>
                        <button className="button button-outline" onClick={() => copyKey(license.key)}>Copy Key</button>
                        <Link className="button button-outline" to="/#passes">Upgrade to Pro</Link>
                      </>
                    ) : (
                      <button className="button button-outline" onClick={() => resetHardware(license.licenseRef)} disabled={resetting === license.licenseRef}>
                        {resetting === license.licenseRef ? 'Moving…' : 'Move to a new PC'}
                      </button>
                    )}
                    {['active', 'suspicious'].includes(license.status) && new Date(license.expiresAt).getTime() > now && (
                      <a className="button button-primary" href="/api/account/download" download="setup.exe">Download setup.exe</a>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
          {licenses.some((license) => license.plan !== 'trial') && <p className="form-hint">A PC move clears the current device binding. Each paid license can be moved once every 24 hours.</p>}
          {referrals && (
            <section className="referral-card" aria-labelledby="referral-heading">
              <h2 id="referral-heading">Refer &amp; Earn 1 Month Free</h2>
              <p>Share your link and earn 30 days for every three unique paying customers.</p>
              <p className="referral-link">{referrals.referralUrl}</p>
              <button className="button button-outline" onClick={copyReferralLink}>Copy Link</button>
              <p>{referrals.progressToNextReward} / 3 paid referrals toward your next free month</p>
              <p>{referrals.totalPaidReferrals} total paid referrals &middot; {referrals.rewardsEarned} free {referrals.rewardsEarned === 1 ? 'month' : 'months'} earned</p>
            </section>
          )}
          <section className="bot-controls" aria-labelledby="bot-controls-heading">
            <h2 id="bot-controls-heading">Bot controls</h2>
            <dl>
              <div><dt><kbd>F1</kbd></dt><dd>Toggle bot on/off (it starts on).</dd></div>
              <div><dt><kbd>F2</kbd></dt><dd>Attack police only.</dd></div>
              <div><dt><kbd>F3</kbd></dt><dd>Attack HoolJack, Halloween and zombie police.</dd></div>
              <div><dt><kbd>F4</kbd></dt><dd>Attack police, other eligible NPCs (SYS-XP) and buses.</dd></div>
              <div><dt><kbd>F5</kbd></dt><dd>Attack buses only.</dd></div>
            </dl>
          </section>
        </section>
      )}
      {message && <p className="form-success" role="status">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </main>
  );
}

function trialRemaining(expiresAt, now) {
  const hours = Math.ceil((new Date(expiresAt).getTime() - now) / (60 * 60 * 1000));
  if (hours <= 0) return 'Trial — expired';
  const days = Math.floor(hours / 24);
  const remainder = hours % 24;
  return `Trial — expires in ${days ? `${days} day${days === 1 ? '' : 's'} ` : ''}${remainder ? `${remainder} hour${remainder === 1 ? '' : 's'}` : ''}`.trim();
}

function formatDate(value) {
  if (!value) return 'Not yet activated';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unavailable';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

function FaqPage() {
  return (
    <main className="faq-page page-wrap">
      <div className="eyebrow">GOOD TO KNOW</div>
      <h1>Questions?<br /><span>We have answers.</span></h1>
      <div className="faq-list">
        {storeConfig.faqs.map((item) => (
          <details key={item.question}>
            <summary>{item.question}<span aria-hidden="true">+</span></summary>
            <p>
              {item.answer}
            </p>
          </details>
        ))}
      </div>
      <p className="policy-note">{storeConfig.faqNote}</p>
    </main>
  );
}

const legalPolicies = storeConfig.legal;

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
        <Link to="/terms">Terms of Service</Link>
        <Link to="/privacy">Privacy Policy</Link>
        <Link to="/refund-policy">Refund &amp; Delivery Policy</Link>
        <Link to="/faq">FAQ</Link>
      </nav>
    </main>
  );
}

export default function App() {
  const location = useLocation();
  const isAdminPath = location.pathname.startsWith('/admin');
  const [referralError, setReferralError] = useState('');
  useEffect(() => {
    const code = new URLSearchParams(location.search).get('ref');
    if (code === null) return;
    if (!/^[A-Z0-9]{8}$/.test(code)) {
      setReferralError('This referral link has an invalid code.');
      return;
    }
    try {
      localStorage.setItem(REFERRAL_STORAGE_KEY, `${code}:${Date.now() + REFERRAL_LIFETIME_MS}`);
      setReferralError('');
    } catch {
      setReferralError('Your referral could not be saved in this browser.');
    }
  }, [location.search]);
  return (
    <div className="app-shell">
      {!isAdminPath && <Header />}
      {referralError && <p className="form-error page-wrap" role="alert">{referralError}</p>}
      <Routes>
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/admin/*" element={<AdminPage />} />
        <Route path="/" element={<HomePage />} />
        <Route path="/welcome" element={<SuccessPage />} />
        <Route path="/success" element={<SuccessPage />} />
        <Route path="/payment/success" element={<SuccessPage />} />
        <Route path="/payment/cancel" element={<CancelPage />} />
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
