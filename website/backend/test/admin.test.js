import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAdminTestKeyHandler } from '../src/license.js';
import { createAdminHandlers } from '../src/admin.js';
import { openLicenseDatabase } from '../src/database.js';
import { InMemoryRateLimiter } from '../src/rate-limit.js';

async function adminFixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'nordicui-admin-'));
  const filename = join(directory, 'licenses.db');
  const initialDb = new Database(filename);
  initialDb.exec(`
    CREATE TABLE licenses (
      "key" TEXT PRIMARY KEY,
      hwid TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      activated_at TEXT,
      last_seen_at TEXT,
      activation_count INTEGER NOT NULL DEFAULT 0,
      note TEXT
    );
  `);
  initialDb.close();

  const db = openLicenseDatabase(filename);
  const limiter = new InMemoryRateLimiter();
  const handlers = createAdminHandlers({
    db,
    limiter,
    getAdminSecret: () => 'test-admin-secret'
  });
  const app = express();
  app.use(express.json());
  app.post('/api/admin/session', (request, response, next) => {
    handlers.login(request, response).catch(next);
  });
  app.get('/api/admin/licenses', handlers.authorize, handlers.listLicenses);
  app.post('/api/admin/licenses', handlers.authorize, (request, response, next) => {
    try {
      handlers.createLicense(request, response);
    } catch (error) {
      next(error);
    }
  });
  app.post('/api/admin/licenses/:key/reset-hwid', handlers.authorize, (request, response, next) => {
    try {
      handlers.resetHwid(request, response);
    } catch (error) {
      next(error);
    }
  });
  app.post(
    '/api/admin/create-test-key',
    createAdminTestKeyHandler({
      db,
      limiter,
      getAdminSecret: () => 'test-admin-secret'
    })
  );
  app.use((error, request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    response.status(error.status || 500).json({ error: error.message });
  });

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  context.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
    return new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  });

  return {
    db,
    request: (path, options = {}) => fetch(
      `http://127.0.0.1:${server.address().port}${path}`,
      options
    )
  };
}

test('admin test-key endpoint rejects an invalid secret without issuing a key', async (context) => {
  const fixture = await adminFixture(context);
  const response = await fixture.request('/api/admin/create-test-key', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-admin-secret': 'wrong-secret'
    },
    body: JSON.stringify({ days: 1 })
  });

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'Unauthorized.' });
  assert.equal(fixture.db.prepare('SELECT count(*) AS count FROM licenses').get().count, 0);
});

test('admin test-key endpoint creates a one-day license with the valid secret', async (context) => {
  const fixture = await adminFixture(context);
  const before = Date.now();
  const response = await fixture.request('/api/admin/create-test-key', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-admin-secret': 'test-admin-secret'
    },
    body: JSON.stringify({ days: 1, note: 'admin-1day-test' })
  });
  const result = await response.json();

  assert.equal(response.status, 201);
  assert.match(result.licenseKey, /^[A-Z0-9]{5}(?:-[A-Z0-9]{5}){3}$/);
  assert.equal(result.days, 1);
  assert.equal(result.note, 'admin-1day-test');
  assert.ok(new Date(result.expiresAt).getTime() >= before + 24 * 60 * 60 * 1000);
  assert.ok(new Date(result.expiresAt).getTime() <= Date.now() + 24 * 60 * 60 * 1000);
});

test('admin dashboard authenticates and creates a duration-bound license', async (context) => {
  const fixture = await adminFixture(context);
  const login = await fixture.request('/api/admin/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: 'test-admin-secret' })
  });
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), { authenticated: true });

  const response = await fixture.request('/api/admin/licenses', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-admin-secret': 'test-admin-secret'
    },
    body: JSON.stringify({
      days: 180,
      email: 'Buyer@Example.com',
      note: 'manual admin grant'
    })
  });
  const result = await response.json();
  assert.equal(response.status, 201);
  assert.match(result.licenseKey, /^[A-Z0-9]{5}(?:-[A-Z0-9]{5}){3}$/);
  assert.equal(result.days, 180);
  assert.equal(result.email, 'buyer@example.com');
  assert.ok(new Date(result.expiresAt).getTime() > Date.now() + 179 * 86400000);

  const list = await fixture.request('/api/admin/licenses', {
    headers: { 'x-admin-secret': 'test-admin-secret' }
  });
  assert.equal(list.status, 200);
  assert.equal((await list.json()).licenses[0].key, result.licenseKey);
});

test('admin dashboard resets a license hardware binding', async (context) => {
  const fixture = await adminFixture(context);
  const key = 'ABCDE-FGHIJ-KLMNO-PQRST';
  fixture.db.prepare(`
    INSERT INTO licenses ("key", status, expires_at, created_at, hwid, activated_at)
    VALUES (?, 'active', ?, ?, 'PC-123', ?)
  `).run(key, new Date(Date.now() + 86400000).toISOString(), new Date().toISOString(), new Date().toISOString());
  const response = await fixture.request(`/api/admin/licenses/${key}/reset-hwid`, {
    method: 'POST',
    headers: { 'x-admin-secret': 'test-admin-secret' }
  });

  assert.equal(response.status, 200);
  assert.equal(fixture.db.prepare('SELECT hwid, activated_at FROM licenses WHERE "key" = ?').get(key).hwid, null);
});

test('admin cannot reset a trial device', async (context) => {
  const fixture = await adminFixture(context);
  const key = 'ABCDE-FGHIJ-KLMNO-PQRST';
  fixture.db.prepare(`
    INSERT INTO licenses ("key", status, expires_at, created_at, hwid, plan)
    VALUES (?, 'active', ?, ?, 'PC-123', 'trial')
  `).run(key, new Date(Date.now() + 86400000).toISOString(), new Date().toISOString());
  const response = await fixture.request(`/api/admin/licenses/${key}/reset-hwid`, {
    method: 'POST',
    headers: { 'x-admin-secret': 'test-admin-secret' }
  });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'Device reset is only available on paid plans.');
  assert.equal(fixture.db.prepare('SELECT hwid FROM licenses WHERE "key" = ?').get(key).hwid, 'PC-123');
});
