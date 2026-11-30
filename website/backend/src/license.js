import { randomInt, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { productConfig } from './productConfig.js';
import { generateReferralCode } from './database.js';

export const TIERS = Object.freeze(
  Object.fromEntries(
    productConfig.plans.map((plan) => [
      plan.licenseTier,
      Object.freeze({ days: plan.days, title: plan.title })
    ])
  )
);

const KEY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

export function generateLicenseKey() {
  const characters = Array.from(
    { length: 20 },
    () => KEY_ALPHABET[randomInt(KEY_ALPHABET.length)]
  );

  return [0, 5, 10, 15]
    .map((start) => characters.slice(start, start + 5).join(''))
    .join('-');
}

export function addDays(date, days) {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

export function createTestLicense(db, { days = 1, note = 'admin-1day-test' } = {}) {
  if (!Number.isInteger(days) || days < 1) {
    throw new TypeError('days must be a positive integer');
  }
  if (typeof note !== 'string' || note.length > 120) {
    throw new TypeError('note must be a string of at most 120 characters');
  }

  const cappedDays = Math.min(days, 365);
  const now = new Date();
  const expiresAt = addDays(now, cappedDays).toISOString();
  const licenseKey = generateLicenseKey();
  db.prepare(`
    INSERT INTO licenses ("key", status, expires_at, created_at, note)
    VALUES (?, 'active', ?, ?, ?)
  `).run(licenseKey, expiresAt, now.toISOString(), note);

  return { licenseKey, expiresAt, days: cappedDays, note };
}

export function adminSecretsMatch(configured, candidate) {
  if (typeof configured !== 'string' || !configured || typeof candidate !== 'string') {
    return false;
  }

  const configuredHash = createHash('sha256').update(configured).digest();
  const candidateHash = createHash('sha256').update(candidate).digest();
  return timingSafeEqual(configuredHash, candidateHash);
}

export function createAdminTestKeyHandler({ db, limiter, getAdminSecret = () => process.env.ADMIN_SECRET }) {
  return function createAdminTestKey(request, response) {
    const ip = request.ip || request.socket?.remoteAddress || 'unknown';
    const limits = limiter.consume(
      `admin-test-key:ip:${ip}`,
      10,
      15 * 60 * 1000
    );
    if (!limits.allowed) {
      response.set('Retry-After', String(limits.retryAfterSeconds));
      response.status(429).json({ error: 'Too many key requests. Please try again later.' });
      return;
    }

    const suppliedSecret = request.get('x-admin-secret') || request.body?.secret;
    if (!adminSecretsMatch(getAdminSecret(), suppliedSecret)) {
      response.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const requestedDays = request.body?.days === undefined ? 1 : request.body.days;
    const note = request.body?.note === undefined ? 'admin-1day-test' : request.body.note;
    try {
      if (!Number.isInteger(requestedDays) || requestedDays < 1) {
        response.status(400).json({ error: 'days must be a positive integer.' });
        return;
      }
      if (typeof note !== 'string' || note.length > 120) {
        response.status(400).json({ error: 'note must be a string of at most 120 characters.' });
        return;
      }

      response.status(201).json(createTestLicense(db, {
        days: requestedDays,
        note
      }));
    } catch (error) {
      console.error('Admin test license creation failed:', error);
      response.status(500).json({ error: 'The test license could not be created.' });
    }
  };
}

export function licenseReference(key, secret) {
  return createHmac('sha256', secret).update(`license:${key}`).digest('hex');
}

export function referencesMatch(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) {
    return false;
  }

  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

export function normalizeContactEmail(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return null;
  }

  return email;
}

export function normalizeEmail(value) {
  const email = normalizeContactEmail(value);
  if (!email) return null;

  let [local, domain] = email.split('@');
  local = local.split('+', 1)[0];
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  return local ? `${local}@${domain}` : null;
}

export function createVerifiedAccount(db, email, now = new Date()) {
  const canonicalEmail = normalizeEmail(email);
  if (!canonicalEmail || normalizeContactEmail(email) !== email) {
    throw new TypeError('A valid normalized contact email is required.');
  }

  return db.transaction(() => {
    const createdAt = now.toISOString();
    const created = db.prepare(`
      INSERT INTO users (email, canonical_email, created_at, referral_code)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(email) DO NOTHING
    `).run(email, canonicalEmail, createdAt, generateReferralCode(db));
    if (!created.changes) return null;

    const claimed = db.prepare('SELECT 1 FROM trials WHERE canonical_email = ?').get(canonicalEmail);
    if (claimed) return null;
    const existing = db.prepare('SELECT email FROM licenses WHERE email IS NOT NULL').all();
    if (existing.some((row) => normalizeEmail(row.email) === canonicalEmail)) {
      return null;
    }

    const licenseKey = generateLicenseKey();
    const expiresAt = addDays(now, 3).toISOString();
    db.prepare(`
      INSERT INTO licenses ("key", status, expires_at, created_at, email, plan)
      VALUES (?, 'active', ?, ?, ?, 'trial')
    `).run(licenseKey, expiresAt, createdAt, email);
    db.prepare(`
      INSERT INTO trials (canonical_email, license_key, claimed_at)
      VALUES (?, ?, ?)
    `).run(canonicalEmail, licenseKey, createdAt);
    db.prepare('UPDATE users SET trial_claimed = 1 WHERE email = ?').run(email);
    return { licenseKey, expiresAt };
  }).immediate();
}
