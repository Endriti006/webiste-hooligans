import { randomUUID } from 'node:crypto';
import { addDays, adminSecretsMatch, generateLicenseKey, normalizeEmail } from './license.js';
import { createAdminTestCheckoutProof } from './admin-test-checkout.js';

export class AdminError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requestIp(request) {
  return request.ip || request.socket?.remoteAddress || 'unknown';
}

function allowRequest(limiter, request, scope, maximum) {
  const result = limiter.consume(`${scope}:${requestIp(request)}`, maximum, 15 * 60 * 1000);
  if (!result.allowed) {
    throw new AdminError(429, 'Too many admin requests. Please try again later.');
  }
}

export function createAdminHandlers({ db, limiter, paddle, getAdminSecret = () => process.env.ADMIN_SECRET }) {
  function authorize(request, response, next) {
    allowRequest(limiter, request, 'admin-api', 60);
    if (!adminSecretsMatch(getAdminSecret(), request.get('x-admin-secret'))) {
      response.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    next();
  }

  return {
    async login(request, response) {
      allowRequest(limiter, request, 'admin-login', 10);
      if (!adminSecretsMatch(getAdminSecret(), request.body?.secret)) {
        response.status(401).json({ error: 'Invalid admin secret.' });
        return;
      }
      response.json({ authenticated: true });
    },

    authorize,

    createLicense(request, response) {
      const { days, note = '', email: rawEmail = '' } = request.body || {};
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        throw new AdminError(400, 'Duration must be between 1 and 3650 days.');
      }
      if (typeof note !== 'string' || note.length > 120) {
        throw new AdminError(400, 'Note must be 120 characters or fewer.');
      }
      if (typeof rawEmail !== 'string' || rawEmail.length > 254) {
        throw new AdminError(400, 'Enter a valid email address.');
      }
      const email = rawEmail.trim() ? normalizeEmail(rawEmail) : null;
      if (rawEmail.trim() && !email) {
        throw new AdminError(400, 'Enter a valid email address.');
      }

      const createdAt = new Date();
      const expiresAt = addDays(createdAt, days).toISOString();
      const licenseKey = generateLicenseKey();
      db.prepare(`
        INSERT INTO licenses ("key", status, expires_at, created_at, note, email)
        VALUES (?, 'active', ?, ?, ?, ?)
      `).run(licenseKey, expiresAt, createdAt.toISOString(), note.trim(), email);

      response.status(201).json({
        licenseKey,
        expiresAt,
        days,
        note: note.trim(),
        email
      });
    },

    listLicenses(request, response) {
      const licenses = db.prepare(`
        SELECT "key", email, hwid, status, expires_at, created_at,
          activation_count, note, blocked_attempts, last_blocked_hwid, last_blocked_at
        FROM licenses
        ORDER BY created_at DESC
        LIMIT 200
      `).all();
      response.json({ licenses });
    },

    resetHwid(request, response) {
      const key = request.params.key;
      if (typeof key !== 'string' || !/^[A-Z0-9]{5}(?:-[A-Z0-9]{5}){3}$/.test(key)) {
        throw new AdminError(400, 'Enter a valid license key.');
      }
      const result = db.prepare(`
        UPDATE licenses SET hwid = NULL, activated_at = NULL
        WHERE "key" = ?
      `).run(key);
      if (result.changes !== 1) {
        throw new AdminError(404, 'License key not found.');
      }
      response.json({ reset: true });
    },

    async createTestCheckout(request, response) {
      if (!paddle) {
        throw new AdminError(503, 'Paddle checkout is not configured.');
      }
      const email = normalizeEmail(request.body?.email);
      if (!email) {
        throw new AdminError(400, 'Enter a valid email address for the checkout.');
      }

      const nonce = randomUUID();
      let transaction;
      try {
        transaction = await paddle.transactions.create({
          items: [{
            quantity: 1,
            price: {
              name: 'HooligansBot admin checkout test',
              description: 'One-time €1.00 payment to test checkout and license email delivery.',
              product: {
                name: 'HooligansBot admin checkout test',
                description: 'One-time €1.00 payment to test checkout and license email delivery.',
                taxCategory: 'software-programming-services'
              },
              unitPrice: { amount: '100', currencyCode: 'EUR' },
              taxMode: 'internal'
            }
          }],
          currencyCode: 'EUR',
          collectionMode: 'automatic',
          customData: {
            admin_test_checkout: {
              nonce,
              proof: createAdminTestCheckoutProof(nonce, getAdminSecret())
            }
          }
        });
      } catch (error) {
        console.error('Admin Paddle test transaction creation failed:', error);
        throw new AdminError(502, 'Paddle could not create the €1.00 test transaction.');
      }

      if (typeof transaction?.id !== 'string' || !/^txn_[a-z0-9]{20,35}$/i.test(transaction.id)) {
        throw new AdminError(502, 'Paddle returned an invalid test transaction.');
      }
      response.status(201).json({
        transactionId: transaction.id,
        email,
        environment: process.env.PADDLE_ENV?.trim().toLowerCase() || 'unknown'
      });
    }
  };
}
