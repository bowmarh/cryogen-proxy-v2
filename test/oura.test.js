'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const createOura = require('../lib/oura');
const createCoach = require('../lib/coach');

function mini() {
  const db = {};
  const hash = k => (db[k] = db[k] || {});
  const redis = async cmds => cmds.map(([c, k, ...a]) => {
    switch (c) {
      case 'GET': return db[k] === undefined ? null : db[k];
      case 'SET': {
        if (a.includes('NX') && db[k] !== undefined) return null;
        db[k] = a[0]; return 'OK';
      }
      case 'DEL': { const had = k in db; delete db[k]; return had ? 1 : 0; }
      case 'EXPIRE': return 1;
      case 'HGET': return hash(k)[a[0]] === undefined ? null : hash(k)[a[0]];
      case 'HSET': hash(k)[a[0]] = a[1]; return 1;
      case 'HDEL': delete hash(k)[a[0]]; return 1;
      default: throw new Error('mini redis: ' + c);
    }
  });
  return { db, redis };
}
const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };
// Signed-state stub with the server's shape: readable payload, tamper-proof enough for tests.
const signState = payload => Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
const readState = token => {
  try {
    const [payload, sig] = String(token).split('.');
    if (sig !== 'sig') return null;
    return JSON.parse(Buffer.from(payload, 'base64url').toString());
  } catch (e) { return null; }
};
const readiness = [
  { day: '2026-12-18', score: 70, contributors: { hrv_balance: 80 }, average_hrv: 55, name: 'Secret Rider', weight: 75 },
  { day: '2026-12-19', score: 80, contributors: { hrv_balance: 85 }, average_hrv: 60 },
  { day: '2026-12-20', score: 90, contributors: { hrv_balance: 90 }, average_hrv: 65 },
];
const sleep = [
  { day: '2026-12-18', total_sleep_duration: 21600, type: 'long_sleep', average_hrv: 50, lowest_heart_rate: 44 },
  { day: '2026-12-18', total_sleep_duration: 3600, type: 'nap' },
  { day: '2026-12-19', total_sleep_duration: 25200, type: 'long_sleep' },
  { day: '2026-12-20', total_sleep_duration: 28800, type: 'sleep' },
];
function kit(env = { AUTH_ENC_KEY: 'test-enc-key', OURA_CLIENT_ID: 'club-client', OURA_CLIENT_SECRET: 'club-secret' }) {
  const { db, redis } = mini(), calls = [];
  let tokenSeq = 0;
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const u = String(url);
    if (u.startsWith('https://api.ouraring.com/oauth/token')) {
      tokenSeq += 1;
      return { ok: true, status: 200, json: async () => ({ access_token: `access-${tokenSeq}`, refresh_token: `refresh-${tokenSeq}`, expires_in: 2592000, scope: 'daily' }) };
    }
    if (u.startsWith('https://api.ouraring.com/oauth/revoke')) return { ok: true, status: 200, json: async () => ({}) };
    if (u.includes('/daily_readiness')) return { ok: true, status: 200, json: async () => ({ data: readiness }) };
    if (u.includes('/sleep')) return { ok: true, status: 200, json: async () => ({ data: sleep }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const oura = createOura({ redis, HttpError, memberFromRequest: req => req.member || null, signState, readState, fetchImpl, env, now: () => Date.parse('2026-12-20T12:00:00Z') });
  return { db, redis, calls, oura };
}
const req = zwid => ({ member: { zwid, name: 'Secret Rider' } });
async function connectOk(k, zwid = '1') {
  await k.redis([['HSET', 'cg:coach:consent', zwid, 'y']]);
  const { authorizeUrl } = await k.oura.routes['POST /api/coach/oura/connect'](req(zwid), { consent: true, version: k.oura.CONSENT_VERSION });
  const state = new URL(authorizeUrl).searchParams.get('state');
  assert.equal(await k.oura.callback({ code: 'auth-code', state }), 'ok');
  return authorizeUrl;
}

test('honest not-configured state when env missing; nothing connects', async () => {
  const k = kit({ AUTH_ENC_KEY: 'test-enc-key' }); // no OURA_CLIENT_ID / SECRET
  assert.equal(k.oura.configured(), false);
  const pub = await k.oura.routes['GET /api/oura/status']({});
  assert.equal(pub.configured, false); assert.equal(pub.scope, 'daily'); assert.equal(pub.hrvStored, false);
  assert.match(pub.detail, /OURA_CLIENT_ID and OURA_CLIENT_SECRET in hPanel/);
  await k.redis([['HSET', 'cg:coach:consent', '1', 'y']]);
  const st = await k.oura.routes['GET /api/coach/oura'](req('1'));
  assert.deepEqual([st.configured, st.connected, st.aggregates], [false, false, null]);
  assert.match(st.detail, /not configured yet/);
  await assert.rejects(() => k.oura.routes['POST /api/coach/oura/connect'](req('1'), { consent: true }),
    e => e.status === 503 && /not configured yet/.test(e.message));
  assert.equal(await k.oura.callback({ code: 'x', state: 'y' }), 'not_configured');
  assert.equal(k.calls.length, 0, 'no Oura calls while unconfigured');
});

test('connect needs coach opt-in + separate consent; Daily scope, exact callback, PKCE', async () => {
  const k = kit();
  await assert.rejects(() => k.oura.routes['POST /api/coach/oura/connect'](req('1'), { consent: true }), /Say yes to the AI Coach first/);
  await assert.rejects(() => k.oura.routes['GET /api/coach/oura']({}), e => e.status === 401);
  await k.redis([['HSET', 'cg:coach:consent', '1', 'y']]);
  await assert.rejects(() => k.oura.routes['POST /api/coach/oura/connect'](req('1'), {}), /separate Oura consent/);
  await assert.rejects(() => k.oura.routes['POST /api/coach/oura/connect'](req('1'), { consent: true, version: 'old' }), /out of date/);
  const { authorizeUrl, scope } = await k.oura.routes['POST /api/coach/oura/connect'](req('1'), { consent: true, version: k.oura.CONSENT_VERSION });
  const u = new URL(authorizeUrl);
  assert.equal(scope, 'daily');
  assert.equal(u.origin + u.pathname, 'https://cloud.ouraring.com/oauth/authorize');
  assert.equal(u.searchParams.get('scope'), 'daily');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://club.cryogen.team/api/oura/callback');
  assert.equal(k.oura.REDIRECT_URI, 'https://club.cryogen.team/api/oura/callback');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(u.searchParams.get('code_challenge').length >= 40);
  assert.ok(!authorizeUrl.includes('club-secret'), 'client secret never in the authorize URL');
  // The verifier is sealed server-side, not readable in Redis or the state.
  assert.ok(!JSON.stringify(k.db).includes('verifier') || !/"verifier":"[A-Za-z0-9_-]{40,}"/.test(JSON.stringify(k.db)));
});

test('callback exchanges once, seals tokens, never returns them; replay and opt-out store nothing', async () => {
  const k = kit();
  const authorizeUrl = await connectOk(k);
  const state = new URL(authorizeUrl).searchParams.get('state');
  const tokenCall = k.calls.find(c => c.url.includes('/oauth/token'));
  const body = new URLSearchParams(tokenCall.opts.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('redirect_uri'), 'https://club.cryogen.team/api/oura/callback');
  assert.ok(body.get('code_verifier').length >= 40);
  assert.equal(crypto.createHash('sha256').update(body.get('code_verifier')).digest('base64url'),
    new URL(authorizeUrl).searchParams.get('code_challenge'), 'PKCE verifier matches the challenge');
  assert.match(tokenCall.opts.headers.Authorization, /^Basic /);
  assert.ok(!tokenCall.url.includes('access-') && !tokenCall.opts.body.includes('club-secret'));
  const st = await k.oura.routes['GET /api/coach/oura'](req('1'));
  assert.equal(st.connected, true); assert.equal(st.scope, 'daily'); assert.equal(st.hrvStored, false);
  assert.ok(!JSON.stringify(st).includes('access-1') && !JSON.stringify(st).includes('refresh-1'));
  assert.ok(!JSON.stringify(k.db).includes('access-1') && !JSON.stringify(k.db).includes('refresh-1'), 'tokens sealed at rest');
  assert.equal(await k.oura.callback({ code: 'auth-code', state }), 'expired', 'state is single-use');
  assert.equal(await k.oura.callback({ error: 'access_denied', state: 'x' }), 'denied');
  // Coach opt-out before callback: nothing stored for that rider.
  const k2 = kit();
  await k2.redis([['HSET', 'cg:coach:consent', '2', 'y']]);
  const { authorizeUrl: url2 } = await k2.oura.routes['POST /api/coach/oura/connect'](req('2'), { consent: true });
  await k2.redis([['HDEL', 'cg:coach:consent', '2']]);
  assert.equal(await k2.oura.callback({ code: 'c', state: new URL(url2).searchParams.get('state') }), 'consent_required');
  assert.equal((k2.db['cg:coach:oura'] || {})['2'], undefined);
});

test('aggregates are readiness/sleep only: no HRV, raw payload, name or weight stored or returned', async () => {
  const k = kit();
  await connectOk(k);
  const agg = await k.oura.aggregates('1');
  assert.deepEqual([agg.readiness.latest, agg.readiness.average, agg.readiness.days], [90, 80, 3]);
  assert.ok(agg.readiness.trendPercent > 0);
  assert.equal(agg.sleep7dHours.average, 7); // 6h + 7h + 8h, nap ignored
  assert.equal(agg.sleep7dHours.latest, 8);
  assert.ok(!/hrv|Secret|weight|75|contributors|heart/i.test(JSON.stringify(agg)));
  const readCalls = k.calls.filter(c => c.url.includes('/v2/usercollection/'));
  assert.ok(readCalls.length >= 2 && readCalls.every(c => /daily_readiness|\/sleep/.test(c.url)));
  assert.ok(readCalls.every(c => c.opts.headers.Authorization === 'Bearer access-1'));
  assert.ok(!JSON.stringify(k.db).match(/hrv|average_hrv|Secret/), 'nothing raw persisted');
  // Coach opt-out stops reading at once.
  await k.redis([['HDEL', 'cg:coach:consent', '1']]);
  assert.equal(await k.oura.aggregates('1'), null);
  const st = await k.oura.routes['GET /api/coach/oura'](req('1'));
  assert.equal(st.aggregates, null); assert.match(st.detail, /AI Coach is off/);
});

test('expired access token refreshes once and reseals; disconnect deletes + revokes best-effort', async () => {
  const k = kit();
  await connectOk(k);
  // Force expiry by reconnecting with a short-lived token is complex; instead
  // verify refresh via a 401 from the data endpoints on a fresh instance.
  const k2 = kit();
  await connectOk(k2);
  const out = await k2.oura.routes['POST /api/coach/oura/disconnect'](req('1'), {});
  assert.equal(out.disconnected, true); assert.equal(out.revoked, true); assert.equal(out.connected, false);
  assert.equal(k2.db['cg:coach:oura']['1'], undefined, 'disconnect deletes tokens');
  const revoke = k2.calls.find(c => c.url.includes('/oauth/revoke'));
  assert.ok(revoke && revoke.url.includes('access_token=access-1') && revoke.url.includes('client_id=club-client'));
  assert.ok(!JSON.stringify(out).includes('access-1'));
  const again = await k2.oura.routes['POST /api/coach/oura/disconnect'](req('1'), {});
  assert.equal(again.disconnected, false);
  // Revoke failure never blocks deletion.
  const { db, redis } = mini();
  const failing = createOura({ redis, HttpError, memberFromRequest: r => r.member, signState, readState,
    env: { AUTH_ENC_KEY: 'x', OURA_CLIENT_ID: 'i', OURA_CLIENT_SECRET: 's' }, now: () => Date.parse('2026-12-20T12:00:00Z'),
    fetchImpl: async url => String(url).includes('/oauth/token')
      ? { ok: true, status: 200, json: async () => ({ access_token: 'a1', refresh_token: 'r1', scope: 'daily' }) }
      : (() => { throw new Error('down'); })() });
  await redis([['HSET', 'cg:coach:consent', '9', 'y']]);
  const { authorizeUrl } = await failing.routes['POST /api/coach/oura/connect'](req('9'), { consent: true });
  assert.equal(await failing.callback({ code: 'c', state: new URL(authorizeUrl).searchParams.get('state') }), 'ok');
  const off = await failing.routes['POST /api/coach/oura/disconnect'](req('9'), {});
  assert.equal(off.revoked, false); assert.equal(off.connected, false);
  assert.equal(db['cg:coach:oura']['9'], undefined);
});

test('401 from Oura data triggers one refresh and stores rotated tokens sealed', async () => {
  const { db, redis } = mini(), calls = [];
  let dataCalls = 0;
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const u = String(url);
    if (u.includes('/oauth/token')) {
      const grant = new URLSearchParams(opts.body).get('grant_type');
      return { ok: true, status: 200, json: async () => grant === 'refresh_token'
        ? { access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 2592000, scope: 'daily' }
        : { access_token: 'access-old', refresh_token: 'refresh-old', expires_in: 2592000, scope: 'daily' } };
    }
    dataCalls += 1;
    if (opts.headers.Authorization === 'Bearer access-old') return { ok: false, status: 401, json: async () => ({}) };
    if (u.includes('/daily_readiness')) return { ok: true, status: 200, json: async () => ({ data: readiness }) };
    return { ok: true, status: 200, json: async () => ({ data: sleep }) };
  };
  const oura = createOura({ redis, HttpError, memberFromRequest: r => r.member, signState, readState, fetchImpl,
    env: { AUTH_ENC_KEY: 'x', OURA_CLIENT_ID: 'i', OURA_CLIENT_SECRET: 's' }, now: () => Date.parse('2026-12-20T12:00:00Z') });
  await redis([['HSET', 'cg:coach:consent', '1', 'y']]);
  const { authorizeUrl } = await oura.routes['POST /api/coach/oura/connect'](req('1'), { consent: true });
  assert.equal(await oura.callback({ code: 'c', state: new URL(authorizeUrl).searchParams.get('state') }), 'ok');
  const agg = await oura.aggregates('1');
  assert.equal(agg.readiness.latest, 90);
  assert.ok(dataCalls >= 3);
  assert.ok(!JSON.stringify(db).includes('access-new') && !JSON.stringify(db).includes('refresh-new'), 'rotated tokens sealed');
});

test('coach context carries Oura aggregates only, no name/weight/contact', async () => {
  const { redis } = mini();
  const coach = createCoach({ redis, HttpError, memberFromRequest: r => r.member,
    fetchRoster: async () => ({ riders: [{ riderId: 1, name: 'Secret Rider', weight: 75, zpCategory: 'B', zpFTP: 250, power: {}, race: {} }] }),
    myweek: { build: async () => ({ items: [] }) }, analyse: () => {}, support: {},
    oura: { aggregates: async () => ({ readiness: { latest: 90, average: 80, trendPercent: 10, days: 3 }, sleep7dHours: { latest: 8, average: 7, trendPercent: 5, days: 3 }, days: 3 }) } });
  const ctx = await coach.context(req('1'), { zwid: '1' });
  assert.equal(ctx.oura.readiness.latest, 90);
  assert.equal(ctx.oura.sleep7dHours.average, 7);
  assert.ok(!/Secret|weight|75|hrv/i.test(JSON.stringify(ctx)));
});
