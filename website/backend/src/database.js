import Database from 'better-sqlite3';
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const REQUIRED_LICENSE_COLUMNS = [
  'key',
  'hwid',
  'status',
  'expires_at',
  'created_at',
  'activated_at',
  'last_seen_at',
  'activation_count',
  'note'
];

export function generateReferralCode(db) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  for (;;) {
    const code = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
    if (!db.prepare('SELECT 1 FROM users WHERE referral_code = ?').get(code)) return code;
  }
}

export function openLicenseDatabase(databasePath) {
  const filename = resolve(databasePath);
  if (!existsSync(filename)) {
    throw new Error(
      `License database not found at ${filename}. Start the existing Python license server once and point LICENSE_DB_PATH at its licenses.db.`
    );
  }

  const db = new Database(filename);
  db.pragma('busy_timeout = 5000');
  try {
    const migrate = db.transaction(() => {
      const columns = new Set(db.pragma('table_info(licenses)').map((column) => column.name));
      const missingColumns = REQUIRED_LICENSE_COLUMNS.filter((column) => !columns.has(column));
      if (missingColumns.length > 0) {
        throw new Error(
          `The licenses table is missing expected columns: ${missingColumns.join(', ')}. ` +
          'The website backend requires the existing server/app.py license schema; it will not create or replace that table.'
        );
      }

      if (!columns.has('email')) {
        db.exec('ALTER TABLE licenses ADD COLUMN email TEXT');
      }
      if (!columns.has('payment_provider')) {
        db.exec('ALTER TABLE licenses ADD COLUMN payment_provider TEXT');
      }
      if (!columns.has('provider_event_id')) {
        db.exec('ALTER TABLE licenses ADD COLUMN provider_event_id TEXT');
      }
      if (!columns.has('blocked_attempts')) {
        db.exec('ALTER TABLE licenses ADD COLUMN blocked_attempts INTEGER NOT NULL DEFAULT 0');
      }
      if (!columns.has('last_blocked_hwid')) {
        db.exec('ALTER TABLE licenses ADD COLUMN last_blocked_hwid TEXT');
      }
      if (!columns.has('last_blocked_at')) {
        db.exec('ALTER TABLE licenses ADD COLUMN last_blocked_at TEXT');
      }
      if (!columns.has('plan')) {
        db.exec("ALTER TABLE licenses ADD COLUMN plan TEXT NOT NULL DEFAULT 'paid'");
      }

      db.exec(`
        CREATE TABLE IF NOT EXISTS users (
          email TEXT PRIMARY KEY,
          canonical_email TEXT NOT NULL,
          trial_claimed INTEGER NOT NULL DEFAULT 0,
          trial_email_sent INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS users_canonical_email ON users(canonical_email);

        CREATE TABLE IF NOT EXISTS trials (
          canonical_email TEXT PRIMARY KEY,
          license_key TEXT NOT NULL UNIQUE,
          claimed_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS trial_devices (
          device_id TEXT PRIMARY KEY,
          license_key TEXT NOT NULL,
          claimed_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS trial_devices_license_key ON trial_devices(license_key);

        CREATE TABLE IF NOT EXISTS login_codes (
          email TEXT PRIMARY KEY,
          code_hash TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS processed_payments (
          payment_provider TEXT NOT NULL,
          provider_event_id TEXT NOT NULL,
          license_key TEXT NOT NULL,
          email TEXT NOT NULL,
          is_renewal INTEGER NOT NULL DEFAULT 0,
          email_sent INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          order_id TEXT,
          amount REAL,
          currency TEXT,
          PRIMARY KEY (payment_provider, provider_event_id)
        );

        CREATE TABLE IF NOT EXISTS hwid_resets (
          license_key TEXT PRIMARY KEY,
          reset_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS checkout_orders (
          order_id TEXT PRIMARY KEY,
          email TEXT NOT NULL,
          tier TEXT NOT NULL,
          expected_amount_eur REAL NOT NULL,
          currency TEXT NOT NULL DEFAULT 'eur',
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'finished', 'amount_mismatch')),
          provider_status TEXT NOT NULL DEFAULT 'created',
          payment_id TEXT UNIQUE,
          license_key TEXT,
          email_status TEXT NOT NULL DEFAULT 'unsent'
            CHECK (email_status IN ('unsent', 'sending', 'sent', 'failed')),
          email_locked_until INTEGER,
          email_sent_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);

      const userColumns = new Set(db.pragma('table_info(users)').map((column) => column.name));
      if (!userColumns.has('referral_code')) {
        db.exec('ALTER TABLE users ADD COLUMN referral_code TEXT');
      }
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_referral_code ON users(referral_code)');
      const missingCodes = db.prepare('SELECT email FROM users WHERE referral_code IS NULL').all();
      const updateCode = db.prepare('UPDATE users SET referral_code = ? WHERE email = ?');
      for (const user of missingCodes) updateCode.run(generateReferralCode(db), user.email);
      const checkoutColumns = new Set(db.pragma('table_info(checkout_orders)').map((column) => column.name));
      if (!checkoutColumns.has('referral_code')) {
        db.exec('ALTER TABLE checkout_orders ADD COLUMN referral_code TEXT');
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS referrals (
          id INTEGER PRIMARY KEY,
          referrer_user_id TEXT NOT NULL REFERENCES users(email),
          referred_canonical_email TEXT NOT NULL UNIQUE,
          order_id TEXT NOT NULL UNIQUE,
          plan TEXT NOT NULL,
          created_at TEXT NOT NULL,
          rewarded_at TEXT
        );
        CREATE INDEX IF NOT EXISTS referrals_referrer_pending
          ON referrals(referrer_user_id, rewarded_at, created_at, id);
        CREATE TABLE IF NOT EXISTS referral_rewards (
          id INTEGER PRIMARY KEY,
          referrer_user_id TEXT NOT NULL REFERENCES users(email),
          license_key TEXT NOT NULL,
          days_added INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          order_id TEXT NOT NULL UNIQUE,
          new_license INTEGER NOT NULL,
          email_status TEXT NOT NULL DEFAULT 'pending',
          email_locked_until INTEGER,
          email_sent_at TEXT
        );
      `);

      const processedPaymentsSchema = db.prepare(`
        SELECT sql FROM sqlite_master
        WHERE type = 'table' AND name = 'processed_payments'
      `).get()?.sql || '';
      if (/CHECK\s*\(\s*payment_provider\s+IN/i.test(processedPaymentsSchema)) {
        db.exec(`
          CREATE TABLE processed_payments_provider_migration (
            payment_provider TEXT NOT NULL,
            provider_event_id TEXT NOT NULL,
            license_key TEXT NOT NULL,
            email TEXT NOT NULL,
            is_renewal INTEGER NOT NULL DEFAULT 0,
            email_sent INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            order_id TEXT,
            amount REAL,
            currency TEXT,
            PRIMARY KEY (payment_provider, provider_event_id)
          );
          INSERT INTO processed_payments_provider_migration (
            payment_provider, provider_event_id, license_key, email,
            is_renewal, email_sent, created_at
          )
          SELECT payment_provider, provider_event_id, license_key, email,
            is_renewal, email_sent, created_at
          FROM processed_payments;
          DROP TABLE processed_payments;
          ALTER TABLE processed_payments_provider_migration RENAME TO processed_payments;
        `);
      }

      const processedPaymentColumns = new Set(
        db.pragma('table_info(processed_payments)').map((column) => column.name)
      );
      if (!processedPaymentColumns.has('order_id')) {
        db.exec('ALTER TABLE processed_payments ADD COLUMN order_id TEXT');
      }
      if (!processedPaymentColumns.has('amount')) {
        db.exec('ALTER TABLE processed_payments ADD COLUMN amount REAL');
      }
      if (!processedPaymentColumns.has('currency')) {
        db.exec('ALTER TABLE processed_payments ADD COLUMN currency TEXT');
      }
    });
    migrate.immediate();
    db.pragma('journal_mode = WAL');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
