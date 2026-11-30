import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLicenseDatabase } from '../src/database.js';

function createPythonLicenseDatabase(filename) {
  const db = new Database(filename);
  db.exec(`
    CREATE TABLE licenses (
      "key" TEXT PRIMARY KEY,
      hwid TEXT,
      status TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      activated_at TEXT,
      last_seen_at TEXT,
      activation_count INTEGER NOT NULL DEFAULT 0,
      note TEXT
    );
    INSERT INTO licenses ("key", hwid, status, expires_at, created_at, note)
    VALUES ('ABCDE-FGHIJ-KLMNO-PQRST', 'PC-A', 'active', '2026-12-31T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'legacy customer');
    CREATE TABLE processed_events (
      event_id TEXT PRIMARY KEY,
      checkout_session_id TEXT NOT NULL,
      license_key TEXT NOT NULL,
      email TEXT NOT NULL
    );
    INSERT INTO processed_events (event_id, checkout_session_id, license_key, email)
    VALUES ('legacy-event', 'legacy-session', 'ABCDE-FGHIJ-KLMNO-PQRST', 'owner@example.com');
    CREATE TABLE processed_payments (
      payment_provider TEXT NOT NULL CHECK (payment_provider IN ('paddle', 'paypal')),
      provider_event_id TEXT NOT NULL,
      license_key TEXT NOT NULL,
      email TEXT NOT NULL,
      is_renewal INTEGER NOT NULL DEFAULT 0,
      email_sent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      PRIMARY KEY (payment_provider, provider_event_id)
    );
    INSERT INTO processed_payments (
      payment_provider, provider_event_id, license_key, email, created_at
    ) VALUES ('paddle', 'legacy-payment', 'ABCDE-FGHIJ-KLMNO-PQRST', 'owner@example.com', '2026-01-01T00:00:00.000Z');
  `);
  db.close();
}

