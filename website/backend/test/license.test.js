import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { addDays, generateLicenseKey, licenseReference, normalizeContactEmail, normalizeEmail, referencesMatch, TIERS } from '../src/license.js';
import { InMemoryRateLimiter } from '../src/rate-limit.js';

test('license keys use four groups of five uppercase letters and digits', () => {
  for (let count = 0; count < 100; count += 1) {
    const key = generateLicenseKey();
    assert.match(key, /^[A-Z0-9]{5}(?:-[A-Z0-9]{5}){3}$/);
  }
});

test('license tiers preserve their supported durations', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(TIERS).map(([tier, config]) => [tier, config.days])),
    { '1m': 30, '6m': 180, '9m': 270, '12m': 365 }
  );
});

test('license references are stable and do not compare equal for a different key', () => {
  const reference = licenseReference('ABCDE-FGHIJ-KLMNO-PQRST', 'a'.repeat(32));
  assert.equal(referencesMatch(reference, reference), true);
  assert.equal(referencesMatch(reference, licenseReference('ABCDE-FGHIJ-KLMNO-QRSTU', 'a'.repeat(32))), false);
  assert.equal(referencesMatch(reference, 'invalid'), false);
});

test('date extension adds whole days and email normalization is predictable', () => {
  assert.equal(addDays(new Date('2026-01-01T00:00:00.000Z'), 3).toISOString(), '2026-01-04T00:00:00.000Z');
  assert.equal(normalizeEmail('  Customer@Example.com  '), 'customer@example.com');
  assert.equal(normalizeEmail('First.Last+tag@googlemail.com'), 'firstlast@gmail.com');
  assert.equal(normalizeEmail('first.last+tag@example.com'), 'first.last@example.com');
  assert.equal(normalizeContactEmail('First.Last+tag@googlemail.com'), 'first.last+tag@googlemail.com');
  assert.equal(normalizeEmail('+tag@gmail.com'), null);
  assert.equal(normalizeEmail('invalid address'), null);
});

test('in-memory rate limiter blocks requests after its configured allowance', () => {
  const limiter = new InMemoryRateLimiter();
  assert.equal(limiter.consume('email:user', 2, 1000, 100).allowed, true);
  assert.equal(limiter.consume('email:user', 2, 1000, 200).allowed, true);
  assert.deepEqual(limiter.consume('email:user', 2, 1000, 300), {
    allowed: false,
    retryAfterSeconds: 1
  });
});

