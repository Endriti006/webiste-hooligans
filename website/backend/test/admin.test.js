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
  const directory = mkdtempSync(join(tmpdir(), 'hooligans-admin-'));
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
  context.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const app = express();
  app.use(express.json());
  const transactionRequests = [];
  const handlers = createAdminHandlers({
    db,
    limiter: new InMemoryRateLimiter(),
    getAdminSecret: () => 'test-admin-secret',
    paddle: {
      transactions: {
        create: async (request) => {
          transactionRequests.push(request);
          return { id: 'txn_12345678901234567890' };
        }
      }
    }
  });
  app.post('/api/admin/session', (request, response, next) => {
    try {
      handlers.login(request, response);
    } catch (error) {
      next(error);
    }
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
  app.post('/api/admin/test-checkout', handlers.authorize, (request, response, next) => {
    handlers.createTestCheckout(request, response).catch(next);
  });
  app.post(
    '/api/admin/create-test-key',
    createAdminTestKeyHandler({
      db,
      limiter: new InMemoryRateLimiter(),
      getAdminSecret: () => 'test-admin-secret'
    })
  );

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  return {
    db,
    transactionRequests,
    request: (options = {}) => fetch(
      `http://127.0.0.1:${server.address().port}/api/admin/create-test-key`,
      options
    ),
    adminRequest: (path, options = {}) => fetch(
      `http://127.0.0.1:${server.address().port}${path}`,
      options
    )
  };
}

test('admin test-key endpoint rejects an invalid secret without issuing a key', async (context) => {
  const fixture = await adminFixture(context);
  const response = await fixture.request({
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
  const response = await fixture.request({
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

  const row = fixture.db.prepare(
    'SELECT "key", status, expires_at, note FROM licenses WHERE "key" = ?'
  ).get(result.licenseKey);
  assert.deepEqual(row, {
    key: result.licenseKey,
    status: 'active',
    expires_at: result.expiresAt,
    note: 'admin-1day-test'
  });
});

test('admin test-key endpoint accepts the secret in the request body', async (context) => {
  const fixture = await adminFixture(context);
  const response = await fixture.request({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: 'test-admin-secret' })
  });

  assert.equal(response.status, 201);
  assert.equal((await response.json()).days, 1);
});

test('admin session validates the configured secret without returning it', async (context) => {
  const fixture = await adminFixture(context);
  const unauthenticated = await fixture.adminRequest('/api/admin/licenses');
  assert.equal(unauthenticated.status, 401);

  const response = await fixture.adminRequest('/api/admin/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: 'test-admin-secret' })
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { authenticated: true });

  const rejected = await fixture.adminRequest('/api/admin/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ secret: 'wrong-secret' })
  });
  assert.equal(rejected.status, 401);
});

test('admin dashboard creates a duration-bound license and lists it', async (context) => {
  const fixture = await adminFixture(context);
  const response = await fixture.adminRequest('/api/admin/licenses', {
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

  const list = await fixture.adminRequest('/api/admin/licenses', {
    headers: { 'x-admin-secret': 'test-admin-secret' }
  });
  const listed = await list.json();
  assert.equal(list.status, 200);
  assert.equal(listed.licenses.length, 1);
  assert.equal(listed.licenses[0].key, result.licenseKey);
});

test('admin dashboard resets a license hardware binding', async (context) => {
  const fixture = await adminFixture(context);
  const key = 'ABCDE-FGHIJ-KLMNO-PQRST';
  fixture.db.prepare(`
    INSERT INTO licenses ("key", status, expires_at, created_at, hwid, activated_at)
    VALUES (?, 'active', ?, ?, 'PC-123', ?)
  `).run(key, new Date(Date.now() + 86400000).toISOString(), new Date().toISOString(), new Date().toISOString());
  const response = await fixture.adminRequest(
    `/api/admin/licenses/${key}/reset-hwid`,
    {
      method: 'POST',
      headers: { 'x-admin-secret': 'test-admin-secret' }
    }
  );
  assert.equal(response.status, 200);
  assert.equal(fixture.db.prepare('SELECT hwid, activated_at FROM licenses WHERE "key" = ?').get(key).hwid, null);
});

test('admin creates a fixed one-euro Paddle transaction', async (context) => {
  const fixture = await adminFixture(context);
  const response = await fixture.adminRequest('/api/admin/test-checkout', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-admin-secret': 'test-admin-secret'
    },
    body: JSON.stringify({ email: 'buyer@example.com' })
  });
  const result = await response.json();
  const transactionRequest = fixture.transactionRequests[0];
  assert.equal(response.status, 201);
  assert.equal(result.transactionId, 'txn_12345678901234567890');
  assert.equal(transactionRequest.currencyCode, 'EUR');
  assert.equal(transactionRequest.items[0].price.unitPrice.amount, '100');
  assert.equal(transactionRequest.items[0].price.unitPrice.currencyCode, 'EUR');
  assert.equal(transactionRequest.items[0].quantity, 1);
});