test('database migration adds payment metadata once without replacing the shared licenses table', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'nordicui-website-'));
  const filename = join(directory, 'licenses.db');
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  createPythonLicenseDatabase(filename);

  const firstOpen = openLicenseDatabase(filename);
  assert.deepEqual(
    firstOpen.pragma('table_info(licenses)').map((column) => column.name),
    [
      'key', 'hwid', 'status', 'expires_at', 'created_at', 'activated_at',
      'last_seen_at', 'activation_count', 'note', 'email', 'payment_provider',
      'provider_event_id', 'blocked_attempts', 'last_blocked_hwid', 'last_blocked_at', 'plan'
    ]
  );
  const licenseColumns = Object.fromEntries(
    firstOpen.pragma('table_info(licenses)').map((column) => [column.name, column])
  );
  for (const name of ['email', 'payment_provider', 'provider_event_id', 'last_blocked_hwid', 'last_blocked_at']) {
    assert.equal(licenseColumns[name].type, 'TEXT');
    assert.equal(licenseColumns[name].notnull, 0);
  }
  assert.equal(licenseColumns.blocked_attempts.type, 'INTEGER');
  assert.equal(licenseColumns.blocked_attempts.notnull, 1);
  assert.equal(licenseColumns.blocked_attempts.dflt_value, '0');
  firstOpen.prepare(`
    INSERT INTO licenses ("key", status, expires_at, created_at, email)
    VALUES (?, ?, ?, ?, ?)
  `).run('FGHIJ-KLMNO-PQRSTU-VWXYZ', 'active', '2026-12-31T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'owner@example.com');
  firstOpen.close();

  const secondOpen = openLicenseDatabase(filename);
  assert.equal(secondOpen.pragma('table_info(licenses)').filter((column) => column.name === 'email').length, 1);
  assert.equal(secondOpen.pragma('table_info(licenses)').filter((column) => column.name === 'payment_provider').length, 1);
  assert.equal(secondOpen.pragma('table_info(licenses)').filter((column) => column.name === 'provider_event_id').length, 1);
  const legacyLicense = secondOpen.prepare('SELECT hwid, status, note, blocked_attempts FROM licenses WHERE "key" = ?').get('ABCDE-FGHIJ-KLMNO-PQRST');
  assert.deepEqual(legacyLicense, { hwid: 'PC-A', status: 'active', note: 'legacy customer', blocked_attempts: 0 });
  assert.equal(secondOpen.prepare('SELECT email FROM licenses WHERE "key" = ?').get('FGHIJ-KLMNO-PQRSTU-VWXYZ').email, 'owner@example.com');
  assert.deepEqual(
    secondOpen.prepare('SELECT event_id, checkout_session_id, license_key, email FROM processed_events').get(),
    {
      event_id: 'legacy-event',
      checkout_session_id: 'legacy-session',
      license_key: 'ABCDE-FGHIJ-KLMNO-PQRST',
      email: 'owner@example.com'
    }
  );
  assert.equal(secondOpen.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'processed_payments'").get().name, 'processed_payments');
  assert.deepEqual(
    secondOpen.prepare('SELECT payment_provider, provider_event_id FROM processed_payments').get(),
    { payment_provider: 'paddle', provider_event_id: 'legacy-payment' }
  );
  secondOpen.prepare(`
    INSERT INTO processed_payments (
      payment_provider, provider_event_id, license_key, email, created_at
    ) VALUES ('paysera', 'new-payment', 'ABCDE-FGHIJ-KLMNO-PQRST', 'owner@example.com', '2026-01-02T00:00:00.000Z')
  `).run();
  assert.equal(
    secondOpen.prepare('SELECT payment_provider FROM processed_payments WHERE provider_event_id = ?')
      .get('new-payment').payment_provider,
    'paysera'
  );
  const checkoutColumns = Object.fromEntries(
    secondOpen.pragma('table_info(checkout_orders)').map((column) => [column.name, column])
  );
  assert.deepEqual(Object.keys(checkoutColumns), [
    'order_id', 'email', 'tier', 'expected_amount_eur', 'currency', 'status',
    'provider_status', 'payment_id', 'license_key', 'email_status',
    'email_locked_until', 'email_sent_at', 'created_at', 'updated_at', 'referral_code'
  ]);
  assert.equal(checkoutColumns.order_id.pk, 1);
  assert.equal(
    secondOpen.prepare("SELECT sql FROM sqlite_master WHERE name = 'processed_payments'").get().sql.includes('payment_provider TEXT NOT NULL CHECK'),
    false
  );
  assert.equal(
    secondOpen.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'licenses'").get().name,
    'licenses'
  );
  secondOpen.close();
});

test('database refuses a SQLite file without the existing Python licenses schema', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'nordicui-website-invalid-'));
  const filename = join(directory, 'licenses.db');
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = new Database(filename);
  db.exec('CREATE TABLE unrelated (value TEXT)');
  db.close();

  assert.throws(() => openLicenseDatabase(filename), /missing expected columns/);
});

test('existing user referral codes are backfilled once and remain unique', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'nordicui-referral-migration-'));
  const filename = join(directory, 'licenses.db');
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  createPythonLicenseDatabase(filename);
  const db = openLicenseDatabase(filename);
  db.prepare('INSERT INTO users (email, canonical_email, created_at) VALUES (?, ?, ?)')
    .run('one@example.com', 'one@example.com', '2026-01-01T00:00:00.000Z');
  db.prepare('INSERT INTO users (email, canonical_email, created_at) VALUES (?, ?, ?)')
    .run('two@example.com', 'two@example.com', '2026-01-01T00:00:00.000Z');
  db.close();
  const migrated = openLicenseDatabase(filename);
  const users = migrated.prepare('SELECT email, referral_code FROM users ORDER BY email').all();
  assert.match(users[0].referral_code, /^[A-Z0-9]{8}$/);
  assert.match(users[1].referral_code, /^[A-Z0-9]{8}$/);
  assert.notEqual(users[0].referral_code, users[1].referral_code);
  migrated.close();
  const reopened = openLicenseDatabase(filename);
  assert.deepEqual(reopened.prepare('SELECT email, referral_code FROM users ORDER BY email').all(), users);
  reopened.close();
});
