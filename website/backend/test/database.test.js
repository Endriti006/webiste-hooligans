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
    CREATE TABLE processed_events (
      event_id TEXT PRIMARY KEY,
      checkout_session_id TEXT NOT NULL,
      license_key TEXT NOT NULL,
      email TEXT NOT NULL
    );
  `);
  db.close();
}

test('database migration adds payment metadata once without replacing the shared licenses table', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'hooligans-website-'));
  const filename = join(directory, 'licenses.db');
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  createPythonLicenseDatabase(filename);

  const firstOpen = openLicenseDatabase(filename);
  assert.deepEqual(
    firstOpen.pragma('table_info(licenses)').map((column) => column.name),
    ['key', 'hwid', 'status', 'expires_at', 'created_at', 'activated_at', 'last_seen_at', 'activation_count', 'note', 'email', 'payment_provider', 'provider_event_id']
  );
  firstOpen.prepare(`
    INSERT INTO licenses ("key", status, expires_at, created_at, email)
    VALUES (?, ?, ?, ?, ?)
  `).run('ABCDE-FGHIJ-KLMNO-PQRST', 'active', '2026-12-31T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'owner@example.com');
  firstOpen.close();

  const secondOpen = openLicenseDatabase(filename);
  assert.equal(secondOpen.pragma('table_info(licenses)').filter((column) => column.name === 'email').length, 1);
  assert.equal(secondOpen.pragma('table_info(licenses)').filter((column) => column.name === 'payment_provider').length, 1);
  assert.equal(secondOpen.pragma('table_info(licenses)').filter((column) => column.name === 'provider_event_id').length, 1);
  assert.equal(secondOpen.prepare('SELECT email FROM licenses WHERE "key" = ?').get('ABCDE-FGHIJ-KLMNO-PQRST').email, 'owner@example.com');
  assert.equal(secondOpen.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'processed_events'").get(), undefined);
  assert.equal(secondOpen.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'processed_payments'").get().name, 'processed_payments');
  assert.equal(
    secondOpen.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'licenses'").get().name,
    'licenses'
  );
  secondOpen.close();
});

test('database refuses a SQLite file without the existing Python licenses schema', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'hooligans-website-invalid-'));
  const filename = join(directory, 'licenses.db');
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = new Database(filename);
  db.exec('CREATE TABLE unrelated (value TEXT)');
  db.close();

  assert.throws(() => openLicenseDatabase(filename), /missing expected columns/);
});
