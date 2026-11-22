import { useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';

const plans = [
  { id: '1m', days: '1 Month', title: 'SkinPreview Studio Pro — 1 Month', price: '€59', detail: 'One month of access' },
  { id: '6m', days: '6 Months', title: 'SkinPreview Studio Pro — 6 Months', price: '€295', detail: 'Six months of access' },
  { id: '9m', days: '9 Months', title: 'SkinPreview Studio Pro — 9 Months', price: '€413', detail: 'Nine months of access' },
  { id: '1y', days: '1 Year', title: 'SkinPreview Studio Pro — 1 Year', price: '€531', detail: 'Best for long-term use' }
];

const supportEmail = 'support@skinpreviewstudio.com';

const productFeatures = [
  {
    title: '3D Asset & Skin Inspector',
    description: 'Preview character models, skins, and textures in real time before applying them to your project.'
  },
  {
    title: 'Workspace HUD Customization',
    description: 'Organize custom UI overlays, hotkeys, and layout presets tailored to your display.'
  },
  {
    title: 'Performance Telemetry',
    description: 'Monitor frame times, rendering metrics, and resource usage with lightweight desktop overlays.'
  },
  {
    title: 'Cloud Preset Sync',
    description: 'Save and load your favorite visual configurations across sessions with single-device license management.'
  }
];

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
      <Link className="brand" to="/" aria-label="SkinPreview Studio home">
        <span className="brand-mark">S</span>
        <span>SkinPreview Studio</span>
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
        <span className="brand-mark">S</span>
        <span>SkinPreview Studio</span>
      </Link>
      <p>Real-time 3D asset and texture previewing for digital creators.</p>
      <nav className="footer-links" aria-label="Legal and help">
        <Link to="/terms">Terms &amp; Conditions</Link>
        <Link to="/privacy">Privacy Policy</Link>
        <Link to="/refund-policy">Refund Policy</Link>
        <Link to="/faq">FAQ</Link>
        <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
      </nav>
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
      const checkout = await api('/api/checkout/nowpayments', {
        method: 'POST',
        body: JSON.stringify({ tier, email })
      });
      window.location.href = checkout.invoiceUrl;
    } catch (error) {
      console.error('Could not open NOWPayments checkout:', error);
      setCheckoutError(error.message || 'NOWPayments checkout could not be opened. Please try again.');
      setCheckoutPending(false);
    }
  }

  return (
    <>
      <main className="pricing-page">
        <section className="pricing-intro" id="passes">
          <h1>Real-Time 3D Skin &amp; Asset Previewing</h1>
          <p>Inspect textures, test outfit combinations, and customize your workspace layout with zero rendering lag.</p>
        </section>

        <section className="plan-grid" aria-label="License plans">
          {plans.map((plan, index) => {
            const highlighted = plan.id === '1y';
            return (
              <article className={`plan-card ${highlighted ? 'plan-featured' : ''}`} key={plan.id}>
                {highlighted && <span className="plan-ribbon">BEST VALUE</span>}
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
                <h3 className="included-heading">Included with every license</h3>
                <ul className="plan-features">
                  {productFeatures.map((feature) => (
                    <li key={feature.title}><FeatureCheck />{feature.title}</li>
                  ))}
                </ul>
              </article>
            );
          })}
        </section>
        <p className="price-note">Pay with crypto via NOWPayments. Your license key is generated automatically after confirmation.</p>
        {checkoutError && <p className="form-error" role="alert">{checkoutError}</p>}
        <p className="payment-note">Your SkinPreview Studio Pro License key appears after payment confirmation and is also emailed to you.</p>
      </main>

      <section className="section how-section" id="how-it-works">
        <div className="page-wrap">
          <div className="section-heading">
            <div><div className="eyebrow">CREATOR TOOLKIT</div><h2>Built for real-time workflows.</h2></div>
            <p>Complete your purchase using NOWPayments secure crypto checkout. Payment details stay with your chosen provider.</p>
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

function SuccessPage() {
  const [searchParams] = useSearchParams();
  const [checkout, setCheckout] = useState(null);
  const [checkoutStatus, setCheckoutStatus] = useState(null);
  const [error, setError] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const [pollingStopped, setPollingStopped] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [refreshCooldownSeconds, setRefreshCooldownSeconds] = useState(0);
  const orderId = searchParams.get('order_id');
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
          ? 'Your license key is ready below and will be delivered to your checkout email.'
          : 'We are waiting for the payment provider to confirm your purchase. This page checks automatically.'}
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
                <h2>Copy your activation key</h2>
                <code id="license-key">{checkout.licenseKey}</code>
                <button className="button button-outline" onClick={copyKey}>Copy Key</button>
                {copyMessage && <p className="onboarding-message" role="status">{copyMessage}</p>}
                <p className="form-hint">
                  A copy is also delivered to your checkout email. Your key is stored safely in your account.
                </p>
              </div>
            </li>
            <li>
              <span className="onboarding-number">02</span>
              <div className="onboarding-content">
                <h2>Open SkinPreview Studio</h2>
                <p>Enter your license key in SkinPreview Studio to activate your license.</p>
              </div>
            </li>
            <li>
              <span className="onboarding-number">03</span>
              <div className="onboarding-content">
                <h2>Manage your license</h2>
                <p>Review your license status or move it to a new device from your account. Device resets are limited to once every 24 hours.</p>
              </div>
            </li>
          </ol>
        </section>
      )}
      {!checkout && !providerOrderIdValid && (
        <p className="form-hint" role="status">
          Payment completed. We&apos;re finalizing your license. Your key will arrive by email as soon as blockchain confirmation finishes.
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
    question: 'What can I preview with SkinPreview Studio?',
    answer: 'Inspect 3D character models, skins, and textures in real time before applying assets to your project.'
  },
  {
    question: 'Can I customize my workspace?',
    answer: 'Yes. Arrange HUD overlays, hotkeys, and layout presets to suit your display and creative workflow.'
  },
  {
    question: 'What performance data can I monitor?',
    answer: 'Lightweight desktop overlays display frame times, rendering metrics, and resource usage while you work.'
  },
  {
    question: 'Can I sync visual presets?',
    answer: 'Cloud Preset Sync saves and loads your visual configurations across sessions. A license is activated on one device at a time.'
  },
  {
    question: 'How do I activate my single-device license?',
    answer: 'Enter the license key sent after purchase in SkinPreview Studio. Your license is bound to one device; you can manage its hardware binding from your account.'
  },
  {
    question: 'Can I move my license to another device?',
    answer: 'Sign in to your account and clear the current hardware binding to activate on another device. A hardware reset is available once every 24 hours.'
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
            </p>
          </details>
        ))}
      </div>
      <p className="policy-note">SkinPreview Studio Pro licenses provide time-limited access to the desktop utility and its visual workflow features.</p>
    </main>
  );
}

