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

      db.exec(`
        CREATE TABLE IF NOT EXISTS login_codes (
          email TEXT PRIMARY KEY,
          code_hash TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS processed_payments (
          payment_provider TEXT NOT NULL CHECK (payment_provider IN ('paddle', 'paypal')),
          provider_event_id TEXT NOT NULL,
          license_key TEXT NOT NULL,
          email TEXT NOT NULL,
          is_renewal INTEGER NOT NULL DEFAULT 0,
          email_sent INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          PRIMARY KEY (payment_provider, provider_event_id)
        );

        CREATE TABLE IF NOT EXISTS hwid_resets (
          license_key TEXT PRIMARY KEY,
          reset_at TEXT NOT NULL
        );
      `);
      db.exec('DROP TABLE IF EXISTS processed_events');
    });
    migrate.immediate();
    db.pragma('journal_mode = WAL');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
