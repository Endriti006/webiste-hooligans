import express from 'express';
import cookieParser from 'cookie-parser';
import { config as loadEnvironment } from 'dotenv';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { randomInt, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmailSender, licenseEmail, loginCodeEmail, trialLicenseEmail } from './email.js';
import { openLicenseDatabase } from './database.js';
import {
  createAdminTestKeyHandler,
  createVerifiedAccount,
  licenseReference,
  normalizeEmail,
  normalizeContactEmail,
  referencesMatch
} from './license.js';
import { checkLimits, InMemoryRateLimiter } from './rate-limit.js';
import { createApiOriginMiddleware } from './request-security.js';
import { authorizeTestCheckout, createPaymentHandlers, PaymentError } from './payments.js';
import { createLicenseProxyHeaders } from './license-proxy.js';
import { AdminError, createAdminHandlers } from './admin.js';
import { productConfig } from './productConfig.js';

const websiteRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
loadEnvironment({ path: resolve(websiteRoot, '.env') });

function requiredEnvironment(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

const jwtSecret = requiredEnvironment('JWT_SECRET');
const databasePath = requiredEnvironment('LICENSE_DB_PATH');
const appUrl = (process.env.APP_URL || 'http://localhost:5173').replace(/\/+$/, '');
const publicBaseUrl = (
  process.env.PUBLIC_BASE_URL?.trim() || appUrl
).replace(/\/+$/, '');
const frontendUrl = (
  process.env.FRONTEND_URL?.trim() || appUrl
).replace(/\/+$/, '');
const backendUrl = (
  process.env.BACKEND_URL?.trim() || publicBaseUrl
).replace(/\/+$/, '');
const port = Number(process.env.PORT || 3000);
const trustProxy = Number(process.env.TRUST_PROXY || 1);

if (jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters long');
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be a valid TCP port');
}
if (!Number.isInteger(trustProxy) || trustProxy < 0) {
  throw new Error('TRUST_PROXY must be a non-negative integer');
}
for (const [name, value] of [
  ['PUBLIC_BASE_URL', publicBaseUrl],
  ['FRONTEND_URL', frontendUrl],
  ['BACKEND_URL', backendUrl]
]) {
  let configuredUrl;
  try {
    configuredUrl = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute HTTP or HTTPS URL`);
  }
  if (!['http:', 'https:'].includes(configuredUrl.protocol)) {
    throw new Error(`${name} must be an absolute HTTP or HTTPS URL`);
  }
}
const db = openLicenseDatabase(resolve(websiteRoot, databasePath));
const sendEmail = createEmailSender();
void sendEmail.verify();
const installerPath = resolve(websiteRoot, 'download', 'HooligansBot-Setup.exe');
const paymentHandlers = createPaymentHandlers({
  db,
  sendEmail,
  frontendUrl,
  installerPath
});
const limiter = new InMemoryRateLimiter();
const adminHandlers = createAdminHandlers({ db, limiter });
const app = express();
const sessionCookieName = productConfig.sessionCookieName;
const sessionOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/api',
  maxAge: 60 * 60 * 1000
};

app.set('trust proxy', trustProxy);
app.disable('x-powered-by');
app.use((request, response, next) => {
  response.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
  });
  next();
});
const frontendBuild = resolve(websiteRoot, 'frontend/dist');
if (existsSync(frontendBuild)) {
  app.use(express.static(frontendBuild));
}
app.post(
  '/api/webhooks/whop',
  rateLimitByIp('whop-webhook', 120, 60 * 1000),
  express.raw({ type: 'application/json', limit: '256kb' }),
  asyncHandler(paymentHandlers.whopCallback)
);
app.use(createApiOriginMiddleware({
  allowedOrigins: [appUrl, publicBaseUrl, frontendUrl, backendUrl].filter(Boolean),
  railwayPublicDomain: process.env.RAILWAY_PUBLIC_DOMAIN
}));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function asyncHandler(handler) {
  return (request, response, next) => {
    Promise.resolve(handler(request, response, next)).catch(next);
  };
}

function rateLimitByIp(scope, maximum, windowMs) {
  return (request, response, next) => {
    const ip = request.ip || request.socket.remoteAddress || 'unknown';
    const result = limiter.consume(`${scope}:ip:${ip}`, maximum, windowMs);
    if (!result.allowed) {
      response.set('Retry-After', String(result.retryAfterSeconds));
      response.status(429).json({ error: 'Too many requests. Please try again later.' });
      return;
    }
    next();
  };
}

function authorize(request, response, next) {
  const token = request.cookies?.[sessionCookieName];
  if (!token) {
    response.status(401).json({ error: 'Please sign in to continue.' });
    return;
  }

  try {
    const payload = jwt.verify(token, jwtSecret, {
      issuer: productConfig.jwtIssuer,
      audience: productConfig.jwtAudience
    });
    if (typeof payload.email !== 'string') {
      throw new Error('Session does not contain an email');
    }
    request.account = { email: payload.email };
    next();
  } catch {
    response.clearCookie(sessionCookieName, sessionOptions);
    response.status(401).json({ error: 'Your session has expired. Please sign in again.' });
  }
}

function codeHash(email, code) {
  return createHmac('sha256', jwtSecret).update(`${email}:${code}`).digest('hex');
}

function hashesMatch(stored, candidate) {
  if (typeof stored !== 'string' || !/^[a-f0-9]{64}$/i.test(stored)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(candidate, 'hex'));
}

function findOwnedKeyByReference(email, reference) {
  const rows = db.prepare('SELECT "key" FROM licenses WHERE lower(email) = ?').all(email);
  for (const row of rows) {
    if (referencesMatch(licenseReference(row.key, jwtSecret), reference)) {
      return row.key;
    }
  }
  return null;
}

function proxyLicenseRequest(request, response) {
  const upstream = http.request({
    hostname: '127.0.0.1',
    port: 8443,
    method: request.method,
    path: request.originalUrl,
    headers: createLicenseProxyHeaders(request)
  });

  upstream.on('response', (upstreamResponse) => {
    response.statusCode = upstreamResponse.statusCode || 502;
    response.statusMessage = upstreamResponse.statusMessage;
    const connectionHeaders = new Set(
      (upstreamResponse.headers.connection || '')
        .split(',')
        .map((header) => header.trim().toLowerCase())
    );
    const hopByHopHeaders = new Set([
      'connection',
      'keep-alive',
      'proxy-authenticate',
      'proxy-authorization',
      'te',
      'trailer',
      'transfer-encoding',
      'upgrade'
    ]);

    for (const [name, value] of Object.entries(upstreamResponse.headers)) {
      if (!hopByHopHeaders.has(name) && !connectionHeaders.has(name)) {
        response.setHeader(name, value);
      }
    }

    upstreamResponse.on('aborted', () => response.destroy());
    upstreamResponse.pipe(response);
  });

  upstream.on('error', (error) => {
    console.error('Python license API proxy failed:', error);
    if (!response.headersSent && !response.destroyed) {
      response.status(502).type('text/plain').end('License service unavailable');
    } else if (!response.destroyed) {
      response.destroy(error);
    }
  });

  request.on('aborted', () => upstream.destroy());
  response.on('close', () => {
    if (!response.writableEnded) {
      upstream.destroy();
    }
  });
  request.pipe(upstream);
}

app.get('/api/health', (request, response) => {
  response.json({ status: 'ok' });
});

app.use((request, response, next) => {
  if (request.path === '/api/activate' || request.path === '/api/check') {
    proxyLicenseRequest(request, response);
    return;
  }
  next();
});

app.use(express.json({ limit: '8kb' }));
app.use(cookieParser());

app.post(
  '/api/checkout/create-session',
  rateLimitByIp('whop-checkout', 20, 60 * 1000),
  authorizeTestCheckout(adminHandlers.authorize),
  asyncHandler(paymentHandlers.createCheckoutSession)
);
app.get(
  '/api/checkout/status',
  rateLimitByIp('whop-checkout-status', 60, 60 * 1000),
  paymentHandlers.getCheckoutStatus
);
app.get(
  '/api/checkout/download',
  rateLimitByIp('checkout-download', 60, 60 * 1000),
  paymentHandlers.downloadCheckout
);
app.post(
  '/api/admin/create-test-key',
  createAdminTestKeyHandler({ db, limiter })
);
app.post('/api/admin/session', asyncHandler(adminHandlers.login));
app.post('/api/admin/licenses', adminHandlers.authorize, (request, response, next) => {
  try {
    adminHandlers.createLicense(request, response);
  } catch (error) {
    next(error);
  }
});
app.get('/api/admin/licenses', adminHandlers.authorize, adminHandlers.listLicenses);
app.post(
  '/api/admin/checkout-orders/:orderId/retry-email',
  adminHandlers.authorize,
  asyncHandler(paymentHandlers.retryLicenseEmail)
);
app.post(
  '/api/admin/licenses/:key/reset-hwid',
  adminHandlers.authorize,
  (request, response, next) => {
    try {
      adminHandlers.resetHwid(request, response);
    } catch (error) {
      next(error);
    }
  }
);
app.post('/api/account/request-login', asyncHandler(async (request, response) => {
  const email = normalizeContactEmail(request.body?.email);
  const normalizedForLimit = normalizeEmail(email) || 'invalid-address';
  const limits = checkLimits(
    limiter,
    'request-login',
    request.ip || request.socket.remoteAddress || 'unknown',
    normalizedForLimit,
    { ipMax: 5, emailMax: 5, windowMs: 15 * 60 * 1000 }
  );
  if (!limits.allowed) {
    response.set('Retry-After', String(limits.retryAfterSeconds));
    response.status(429).json({ error: 'Too many requests. Please try again later.' });
    return;
  }

  if (email && normalizeEmail(email)) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const now = new Date();
    db.prepare(`
      INSERT INTO login_codes (email, code_hash, expires_at, attempts, created_at)
      VALUES (?, ?, ?, 0, ?)
      ON CONFLICT(email) DO UPDATE SET
        code_hash = excluded.code_hash,
        expires_at = excluded.expires_at,
        attempts = 0,
        created_at = excluded.created_at
    `).run(email, codeHash(email, code), new Date(now.getTime() + 10 * 60 * 1000).toISOString(), now.toISOString());
    await sendEmail({ to: email, ...loginCodeEmail(code) });
  }

  response.status(202).json({
    message: 'If this email is valid, a sign-in code will arrive shortly.'
  });
}));

app.post('/api/account/login', asyncHandler(async (request, response) => {
  const email = normalizeContactEmail(request.body?.email);
  const code = typeof request.body?.code === 'string' ? request.body.code.trim() : '';
  const normalizedForLimit = normalizeEmail(email) || 'invalid-address';
  const limits = checkLimits(
    limiter,
    'account-login',
    request.ip || request.socket.remoteAddress || 'unknown',
    normalizedForLimit,
    { ipMax: 10, emailMax: 10, windowMs: 15 * 60 * 1000 }
  );
  if (!limits.allowed) {
    response.set('Retry-After', String(limits.retryAfterSeconds));
    response.status(429).json({ error: 'Too many attempts. Please try again later.' });
    return;
  }
  if (!email || !normalizeEmail(email) || !/^\d{6}$/.test(code)) {
    throw new HttpError(400, 'Enter a valid email address and six-digit code.');
  }

  const stored = db.prepare(
    'SELECT code_hash, expires_at, attempts FROM login_codes WHERE email = ?'
  ).get(email);
  const valid = stored &&
    stored.attempts < 5 &&
    new Date(stored.expires_at).getTime() > Date.now() &&
    hashesMatch(stored.code_hash, codeHash(email, code));

  if (!valid) {
    if (stored && stored.attempts < 5) {
      db.prepare('UPDATE login_codes SET attempts = attempts + 1 WHERE email = ?').run(email);
    }
    throw new HttpError(401, 'The sign-in code is invalid or expired.');
  }

  db.prepare('DELETE FROM login_codes WHERE email = ?').run(email);
  createVerifiedAccount(db, email);
  const token = jwt.sign({ email }, jwtSecret, {
    expiresIn: '1h',
    issuer: productConfig.jwtIssuer,
    audience: productConfig.jwtAudience
  });
  response.cookie(sessionCookieName, token, sessionOptions);
  const pendingTrial = db.prepare(`
    SELECT licenses."key" AS license_key, licenses.expires_at
    FROM users JOIN licenses ON licenses.email = users.email AND licenses.plan = 'trial'
    WHERE users.email = ? AND users.trial_claimed = 1 AND users.trial_email_sent = 0
    LIMIT 1
  `).get(email);
  let trialEmailDeliveryFailed = false;
  if (pendingTrial) {
    try {
      await sendEmail({ to: email, ...trialLicenseEmail(pendingTrial.license_key, pendingTrial.expires_at) });
      db.prepare('UPDATE users SET trial_email_sent = 1 WHERE email = ?').run(email);
    } catch {
      console.error('Trial welcome email delivery failed.');
      trialEmailDeliveryFailed = true;
    }
  }
  response.json({ email, trialEmailDeliveryFailed });
}));

app.post('/api/account/logout', authorize, (request, response) => {
  response.clearCookie(sessionCookieName, sessionOptions);
  response.status(204).end();
});

app.get('/api/account/referrals', authorize, (request, response) => {
  const user = db.prepare('SELECT referral_code FROM users WHERE email = ?').get(request.account.email);
  if (!user?.referral_code) {
    throw new HttpError(500, 'Referral information is unavailable.');
  }
  const totals = db.prepare(`
    SELECT count(*) AS total,
      count(*) FILTER (WHERE rewarded_at IS NULL) AS pending
    FROM referrals WHERE referrer_user_id = ?
  `).get(request.account.email);
  const rewards = db.prepare(
    'SELECT count(*) AS count FROM referral_rewards WHERE referrer_user_id = ?'
  ).get(request.account.email);
  const referralUrl = new URL('https://nordicui.netlify.app/');
  referralUrl.searchParams.set('ref', user.referral_code);
  response.set('Cache-Control', 'no-store');
  response.json({
    referralCode: user.referral_code,
    referralUrl: referralUrl.toString(),
    totalPaidReferrals: totals.total,
    progressToNextReward: totals.pending,
    rewardsEarned: rewards.count
  });
});

app.get('/api/account/licenses', authorize, (request, response) => {
  const rows = db.prepare(`
    SELECT "key", status, expires_at, created_at, activated_at, activation_count, plan
    FROM licenses
    WHERE lower(email) = ?
    ORDER BY created_at DESC
  `).all(request.account.email);

  response.set('Cache-Control', 'no-store');
  response.json({
    email: request.account.email,
    licenses: rows.map((row) => {
      const compactKey = row.key.replace(/-/g, '');
      return {
        licenseRef: licenseReference(row.key, jwtSecret),
        maskedKey: `****-****-****-*${compactKey.slice(-4)}`,
        ...(row.plan === 'trial' ? { key: row.key } : {}),
        plan: row.plan,
        status: row.status,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
        activatedAt: row.activated_at,
        activationCount: row.activation_count
      };
    })
  });
});

app.get('/api/account/download', authorize, (request, response, next) => {
  const active = db.prepare(`
    SELECT 1 FROM licenses
    WHERE lower(email) = ? AND status IN ('active', 'suspicious')
      AND plan IN ('paid', 'trial') AND julianday(expires_at) > julianday('now')
    LIMIT 1
  `).get(request.account.email);
  if (!active) {
    throw new HttpError(403, 'An active license is required to download setup.exe.');
  }
  response.set('Cache-Control', 'private, no-store');
  response.download(resolve(websiteRoot, 'downloads', 'setup.exe'), 'setup.exe', (error) => {
    if (error) next(error);
  });
});

app.post('/api/account/reset-hwid', authorize, (request, response) => {
  const limits = checkLimits(
    limiter,
    'reset-hwid',
    request.ip || request.socket.remoteAddress || 'unknown',
    request.account.email,
    { ipMax: 10, emailMax: 5, windowMs: 60 * 60 * 1000 }
  );
  if (!limits.allowed) {
    response.set('Retry-After', String(limits.retryAfterSeconds));
    response.status(429).json({ error: 'Too many requests. Please try again later.' });
    return;
  }

  const reference = request.body?.licenseRef;
  if (typeof reference !== 'string' || !/^[a-f0-9]{64}$/i.test(reference)) {
    throw new HttpError(400, 'Choose a valid license.');
  }
  const key = findOwnedKeyByReference(request.account.email, reference);
  if (!key) {
    throw new HttpError(404, 'That license could not be found in your account.');
  }

  const now = new Date();
  const reset = db.transaction(() => {
    const license = db.prepare('SELECT plan FROM licenses WHERE "key" = ?').get(key);
    if (license?.plan === 'trial') {
      throw new HttpError(403, 'Device reset is only available on paid plans.');
    }
    const previous = db.prepare(
      'SELECT reset_at FROM hwid_resets WHERE license_key = ?'
    ).get(key);
    if (previous) {
      const elapsed = now.getTime() - new Date(previous.reset_at).getTime();
      if (elapsed < 24 * 60 * 60 * 1000) {
        return { retryAfterSeconds: Math.ceil((24 * 60 * 60 * 1000 - elapsed) / 1000) };
      }
    }

    const updated = db.prepare(`
      UPDATE licenses SET hwid = NULL
      WHERE "key" = ? AND lower(email) = ?
    `).run(key, request.account.email);
    if (updated.changes !== 1) {
      throw new HttpError(404, 'That license could not be found in your account.');
    }
    db.prepare(`
      INSERT INTO hwid_resets (license_key, reset_at) VALUES (?, ?)
      ON CONFLICT(license_key) DO UPDATE SET reset_at = excluded.reset_at
    `).run(key, now.toISOString());
    return null;
  });

  const retry = reset();
  if (retry) {
    response.set('Retry-After', String(retry.retryAfterSeconds));
    response.status(429).json({ error: 'This license can only be moved to a new PC once every 24 hours.' });
    return;
  }
  response.json({ message: 'The hardware binding was cleared. You can now activate this key on the new PC.' });
});

if (existsSync(frontendBuild)) {
  app.get('*', (request, response, next) => {
    if (request.path === '/api' || request.path.startsWith('/api/')) {
      next();
      return;
    }
    response.sendFile(resolve(frontendBuild, 'index.html'));
  });
}

app.use((error, request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }

  if (error instanceof HttpError || error instanceof PaymentError || error instanceof AdminError) {
    response.status(error.status).json({ error: error.message });
    return;
  }

  console.error('Website API request failed:', error);
  response.status(500).json({ error: 'The request could not be completed. Please try again.' });
});

function retryReferralNotifications() {
  try {
    paymentHandlers.retryPendingReferralEmails();
  } catch {
    console.error('Could not schedule pending referral reward emails.');
  }
}

export const server = app.listen(port, () => {
  console.log(`${productConfig.brandName} website backend listening on port ${port}`);
  retryReferralNotifications();
});
const referralEmailTimer = setInterval(retryReferralNotifications, 60_000);
referralEmailTimer.unref();
server.once('close', () => {
  clearInterval(referralEmailTimer);
  db.close();
});
