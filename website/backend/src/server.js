import express from 'express';
import cookieParser from 'cookie-parser';
import { config as loadEnvironment } from 'dotenv';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import Stripe from 'stripe';
import { randomInt, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmailSender, licenseEmail, loginCodeEmail } from './email.js';
import { openLicenseDatabase } from './database.js';
import {
  addDays,
  generateLicenseKey,
  getPriceConfiguration,
  licenseReference,
  normalizeEmail,
  referencesMatch,
  TIERS
} from './license.js';
import { checkLimits, InMemoryRateLimiter } from './rate-limit.js';

const websiteRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
loadEnvironment({ path: resolve(websiteRoot, '.env') });

function requiredEnvironment(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable ${name}`);
  }
  return value;
}

const stripeSecret = requiredEnvironment('STRIPE_SECRET_KEY');
const stripeWebhookSecret = requiredEnvironment('STRIPE_WEBHOOK_SECRET');
const jwtSecret = requiredEnvironment('JWT_SECRET');
const databasePath = requiredEnvironment('LICENSE_DB_PATH');
const resendApiKey = requiredEnvironment('RESEND_API_KEY');
const emailFrom = requiredEnvironment('EMAIL_FROM');
const appUrl = (process.env.APP_URL || 'http://localhost:5173').replace(/\/+$/, '');
const port = Number(process.env.PORT || 3000);
const trustProxy = Number(process.env.TRUST_PROXY || 0);

if (jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters long');
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be a valid TCP port');
}
if (!Number.isInteger(trustProxy) || trustProxy < 0) {
  throw new Error('TRUST_PROXY must be a non-negative integer');
}
const stripePriceTiers = getPriceConfiguration(process.env);

const stripe = new Stripe(stripeSecret);
const db = openLicenseDatabase(resolve(websiteRoot, databasePath));
const sendEmail = createEmailSender(resendApiKey, emailFrom);
const limiter = new InMemoryRateLimiter();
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
    headers: {
      ...request.headers,
      host: '127.0.0.1:8443'
    }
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
  '/api/stripe-webhook',
  express.raw({ type: 'application/json' }),
  asyncHandler(async (request, response) => {
    let event;
    try {
      event = stripe.webhooks.constructEvent(
        request.body,
        request.headers['stripe-signature'],
        stripeWebhookSecret
      );
    } catch (error) {
      console.warn('Rejected Stripe webhook with an invalid signature.');
      throw new HttpError(400, 'Invalid Stripe webhook signature.');
    }

    if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) {
      response.json({ received: true });
      return;
    }

    const session = event.data.object;
    if (session.mode !== 'payment' || session.payment_status !== 'paid') {
      response.json({ received: true });
      return;
    }

    const alreadyProcessed = db.prepare(`
      SELECT event_id, checkout_session_id, license_key, email, email_sent
      FROM processed_events
      WHERE event_id = ? OR checkout_session_id = ?
    `).get(event.id, session.id);

    let processed = alreadyProcessed;
    if (!processed) {
      const items = await stripe.checkout.sessions.listLineItems(session.id, { limit: 2 });
      if (items.data.length !== 1 || items.data[0].quantity !== 1) {
        throw new Error(`Checkout session ${session.id} must contain exactly one item`);
      }

      const priceId = typeof items.data[0].price === 'string'
        ? items.data[0].price
        : items.data[0].price?.id;
      const tier = stripePriceTiers.get(priceId);
      if (!tier) {
        throw new Error(`Checkout session ${session.id} used an unmapped Stripe Price ID`);
      }

      const email = normalizeEmail(session.customer_details?.email || session.customer_email);
      if (!email) {
        throw new Error(`Checkout session ${session.id} did not provide a valid customer email`);
      }

      const renewalReference = session.metadata?.license_ref;
      const now = new Date();
      const expiresAt = addDays(now, TIERS[tier].days).toISOString();
      const createdAt = now.toISOString();
      const transaction = db.transaction(() => {
        const duplicate = db.prepare(`
          SELECT event_id, checkout_session_id, license_key, email, email_sent
          FROM processed_events
          WHERE event_id = ? OR checkout_session_id = ?
        `).get(event.id, session.id);
        if (duplicate) {
          return duplicate;
        }

        let key;
        if (renewalReference) {
          key = findOwnedKeyByReference(email, renewalReference);
          if (!key) {
            throw new Error(`Renewal for checkout session ${session.id} does not match a license for its customer`);
          }

          const current = db.prepare(`
            SELECT expires_at FROM licenses
            WHERE "key" = ? AND lower(email) = ?
          `).get(key, email);
          const currentExpiry = current?.expires_at ? new Date(current.expires_at) : null;
          const start = currentExpiry && !Number.isNaN(currentExpiry.getTime()) && currentExpiry > now
            ? currentExpiry
            : now;
          db.prepare(`
            UPDATE licenses SET expires_at = ?, status = 'active'
            WHERE "key" = ? AND lower(email) = ?
          `).run(addDays(start, TIERS[tier].days).toISOString(), key, email);
        } else {
          key = generateLicenseKey();
          db.prepare(`
            INSERT INTO licenses (
              "key", hwid, status, expires_at, created_at, activated_at,
              last_seen_at, activation_count, note, email
            ) VALUES (?, NULL, 'active', ?, ?, NULL, NULL, 0, ?, ?)
          `).run(key, expiresAt, createdAt, 'Purchased via website', email);
        }

        db.prepare(`
          INSERT INTO processed_events (
            event_id, checkout_session_id, license_key, email, email_sent, created_at
          ) VALUES (?, ?, ?, ?, 0, ?)
        `).run(event.id, session.id, key, email, createdAt);

        return {
          event_id: event.id,
          checkout_session_id: session.id,
          license_key: key,
          email,
          email_sent: 0
        };
      });

      processed = transaction();
    }

    if (!processed.email_sent) {
      const email = licenseEmail(processed.license_key, Boolean(session.metadata?.license_ref));
      await sendEmail({ to: processed.email, ...email });
      db.prepare('UPDATE processed_events SET email_sent = 1 WHERE event_id = ?')
        .run(processed.event_id);
    }

    response.json({ received: true });
  })
);

app.use((request, response, next) => {
  if (request.path === '/api/activate' || request.path === '/api/check') {
    proxyLicenseRequest(request, response);
    return;
  }
  next();
});

app.use(express.json({ limit: '16kb' }));
app.use(cookieParser());

app.post('/api/checkout', (request, response, next) => {
  if (request.body?.licenseRef !== undefined) {
    authorize(request, response, next);
    return;
  }
  next();
}, asyncHandler(async (request, response) => {
  const tier = typeof request.body?.tier === 'string' ? request.body.tier : '';
  if (!Object.hasOwn(TIERS, tier)) {
    throw new HttpError(400, 'Choose a valid license duration.');
  }

  const licenseRef = request.body?.licenseRef;
  const checkoutOptions = {
    mode: 'payment',
    payment_method_types: ['card'],
    customer_creation: 'always',
    line_items: [{ price: process.env[TIERS[tier].priceEnv], quantity: 1 }],
    success_url: `${appUrl}/success`,
    cancel_url: `${appUrl}/checkout?tier=${encodeURIComponent(tier)}&cancelled=1`
  };

  if (licenseRef !== undefined) {
    if (typeof licenseRef !== 'string' ||
        !findOwnedKeyByReference(request.account.email, licenseRef)) {
      throw new HttpError(404, 'That license could not be found in your account.');
    }
    checkoutOptions.customer_email = request.account.email;
    checkoutOptions.metadata = { license_ref: licenseRef };
  }

  const session = await stripe.checkout.sessions.create(checkoutOptions);
  response.json({ url: session.url });
}));

app.post('/api/account/request-login', asyncHandler(async (request, response) => {
  const email = normalizeEmail(request.body?.email);
  const normalizedForLimit = email || 'invalid-address';
  const limits = checkLimits(
    limiter,
    'request-login',
    request.ip || request.socket.remoteAddress || 'unknown',
    normalizedForLimit,
    { ipMax: 10, emailMax: 3, windowMs: 60 * 60 * 1000 }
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
    { ipMax: 20, emailMax: 10, windowMs: 60 * 60 * 1000 }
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

const frontendBuild = resolve(websiteRoot, 'frontend/dist');
if (existsSync(frontendBuild)) {
  app.use(express.static(frontendBuild));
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

  if (error instanceof HttpError) {
    response.status(error.status).json({ error: error.message });
    return;
  }

  console.error('Website API request failed:', error);
  response.status(500).json({ error: 'The request could not be completed. Please try again.' });
});

app.listen(port, () => {
  console.log(`HooligansBot website backend listening on port ${port}`);
});