const legalPolicies = {
  '/terms': {
    eyebrow: 'LEGAL',
    title: 'Terms of Service',
    sections: [
      ['The service', 'A purchase provides a time-limited SkinPreview Studio Pro License for SkinPreview Studio, a standalone 3D asset and texture preview utility for digital creators. Each license is a one-time purchase and does not renew automatically. A license is intended for one device; an account holder can clear its hardware binding once every 24 hours.'],
      ['Delivery and activation', 'After the payment provider confirms a purchase, a license key is stored with the account and displayed on the checkout confirmation page when available. A copy is also sent to the email address used at checkout. Enter the key in SkinPreview Studio to activate the license on one device.'],
      ['Acceptable use', 'You are responsible for protecting your license key and using SkinPreview Studio and any third-party services lawfully. These terms do not limit consumer rights that cannot legally be excluded.'],
      ['Payments and availability', 'Payments are processed through NOWPayments. Its checkout, privacy, and payment terms also apply to the parts of your transaction it handles. We may update or maintain the website and software; these terms do not limit consumer rights that cannot legally be excluded.'],
      ['Questions', 'For purchase or account questions, contact SkinPreview Studio Pro Support at support@skinpreviewstudio.com. Include your purchase email and transaction reference.']
    ]
  },
  '/privacy': {
    eyebrow: 'LEGAL',
    title: 'Privacy Policy',
    sections: [
      ['Who is responsible', 'SkinPreview Studio is responsible for handling the personal information described in this policy. For privacy questions or requests, email support@skinpreviewstudio.com.'],
      ['Information we handle', 'For license activation and support, we process the checkout email address and the hardware identifier (HWID) used to bind a license to a PC. We also retain the license key, purchase provider and transaction reference, license status and expiry, and account sign-in code hashes needed to deliver purchases and operate account features. The website may process limited request metadata for security. We do not receive or store full payment-card details.'],
      ['How information is used', 'We use this information to confirm purchases, deliver and validate licenses, provide account access, send sign-in and license emails, support the once-per-24-hour hardware reset, and protect the service.'],
      ['Service providers', 'NOWPayments processes payment details for checkout. Transactional email is delivered through our configured email provider. These providers handle information under their own terms and privacy policies.'],
      ['Storage and security', 'License, transaction-reference, and account records are retained as needed to operate the purchased service and provide support. We use access controls and security measures intended to protect these records, but no internet service can guarantee absolute security.'],
      ['Your choices', 'You may use your account to review license status and expiry or request an eligible hardware reset. For privacy questions or requests, email support@skinpreviewstudio.com.'],
    ]
  },
  '/refund-policy': {
    eyebrow: 'LEGAL',
    title: 'Refund & Cancellation Policy',
    sections: [
      ['One-time purchases', 'SkinPreview Studio Pro Licenses are one-time digital software purchases and do not renew automatically. There is no recurring subscription to cancel.'],
      ['14-day right to cancel', 'If you are a consumer, you may cancel your purchase within 14 days from the day the contract is concluded, without giving a reason, subject to applicable law. To exercise this right, send us a clear statement before the cancellation period expires.'],
      ['Digital content', 'If you expressly request that digital content be supplied during the 14-day cancellation period, your cancellation right may end once supply begins only where applicable law permits and after you have given the required express consent and acknowledged that consequence. No general activation rule removes statutory cancellation rights.'],
      ['How to request a refund', 'Email SkinPreview Studio Pro Support at support@skinpreviewstudio.com with your purchase email and transaction reference. We will assist with the applicable payment-provider refund process.'],
      ['Consumer rights', 'Nothing in this policy limits mandatory consumer rights. NOWPayments checkout terms may also apply to the payment-provider process.']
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
        <Route path="/" element={<HomePage />} />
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
