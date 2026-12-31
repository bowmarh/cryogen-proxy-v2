'use strict';
// Intervals.icu OAuth for Cadence Club: the connect URL, the code exchange that seals the token
// server-side, and the "verify my data" wellness check. The live exchange is not covered here:
// it needs the Intervals.icu app approved (still Pending) and the real client secret.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv({ INTERVALS_ICU_CLIENT_ID: '2306', INTERVALS_ICU_CLIENT_SECRET: 'test-secret' });

const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };

const ATHLETE = { id: 'i114320', name: 'Rick Bowman' };
const TOKEN = 'tok-abc-123';
const WELLNESS = [
  { id: '2026-10-29', ctl: 88.1, atl: 92.0 },
  { id: '2026-10-30', ctl: 88.4, atl: 93.1 },
  { id: '2026-10-31', ctl: 88.0, atl: 94.2 },
  { id: '2026-11-01', ctl: 87.6, atl: 95.0 },
  { id: '2026-11-02', ctl: 88.9, atl: 96.3 },
  { id: '2026-11-03', ctl: 89.2, atl: 95.1, spo2: 96 },
  { id: '2026-11-04', ctl: 89.5, atl: 94.3 },
];

function make(env = {}, fetchImpl) {
  const db = {}, redis = async cmds => cmds.map(c => h.redisRun(db, c)), calls = [];
  const states = {};
  const iv = require('../lib/intervals')({ redis, HttpError, isStaff: req => !!req && req.role === 'admin',
    signState: p => { const k = `s${Object.keys(states).length}`; states[k] = p; return k; },
    readState: t => states[t] || null,
    siteUrl: 'https://club.cryogen.team',
    env: { INTERVALS_ICU_CLIENT_ID: '2306', INTERVALS_ICU_CLIENT_SECRET: 'test-secret', ADMIN_PASSWORD: 'pw', ...env },
    fetchImpl: fetchImpl || (async (url, o) => {
      calls.push([String(url), o || {}]);
      if (String(url).includes('/oauth/token')) return { ok: true, json: async () => ({ access_token: TOKEN, scope: 'ACTIVITY:READ,WELLNESS:READ,CALENDAR:READ', athlete: ATHLETE }) };
      if (String(url).includes('/wellness')) return { ok: true, json: async () => WELLNESS };
      return { ok: false, status: 404, json: async () => ({}) };
    }) });
  return { iv, db, calls };
}

test('connect: the authorize URL carries the client id, the exact redirect URI, the scopes and a state', () => {
  const { iv } = make();
  const url = iv.connectUrl();
  assert.match(url, /^https:\/\/intervals\.icu\/oauth\/authorize\?/);
  const q = new URL(url).searchParams;
  assert.equal(q.get('client_id'), '2306');
  assert.equal(q.get('redirect_uri'), 'https://club.cryogen.team/api/intervals/callback');
  assert.equal(q.get('scope'), 'ACTIVITY:READ,WELLNESS:READ,CALENDAR:READ');
  assert.ok(q.get('state'), 'a state value is present');
  assert.equal(iv.redirectUrl(), 'https://club.cryogen.team/api/intervals/callback');
});

test('callback: the code is exchanged and the token is sealed server-side, never in the clear; a link works once', async () => {
  const { iv, db, calls } = make();
  const state = new URL(iv.connectUrl()).searchParams.get('state');
  assert.equal(await iv.callback({ code: 'auth-code', state }), 'ok');
  const [url, opts] = calls[0];
  assert.equal(url, 'https://intervals.icu/api/oauth/token');
  assert.equal(opts.method, 'POST');
  assert.match(String(opts.body), /client_id=2306/);
  assert.match(String(opts.body), /client_secret=test-secret/);
  assert.match(String(opts.body), /code=auth-code/);
  const stored = db['cg:intervals:token:i114320'];
  assert.ok(stored, 'the token is stored under the athlete id');
  assert.equal(stored.includes(TOKEN), false, 'the access token is not stored in the clear');
  assert.equal(stored.includes('test-secret'), false, 'the client secret is never stored');
  assert.equal(db['cg:intervals:last'], 'i114320');
  assert.equal(await iv.callback({ code: 'auth-code', state }), 'expired', 'a connect link works once');
  const status = await iv.routes['GET /api/intervals/status']();
  assert.deepEqual(status, { configured: true, connected: true }, 'the public sees only that it is connected');
  assert.deepEqual(await iv.routes['GET /api/intervals/status']({ role: 'admin' }), { configured: true, connected: true, athleteId: 'i114320', athleteName: 'Rick Bowman' });
});

test('callback: a denied authorisation, a bad state and a failing token endpoint are all reported, not stored', async () => {
  const { iv, db } = make();
  const state = new URL(iv.connectUrl()).searchParams.get('state');
  assert.equal(await iv.callback({ error: 'access_denied', state }), 'denied');
  assert.equal(await iv.callback({ code: 'x', state: 'nonsense' }), 'expired');
  assert.equal(await iv.callback({ code: 'x' }), 'expired');
  assert.equal(db['cg:intervals:token:i114320'], undefined, 'nothing stored on failure');
  const failing = make({}, async () => ({ ok: false, status: 500, json: async () => ({}) }));
  const state2 = new URL(failing.iv.connectUrl()).searchParams.get('state');
  assert.equal(await failing.iv.callback({ code: 'abc', state: state2 }), 'failed');
  assert.equal(failing.db['cg:intervals:token:i114320'], undefined);
});

