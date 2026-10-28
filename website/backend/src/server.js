import express from 'express';
import cookieParser from 'cookie-parser';
import { config as loadEnvironment } from 'dotenv';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { Paddle, Environment as PaddleEnvironment } from '@paddle/paddle-node-sdk';
import { Client as PayPalClient, Environment as PayPalEnvironment, OrdersController } from '@paypal/paypal-server-sdk';
import { randomInt, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmailSender, licenseEmail, loginCodeEmail } from './email.js';
import { openLicenseDatabase } from './database.js';
import {
  getPayPalConfiguration,
  getPaddlePriceConfiguration,
  createAdminTestKeyHandler,
  licenseReference,
  normalizeEmail,
  referencesMatch
} from './license.js';
import { checkLimits, InMemoryRateLimiter } from './rate-limit.js';
import { createApiOriginMiddleware } from './request-security.js';
import { createPaymentHandlers, PaymentError } from './payments.js';
import { createLicenseProxyHeaders } from './license-proxy.js';
import { AdminError, createAdminHandlers } from './admin.js';

const websiteRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
loadEnvironment({ path: resolve(websiteRoot, '.env') });

function requiredEnvironment(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

const paddleApiKey = process.env.PADDLE_API_KEY?.trim() || '';
const paddleWebhookSecret = process.env.PADDLE_WEBHOOK_SECRET?.trim() || '';
const paddleClientToken = process.env.PADDLE_CLIENT_TOKEN?.trim() || '';
const paddleEnvironment = process.env.PADDLE_ENV?.trim().toLowerCase() || '';
const jwtSecret = requiredEnvironment('JWT_SECRET');
const databasePath = requiredEnvironment('LICENSE_DB_PATH');
const appUrl = (process.env.APP_URL || 'http://localhost:5173').replace(/\/+$/, '');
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
let paddle = null;
let paddleEnabled = false;
let paddlePriceTiers = new Map();
if (!paddleApiKey || !paddleWebhookSecret || !paddleClientToken || !paddleEnvironment) {
  console.warn('Paddle checkout disabled: configure PADDLE_API_KEY, PADDLE_WEBHOOK_SECRET, PADDLE_CLIENT_TOKEN, and PADDLE_ENV.');
} else {
  try {
    if (!['sandbox', 'production'].includes(paddleEnvironment)) {
      throw new Error('PADDLE_ENV must be either sandbox or production');
    }
    if (paddleEnvironment === 'sandbox' && !paddleClientToken.startsWith('test_')) {
      throw new Error('PADDLE_CLIENT_TOKEN must be a sandbox test_ token when PADDLE_ENV=sandbox');
    }
    paddlePriceTiers = getPaddlePriceConfiguration(process.env);
    paddle = new Paddle(paddleApiKey, {
      environment: paddleEnvironment === 'sandbox' ? PaddleEnvironment.sandbox : PaddleEnvironment.production
    });
    paddleEnabled = true;
  } catch (error) {
    console.warn('Paddle checkout disabled:', error.message);
  }
}
let paypalConfiguration;
try {
  paypalConfiguration = getPayPalConfiguration(process.env);
} catch (error) {
  console.warn('PayPal checkout disabled:', error.message);
  paypalConfiguration = {
    enabled: false,
    clientId: null,
    clientSecret: null,
    environment: null,
    currency: 'USD',
    prices: new Map()
  };
}
const paypalOrders = paypalConfiguration.enabled
  ? new OrdersController(new PayPalClient({
    environment: paypalConfiguration.environment === 'live'
      ? PayPalEnvironment.Production
      : PayPalEnvironment.Sandbox,
    clientCredentialsAuthCredentials: {
      oAuthClientId: paypalConfiguration.clientId,
      oAuthClientSecret: paypalConfiguration.clientSecret
    }
  }))
  : null;
const db = openLicenseDatabase(resolve(websiteRoot, databasePath));
const sendEmail = createEmailSender();
void sendEmail.verify();
const paymentHandlers = createPaymentHandlers({
  db,
  sendEmail,
  jwtSecret,
  paddle,
  paddleWebhookSecret,
  paddleClientToken,
  paddleEnvironment,
  paddlePriceTiers,
  paddleTestPriceId: process.env.PADDLE_TEST_PRICE_ID,
  paddleEnabled,
  paypalEnabled: paypalConfiguration.enabled,
  paypalOrders,
  paypalPrices: paypalConfiguration.prices,
  paypalClientId: paypalConfiguration.clientId,
  paypalCurrency: paypalConfiguration.currency,
  appUrl
});
const limiter = new InMemoryRateLimiter();
const adminHandlers = createAdminHandlers({ db, limiter, paddle, jwtSecret });
const app = express();
const sessionCookieName = 'hooligans_session';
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
app.use(createApiOriginMiddleware({
  allowedOrigins: [appUrl, process.env.FRONTEND_URL].filter(Boolean),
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

function attachAccountIfPresent(request, response, next) {
  const token = request.cookies?.[sessionCookieName];
  if (!token) {
    next();
    return;
  }
  try {
    const payload = jwt.verify(token, jwtSecret, {
      issuer: 'hooligansbot-website',
      audience: 'hooligansbot-account'
    });
    if (typeof payload.email === 'string') {
      request.account = { email: payload.email };
    }
  } catch {
    response.clearCookie(sessionCookieName, sessionOptions);
  }
  next();
}

function authorize(request, response, next) {
  const token = request.cookies?.[sessionCookieName];
  if (!token) {
    response.status(401).json({ error: 'Please sign in to continue.' });
    return;
  }

  try {
    const payload = jwt.verify(token, jwtSecret, {
      issuer: 'hooligansbot-website',
      audience: 'hooligansbot-account'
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

function authorizeRenewal(request, response, next) {
  if (request.body?.licenseRef !== undefined) {
    authorize(request, response, next);
    return;
  }
  next();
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

app.post(
  ['/api/paddle-webhook', '/api/webhooks/paddle'],
  rateLimitByIp('paddle-webhook', 120, 60 * 1000),
  express.raw({ type: 'application/json', limit: '256kb' }),
  asyncHandler(paymentHandlers.paddleWebhook)
);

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

function authorizePaddleCheckout(request, response, next) {
  if (request.body?.licenseRef !== undefined || request.cookies?.[sessionCookieName]) {
    authorize(request, response, next);
    return;
  }
  next();
}

app.get('/api/payment-config', paymentHandlers.getPaymentConfig);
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
app.post(
  '/api/admin/test-checkout',
  adminHandlers.authorize,
  asyncHandler(adminHandlers.createTestCheckout)
);
app.get('/api/checkout-status', attachAccountIfPresent, (request, response, next) => {
  const limits = checkLimits(
    limiter,
    'checkout-status',
    request.ip || request.socket.remoteAddress || 'unknown',
    request.query?.transactionId || 'invalid',
    { ipMax: 60, emailMax: 60, windowMs: 60 * 1000 }
  );
  if (!limits.allowed) {
    response.set('Retry-After', String(limits.retryAfterSeconds));
    response.status(429).json({ error: 'Too many status checks. Please try again shortly.' });
    return;
  }
  try {
    paymentHandlers.getCheckoutStatus(request, response).catch(next);
  } catch (error) {
    next(error);
  }
});
app.post(
  '/api/checkout/paddle',
  rateLimitByIp('checkout-paddle', 20, 60 * 1000),
  authorizePaddleCheckout,
  asyncHandler(paymentHandlers.createPaddleCheckout)
);
app.post(
  '/api/paypal/create-order',
  rateLimitByIp('checkout-paypal-create', 20, 60 * 1000),
  authorizeRenewal,
  asyncHandler(paymentHandlers.createPayPalOrder)
);
app.post(
  '/api/paypal/capture-order',
  rateLimitByIp('checkout-paypal-capture', 20, 60 * 1000),
  asyncHandler(paymentHandlers.capturePayPalOrder)
);

app.post('/api/account/request-login', asyncHandler(async (request, response) => {
  const email = normalizeEmail(request.body?.email);
  const normalizedForLimit = email || 'invalid-address';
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

  if (email) {
    const ownsLicense = db.prepare(
      'SELECT 1 FROM licenses WHERE lower(email) = ? LIMIT 1'
    ).get(email);

    if (ownsLicense) {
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
  }

  response.status(202).json({
    message: 'If this email has a HooligansBot license, a sign-in code will arrive shortly.'
  });
}));

app.post('/api/account/login', asyncHandler(async (request, response) => {
  const email = normalizeEmail(request.body?.email);
  const code = typeof request.body?.code === 'string' ? request.body.code.trim() : '';
  const normalizedForLimit = email || 'invalid-address';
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
  if (!email || !/^\d{6}$/.test(code)) {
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
  const token = jwt.sign({ email }, jwtSecret, {
    expiresIn: '1h',
    issuer: 'hooligansbot-website',
    audience: 'hooligansbot-account'
  });
  response.cookie(sessionCookieName, token, sessionOptions);
  response.json({ email });
}));

app.post('/api/account/logout', authorize, (request, response) => {
  response.clearCookie(sessionCookieName, sessionOptions);
  response.status(204).end();
});

app.get('/api/account/licenses', authorize, (request, response) => {
  const rows = db.prepare(`
    SELECT "key", status, expires_at, created_at, activated_at, activation_count
    FROM licenses
    WHERE lower(email) = ?
    ORDER BY created_at DESC
  `).all(request.account.email);

  response.json({
    licenses: rows.map((row) => {
      const compactKey = row.key.replace(/-/g, '');
      return {
        licenseRef: licenseReference(row.key, jwtSecret),
        maskedKey: `****-****-****-*${compactKey.slice(-4)}`,
        status: row.status,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
        activatedAt: row.activated_at,
        activationCount: row.activation_count
      };
    })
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

function serveInstaller(filename, contentType) {
  return (request, response, next) => {
    if (filename === 'HooligansBot-Setup.exe') {
      const downloadUrl = process.env.INSTALLER_DOWNLOAD_URL?.trim();
      if (downloadUrl) {
        response.redirect(302, downloadUrl);
        return;
      }
    }

    const installerPath = resolve(websiteRoot, 'download', filename);
    if (!existsSync(installerPath)) {
      response.status(404).json({ error: `The installer ${filename} has not been uploaded yet.` });
      return;
    }

    response
      .type(contentType)
      .set('Content-Disposition', `attachment; filename="${filename}"`)
      .set('X-Content-Type-Options', 'nosniff')
      .sendFile(installerPath, (error) => {
        if (!error) return;
        if (response.headersSent) {
          response.destroy(error);
        } else {
          next(error);
        }
      });
  };
}

app.get('/download/HooligansBot-Setup.exe', serveInstaller(
  'HooligansBot-Setup.exe',
  'application/octet-stream'
));
app.get('/download/HooligansBot-Setup.zip', serveInstaller(
  'HooligansBot-Setup.zip',
  'application/zip'
));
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

app.listen(port, () => {
  console.log(`HooligansBot website backend listening on port ${port}`);
});
