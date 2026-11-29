import Database from 'better-sqlite3';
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