test('unconfigured: no client id or secret means a 503, never a half-built authorize URL', () => {
  const off = make({ INTERVALS_ICU_CLIENT_ID: '' });
  assert.equal(off.iv.configured(), false);
  assert.throws(() => off.iv.connectUrl(), err => err.status === 503 && /not configured/.test(err.message));
  assert.equal(make({ INTERVALS_ICU_CLIENT_SECRET: '' }).iv.configured(), false);
});

test('verify: seven days of wellness, the latest date, and which fields the latest day carries', async () => {
  const { iv, calls } = make();
  const state = new URL(iv.connectUrl()).searchParams.get('state');
  await iv.callback({ code: 'auth-code', state });
  const out = await iv.verify({});
  const [url, opts] = calls[1];
  assert.match(url, /^https:\/\/intervals\.icu\/api\/v1\/athlete\/0\/wellness\?/);
  // PROPOSED FIX (Clock matrix): the window is the last 7 days ending today,
  // so it moves with the test clock. The Clock matrix pins "today" to a
  // different day per job (test/helpers.js pinClock), so the hard-coded
  // oldest=2026-10-29&newest=2026-11-04 only passed on the default pin
  // (2026-11-04) and failed the other 7 jobs. Compute it from Date.now().
  const ymd = ms => new Date(ms).toISOString().slice(0, 10);
  const at = Date.now();
  assert.match(url, new RegExp(`oldest=${ymd(at - 6 * 86400000)}&newest=${ymd(at)}`));
  assert.equal(opts.headers.Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(out, { connected: true, athleteId: 'i114320', athleteName: 'Rick Bowman', hasData: true, days: 7, latest: '2026-11-04', fields: { ctl: true, atl: true, spo2: false } });
});

test('verify: no data and no connection are reported plainly, not as errors', async () => {
  const empty = make({}, async (url, o) => {
    if (String(url).includes('/oauth/token')) return { ok: true, json: async () => ({ access_token: TOKEN, scope: '', athlete: ATHLETE }) };
    return { ok: true, json: async () => [] };
  });
  const state = new URL(empty.iv.connectUrl()).searchParams.get('state');
  await empty.iv.callback({ code: 'auth-code', state });
  assert.deepEqual(await empty.iv.verify({}), { connected: true, athleteId: 'i114320', athleteName: 'Rick Bowman', hasData: false, days: 0, latest: null, fields: { ctl: false, atl: false, spo2: false } });
  const none = make();
  assert.deepEqual(await none.iv.verify({}), { connected: false, hasData: false, days: 0, latest: null, fields: { ctl: false, atl: false, spo2: false } });
});

test('verify: an Intervals.icu error is reported, not mistaken for empty data', async () => {
  const { iv } = make({}, async (url, o) => {
    if (String(url).includes('/oauth/token')) return { ok: true, json: async () => ({ access_token: TOKEN, scope: '', athlete: ATHLETE }) };
    return { ok: false, status: 401, json: async () => ({}) };
  });
  const state = new URL(iv.connectUrl()).searchParams.get('state');
  await iv.callback({ code: 'auth-code', state });
  await assert.rejects(() => iv.verify({}), /Intervals.icu answered 401/);
});

test('through the app: connect redirects to Intervals.icu, a bad callback state redirects to expired, verify reports no connection', async () => {
  const world = h.createWorld({});
  const app = await h.startApp(world);
  try {
    const connect = await app.get('/api/intervals/connect');
    assert.equal(connect.status, 302);
    assert.match(connect.location, /^https:\/\/intervals\.icu\/oauth\/authorize\?/);
    const q = new URL(connect.location).searchParams;
    assert.deepEqual([q.get('client_id'), q.get('redirect_uri'), q.get('scope')], ['2306', 'https://club.cryogen.team/api/intervals/callback', 'ACTIVITY:READ,WELLNESS:READ,CALENDAR:READ']);
    assert.ok(q.get('state'));
    const bad = await app.get('/api/intervals/callback?state=nonsense&code=x');
    assert.deepEqual([bad.status, bad.location], [302, '/#intervals=expired']);
    const denied = await app.get('/api/intervals/callback?error=access_denied&state=nonsense');
    assert.deepEqual([denied.status, denied.location], [302, '/#intervals=denied']);
    assert.deepEqual((await app.get('/api/intervals/verify')).body, { connected: false, hasData: false, days: 0, latest: null, fields: { ctl: false, atl: false, spo2: false } });
    assert.deepEqual((await app.get('/api/intervals/status')).body, { configured: true, connected: false });
  } finally {
    await app.close();
  }
});

test('through the app: with no client id or secret, connect answers 503', async () => {
  delete process.env.INTERVALS_ICU_CLIENT_ID;
  delete process.env.INTERVALS_ICU_CLIENT_SECRET;
  const world = h.createWorld({});
  const app = await h.startApp(world);
  try {
    const r = await app.get('/api/intervals/connect');
    assert.equal(r.status, 503);
    assert.match(r.body.error, /not configured/);
  } finally {
    await app.close();
  }
});
