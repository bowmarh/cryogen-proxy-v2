'use strict';
// Slice A5 — controlled CORS for cadenceclub.coach. Unit tests for the
// predicate (lib/cadenceOrigin.js) plus a through-the-app check: preflight
// and answers on Cadence paths carry the Cadence origin, and a cross-origin
// write anywhere else is still refused exactly as before. The through-app
// part runs in CI against the wired server.js (the fixture harness has no
// api/server.js); it accepts 401 or 503 from the customer routes so it
// passes both before and after Slice A4 (customers) merges.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { isCadencePath, allowedOrigin, cadenceOrigin } = require('../lib/cadenceOrigin');

h.setEnv({});

const CADENCE = 'https://cadenceclub.coach';

test('predicate: only Cadence paths are Cadence paths', () => {
  for (const p of ['/api/cadence/history', '/api/cadence/coach/chat', '/api/cadence/run',
    '/api/support/cadence-checkout', '/api/intervals/connect', '/api/intervals/callback']) {
    assert.equal(isCadencePath(p), true, p);
  }
  for (const p of ['/api/login', '/api/coach/chat', '/api/support/checkout', '/api/cadencex',
    '/api/intervalsx/connect', '/', '/cadence-coach.html', '']) {
    assert.equal(isCadencePath(p), false, p);
  }
});

test('predicate: the Cadence origin is allowed only on Cadence paths, nothing is reflected', () => {
  assert.equal(allowedOrigin(CADENCE, '/api/cadence/history', {}), CADENCE);
  assert.equal(allowedOrigin(CADENCE, '/api/support/cadence-checkout', {}), CADENCE);
  assert.equal(allowedOrigin(CADENCE, '/api/login', {}), null);
  assert.equal(allowedOrigin('https://evil.example', '/api/cadence/history', {}), null);
  assert.equal(allowedOrigin('https://cadenceclub.coach.evil.example', '/api/cadence/history', {}), null);
  assert.equal(allowedOrigin(null, '/api/cadence/history', {}), null);
  assert.equal(allowedOrigin('not a url', '/api/cadence/history', {}), null);
});

test('predicate: CADENCE_ORIGIN overrides the default; a malformed value falls back', () => {
  const env = { CADENCE_ORIGIN: 'https://staging.cadenceclub.coach/' };
  assert.equal(cadenceOrigin(env), 'https://staging.cadenceclub.coach');
  assert.equal(allowedOrigin('https://staging.cadenceclub.coach', '/api/cadence/me', env),
    'https://staging.cadenceclub.coach');
  assert.equal(allowedOrigin(CADENCE, '/api/cadence/me', env), null);
  assert.equal(cadenceOrigin({ CADENCE_ORIGIN: '::nope' }), CADENCE);
});

test('through the app: preflight and Cadence answers carry the Cadence origin; other cross-origin writes still 403', async () => {
  const world = h.createWorld({});
  const app = await h.startApp(world);
  try {
    const pre = await app.call('OPTIONS', '/api/cadence/coach/chat', {
      headers: { Origin: CADENCE, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers['access-control-allow-origin'], CADENCE);
    assert.match(pre.headers['access-control-allow-methods'], /POST/);
    assert.match(pre.headers['access-control-allow-headers'], /Content-Type/i);

    // A cross-origin read of customer history is answered (401 bad token, or
    // 503 before Slice A4 merges) WITH the Cadence origin, so the browser
    // lets cadenceclub.coach read the answer.
    const hist = await app.get('/api/cadence/history?token=nope', { headers: { Origin: CADENCE } });
    assert.ok([401, 503].includes(hist.status), `history status ${hist.status}`);
    assert.equal(hist.headers['access-control-allow-origin'], CADENCE);

    // A cross-origin coach POST is not refused for its origin.
    const chat = await app.post('/api/cadence/coach/chat', { token: 'nope', message: 'hi' }, { headers: { Origin: CADENCE } });
    assert.ok([401, 503].includes(chat.status), `chat status ${chat.status}`);
    assert.equal(chat.headers['access-control-allow-origin'], CADENCE);
    assert.doesNotMatch(String(chat.body && chat.body.error), /origin/i);

    // Sign-up checkout from the Cadence origin is not refused for its origin
    // either (whatever the checkout itself answers).
    const checkout = await app.post('/api/support/cadence-checkout', { email: 'rider@example.com' }, { headers: { Origin: CADENCE } });
    assert.doesNotMatch(String(checkout.body && checkout.body.error), /Requests from this origin/);

    // Everything else is unchanged: a cross-origin write to a club path,
    // from the Cadence origin or any other, is still 403.
    const login = await app.post('/api/login', { role: 'admin', password: 'x' }, { headers: { Origin: CADENCE } });
    assert.equal(login.status, 403);
    assert.match(String(login.body.error), /origin/i);
    const evil = await app.post('/api/cadence/coach/chat', { token: 'nope', message: 'hi' }, { headers: { Origin: 'https://evil.example' } });
    assert.equal(evil.status, 403);
    assert.notEqual(evil.headers['access-control-allow-origin'], 'https://evil.example');
  } finally { await app.close(); }
});
