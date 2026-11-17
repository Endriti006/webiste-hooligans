import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { createApiOriginMiddleware } from '../src/request-security.js';

function get(server, path, headers) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port: server.address().port,
      path,
      headers
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({
        status: response.statusCode,
        body
      }));
    });
    request.on('error', reject);
    request.end();
  });
}

test('Railway same-origin API and static asset requests are not blocked', async (context) => {
  const app = express();
  app.set('trust proxy', 1);
  app.get('/assets/test.js', (request, response) => {
    response.type('application/javascript').send('window.ready = true;');
  });
  app.use(createApiOriginMiddleware({
    allowedOrigins: ['http://localhost:5173']
  }));
  app.get('/api/health', (request, response) => {
    response.json({ status: 'ok' });
  });

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const host = 'skinpreview-studio-production.up.railway.app';
  const headers = {
    host,
    origin: `https://${host}`,
    'x-forwarded-proto': 'https'
  };

  const health = await get(server, '/api/health', headers);
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), { status: 'ok' });

  const asset = await get(server, '/assets/test.js', headers);
  assert.equal(asset.status, 200);
  assert.equal(asset.body, 'window.ready = true;');

  const rejected = await get(server, '/api/health', {
    ...headers,
    origin: 'https://attacker.example'
  });
  assert.equal(rejected.status, 403);
});
