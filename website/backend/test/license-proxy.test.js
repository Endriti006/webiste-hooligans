import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createLicenseProxyHeaders } from '../src/license-proxy.js';

test('license proxy overwrites a spoofed client IP header with Express req.ip', async (context) => {
  const app = express();
  app.set('trust proxy', 1);
  app.get('/client-ip', (request, response) => {
    response.json(createLicenseProxyHeaders(request));
  });

  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/client-ip`, {
    headers: {
      'x-forwarded-for': '198.51.100.42',
      'x-license-client-ip': '203.0.113.66'
    }
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json())['x-license-client-ip'], '198.51.100.42');
});

test('license proxy falls back to the socket address when req.ip is unavailable', () => {
  const headers = createLicenseProxyHeaders({
    headers: { 'x-license-client-ip': '203.0.113.66' },
    ip: '',
    socket: { remoteAddress: '127.0.0.1' }
  });

  assert.equal(headers['x-license-client-ip'], '127.0.0.1');
});