test('verified accounts get one trial per canonical email and only active licenses can download', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'nordicui-trial-'));
  const filename = join(directory, 'licenses.db');
  const initialDb = new Database(filename);
  initialDb.exec(`
    CREATE TABLE licenses (
      "key" TEXT PRIMARY KEY, hwid TEXT, status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT NOT NULL, created_at TEXT NOT NULL, activated_at TEXT,
      last_seen_at TEXT, activation_count INTEGER NOT NULL DEFAULT 0, note TEXT
    )
  `);
  initialDb.close();

  const mail = new Map();
  const mailer = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const message = JSON.parse(body);
    mail.set(message.to, message);
    response.writeHead(200).end();
  });
  await new Promise((resolve) => mailer.listen(0, '127.0.0.1', resolve));
  const reservation = createServer();
  await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));

  const environment = {
    PORT: String(port),
    LICENSE_DB_PATH: filename,
    JWT_SECRET: 'test-secret-'.repeat(4),
    NODE_ENV: 'test',
    APP_URL: 'http://localhost:5173',
    FRONTEND_URL: 'http://localhost:5173',
    PUBLIC_BASE_URL: 'http://localhost:3000',
    BACKEND_URL: 'http://localhost:3000',
    GMAIL_WEBHOOK_URL: `http://127.0.0.1:${mailer.address().port}/`,
    SMTP_USER: '',
    SMTP_PASS: '',
    RESEND_API_KEY: '',
    EMAIL_FROM: ''
  };
  const previous = Object.fromEntries(Object.keys(environment).map((name) => [name, process.env[name]]));
  Object.assign(process.env, environment);
  let server;
  let db;
  context.after(async () => {
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (db) db.close();
    await new Promise((resolve, reject) => mailer.close((error) => error ? reject(error) : resolve()));
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  ({ server } = await import('../src/server.js'));
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  db = new Database(filename);

  const url = `http://127.0.0.1:${port}`;
  async function post(path, body, cookie) {
    return fetch(`${url}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body)
    });
  }
  async function signup(email, checkUnverified = false) {
    assert.equal((await post('/api/account/request-login', { email })).status, 202);
    const code = mail.get(email)?.text.match(/\b\d{6}\b/)?.[0];
    assert.ok(code);
    if (checkUnverified) {
      assert.equal(db.prepare('SELECT count(*) AS count FROM trials').get().count, 0);
      const wrongCode = code === '000000' ? '000001' : '000000';
      assert.equal((await post('/api/account/login', { email, code: wrongCode })).status, 401);
      assert.equal(db.prepare('SELECT count(*) AS count FROM trials').get().count, 0);
    }
    const response = await post('/api/account/login', { email, code });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).trialEmailDeliveryFailed, false);
    return response.headers.get('set-cookie').split(';', 1)[0];
  }

  const firstEmail = 'first.last+one@gmail.com';
  const cookie = await signup(firstEmail, true);
  const licensesResponse = await fetch(`${url}/api/account/licenses`, { headers: { cookie } });
  assert.equal(licensesResponse.headers.get('cache-control'), 'no-store');
  const first = await licensesResponse.json();
  const referralResponse = await fetch(`${url}/api/account/referrals`, { headers: { cookie } });
  assert.equal(referralResponse.status, 200);
  const referral = await referralResponse.json();
  assert.match(referral.referralCode, /^[A-Z0-9]{8}$/);
  assert.equal(referral.referralUrl, `https://nordicui.netlify.app/?ref=${referral.referralCode}`);
  assert.equal(referral.totalPaidReferrals, 0);
  assert.equal(referral.progressToNextReward, 0);
  assert.equal(referral.rewardsEarned, 0);
  assert.equal((await fetch(`${url}/api/account/referrals`)).status, 401);
  const addReferral = db.prepare(`
    INSERT INTO referrals (referrer_user_id, referred_canonical_email, order_id, plan, created_at, rewarded_at)
    VALUES (?, ?, ?, '1m', ?, ?)
  `);
  for (let i = 1; i <= 4; i += 1) {
    addReferral.run(firstEmail, `buyer${i}@example.com`, `order${i}`, new Date().toISOString(), i < 4 ? new Date().toISOString() : null);
  }
  db.prepare(`
    INSERT INTO referral_rewards (referrer_user_id, license_key, days_added, created_at, order_id, new_license)
    VALUES (?, ?, 30, ?, 'order3', 1)
  `).run(firstEmail, first.licenses[0].key, new Date().toISOString());
  const progress = await (await fetch(`${url}/api/account/referrals`, { headers: { cookie } })).json();
  assert.equal(progress.totalPaidReferrals, 4);
  assert.equal(progress.progressToNextReward, 1);
  assert.equal(progress.rewardsEarned, 1);
  assert.equal(first.licenses.length, 1);
  assert.equal(first.licenses[0].plan, 'trial');
  assert.ok(first.licenses[0].key);
  assert.ok(mail.get(firstEmail).text.includes(first.licenses[0].key));
  assert.equal(Date.parse(first.licenses[0].expiresAt) - Date.parse(first.licenses[0].createdAt), 72 * 60 * 60 * 1000);
  assert.equal(db.prepare('SELECT trial_claimed FROM users WHERE email = ?').get(firstEmail).trial_claimed, 1);

  const reset = await post('/api/account/reset-hwid', { licenseRef: first.licenses[0].licenseRef }, cookie);
  assert.equal(reset.status, 403);
  assert.equal((await reset.json()).error, 'Device reset is only available on paid plans.');
  const download = await fetch(`${url}/api/account/download`, { headers: { cookie } });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /setup\.exe/);
  await download.body.cancel();
  assert.equal((await fetch(`${url}/api/account/download`)).status, 401);

  const duplicate = await signup('firstlast+two@googlemail.com');
  const duplicateLicenses = await (await fetch(`${url}/api/account/licenses`, { headers: { cookie: duplicate } })).json();
  assert.equal(duplicateLicenses.licenses.length, 0);
  assert.equal(db.prepare('SELECT count(*) AS count FROM trials').get().count, 1);

  db.prepare('UPDATE licenses SET expires_at = ? WHERE plan = ?')
    .run(new Date(Date.now() - 1000).toISOString(), 'trial');
  assert.equal((await fetch(`${url}/api/account/download`, { headers: { cookie } })).status, 403);

  db.prepare(`
    INSERT INTO licenses ("key", status, expires_at, created_at, email)
    VALUES (?, 'active', ?, ?, ?)
  `).run(generateLicenseKey(), new Date(Date.now() + 86400000).toISOString(), new Date().toISOString(), 'paid.user@gmail.com');
  const existing = await signup('paiduser+signup@gmail.com');
  const existingLicenses = await (await fetch(`${url}/api/account/licenses`, { headers: { cookie: existing } })).json();
  assert.equal(existingLicenses.licenses.length, 0);
  assert.equal(db.prepare('SELECT count(*) AS count FROM trials').get().count, 1);
  const paid = await signup('paid.user@gmail.com');
  const paidDownload = await fetch(`${url}/api/account/download`, { headers: { cookie: paid } });
  assert.equal(paidDownload.status, 200);
  await paidDownload.body.cancel();
  db.prepare("UPDATE licenses SET status = 'suspicious' WHERE email = ?").run('paid.user@gmail.com');
  const suspiciousDownload = await fetch(`${url}/api/account/download`, { headers: { cookie: paid } });
  assert.equal(suspiciousDownload.status, 200);
  await suspiciousDownload.body.cancel();
});
