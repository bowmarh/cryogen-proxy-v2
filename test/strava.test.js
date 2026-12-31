'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const createStrava = require('../lib/strava');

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
      case 'HGET': return hash(k)[a[0]] === undefined ? null : hash(k)[a[0]];
      case 'HSET': hash(k)[a[0]] = a[1]; return 1;
      case 'HDEL': delete hash(k)[a[0]]; return 1;
      case 'HLEN': return Object.keys(db[k] || {}).length;
      default: throw new Error('mini redis: ' + c);
    }
  });
  return { db, redis };
}
const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };
const signState = payload => Buffer.from(JSON.stringify(payload)).toString('base64url') + '.sig';
const readState = token => {
  try {
    const [payload, sig] = String(token).split('.');
    if (sig !== 'sig') return null;
    return JSON.parse(Buffer.from(payload, 'base64url').toString());
  } catch (e) { return null; }
};
const activities = [{
  name: 'Dawn spin', sport_type: 'VirtualRide', distance: 25400, moving_time: 2880,
  start_date: '2026-12-29T07:00:00Z', average_heartrate: 151, start_latlng: [51.5, -0.1],
  map: { summary_polyline: 'secret' }, athlete: { firstname: 'Hidden' },
}, { name: '', distance: 10, start_date: 'nope' }];
const clubs = [{ id: 1, name: 'Other', member_count: 40 }, { id: 472078, name: 'Team CRYO-GEN', member_count: 900, private: true }];
const starred = [
  { name: 'Hawk Hill', activity_type: 'Ride', distance: 2684.82, start_latlng: [37.83, -122.48], athlete_count: 30623, effort_count: 309974, map: { polyline: 'secretline' }, athlete_segment_stats: { pr_elapsed_time: 553, pr_date: '2026-04-03', effort_count: 2 } },
  { name: 'Parkrun', activity_type: 'Run', distance: 5000, athlete_segment_stats: { pr_elapsed_time: 1200, pr_date: '2026-01-01', effort_count: 4 } },
];

function kit(env = { AUTH_ENC_KEY: 'test-enc-key', STRAVA_CLIENT_ID: 'cid', STRAVA_CLIENT_SECRET: 'csecret' }, hooks = {}) {
  const { db, redis } = mini(), calls = [];
  let t = Date.parse('2026-12-30T12:00:00Z');
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), body: opts.body || '', method: opts.method || 'GET' });
    const u = String(url);
    if (u.startsWith('https://www.strava.com/oauth/token')) {
      const params = new URLSearchParams(opts.body);
      if (params.get('code') === 'narrow') return { ok: true, status: 200, json: async () => ({ access_token: 'nope', refresh_token: 'nope', scope: 'read', expires_in: 21600 }) };
      return { ok: true, status: 200, json: async () => ({ access_token: 'access-1', refresh_token: 'refresh-1', expires_at: 1893456000, scope: 'read,activity:read', athlete: { id: 99, firstname: 'Secret' } }) };
    }
    if (u.startsWith('https://www.strava.com/oauth/deauthorize')) return { ok: true, status: 200, json: async () => ({}) };
    if (u.includes('/push_subscriptions')) {
      if ((opts.method || 'GET') === 'POST') return { ok: true, status: 201, json: async () => ({ id: 7 }) };
      return { ok: true, status: 200, json: async () => [] };
    }
    if (u.includes('/api/v3') && hooks.api) return hooks.api(u);
    if (u.includes('/athlete/activities')) return { ok: true, status: 200, json: async () => activities };
    if (u.includes('/athlete/clubs')) return { ok: true, status: 200, json: async () => clubs };
    if (u.includes('/segments/starred')) return { ok: true, status: 200, json: async () => starred };
    return { ok: false, status: 404, json: async () => ({ error: 'no' }) };
  };
  const strava = createStrava({ redis, HttpError, memberFromRequest: req => req.member || null, signState, readState, fetchImpl, env, now: () => t, notify: hooks.notify });
  return { db, redis, calls, strava, at: ms => { t = Date.parse('2026-12-30T12:00:00Z') + ms; } };
}
const req = zwid => ({ member: { zwid, name: 'Secret Rider' } });

test('honest not-configured state; connect does not start', async () => {
  const k = kit({ AUTH_ENC_KEY: 'test-enc-key' });
  assert.equal(k.strava.configured(), false);
  const pub = await k.strava.routes['GET /api/strava/status']({});
  assert.equal(pub.configured, false);
  assert.equal(pub.redirectUri, 'https://club.cryogen.team/api/strava/callback');
  assert.equal(pub.clubId, 472078);
  assert.deepEqual(pub.slots, { used: 0, cap: 10, full: false });
  assert.equal(pub.rides, undefined);
  await assert.rejects(() => k.strava.routes['POST /api/me/strava/connect'](req('1'), { consent: true }), e => e.status === 503);
});

test('connect asks for read, read_all and activity:read, and never puts the secret in the url', async () => {
  const k = kit();
  await assert.rejects(() => k.strava.routes['GET /api/me/strava']({}), e => e.status === 401);
  await assert.rejects(() => k.strava.routes['POST /api/me/strava/connect'](req('1'), {}), /Tick the Strava consent/);
  const { authorizeUrl } = await k.strava.routes['POST /api/me/strava/connect'](req('1'), { consent: true, version: k.strava.CONSENT_VERSION });
  const u = new URL(authorizeUrl);
  assert.equal(u.searchParams.get('client_id'), 'cid');
  assert.equal(u.searchParams.get('redirect_uri'), k.strava.REDIRECT_URI);
  assert.equal(u.searchParams.get('scope'), 'read,read_all,activity:read_all');
  assert.equal(u.searchParams.get('approval_prompt'), 'auto');
  const again = await k.strava.routes['POST /api/me/strava/connect'](req('1'), { consent: true, upgrade: true });
  assert.equal(new URL(again.authorizeUrl).searchParams.get('approval_prompt'), 'force');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.has('client_secret'), false);
  assert.equal(authorizeUrl.includes('csecret'), false);
});

test('callback keeps tokens sealed and returns only that member’s own rides', async () => {
  const k = kit();
  const { authorizeUrl } = await k.strava.routes['POST /api/me/strava/connect'](req('1'), { consent: true });
  const state = new URL(authorizeUrl).searchParams.get('state');
  assert.equal(await k.strava.callback({ code: 'auth-code', state }), 'ok');
  const stored = k.db[k.strava.STORE]['1'];
  assert.equal(String(stored).includes('access-1'), false);
  assert.equal(String(stored).includes('csecret'), false);
  const mine = await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(mine.connected, true);
  assert.equal(mine.inClub, true);
  assert.equal(mine.clubName, 'Team CRYO-GEN');
  assert.equal(mine.shared, false);
  assert.deepEqual(mine.rides, [{ name: 'Dawn spin', sport: 'VirtualRide', km: 25.4, minutes: 48, when: '2026-12-29' }]);
  assert.deepEqual(mine.segments, [{ name: 'Hawk Hill', km: 2.7, prSeconds: 553, prDate: '2026-04-03', efforts: 2 }]);
  const packed = JSON.stringify(mine);
  assert.equal(packed.includes('151'), false);
  assert.equal(packed.includes('secret'), false);
  assert.equal(packed.includes('Hidden'), false);
  assert.equal(packed.includes('member_count'), false);
  assert.equal(packed.includes('30623'), false);
  assert.equal(packed.includes('37.83'), false);
  assert.equal(packed.includes('Parkrun'), false);
  const other = await k.strava.routes['GET /api/me/strava'](req('2'));
  assert.equal(other.connected, false);
  assert.deepEqual(other.rides, []);
  assert.deepEqual(other.segments, []);
  assert.equal(await k.strava.callback({ code: 'auth-code', state }), 'expired');
});

test('a refused activity scope stores nothing', async () => {
  const k = kit();
  const { authorizeUrl } = await k.strava.routes['POST /api/me/strava/connect'](req('1'), { consent: true });
  const state = new URL(authorizeUrl).searchParams.get('state');
  assert.equal(await k.strava.callback({ code: 'narrow', state }), 'failed');
  assert.equal((k.db[k.strava.STORE] || {})['1'], undefined);
});

test('disconnect deletes the token and deauthorizes at Strava', async () => {
  const k = kit();
  const { authorizeUrl } = await k.strava.routes['POST /api/me/strava/connect'](req('1'), { consent: true });
  await k.strava.callback({ code: 'auth-code', state: new URL(authorizeUrl).searchParams.get('state') });
  const out = await k.strava.routes['POST /api/me/strava/disconnect'](req('1'), {});
  assert.equal(out.disconnected, true);
  assert.equal(out.revoked, true);
  assert.equal(out.connected, false);
  assert.equal(k.db[k.strava.STORE]['1'], undefined);
  assert.equal(k.calls.some(c => c.url.startsWith('https://www.strava.com/oauth/deauthorize') && c.body.includes('access_token=access-1')), true);
});

test('another club does not count as CRYO-GEN', () => {
  const k = kit();
  const view = k.strava.summarise([{ name: 'X', distance: 1000, moving_time: 60, start_date: '2026-12-01T00:00:00Z', sport_type: 'Ride' }], [{ id: 5, name: 'Elsewhere' }]);
  assert.equal(view.inClub, false);
  assert.equal(view.clubName, null);
  assert.equal(view.rides[0].km, 1);
});

const limited = (retryAfter) => ({
  ok: false, status: 429,
  headers: { get: name => (name === 'retry-after' ? retryAfter : null) },
  json: async () => ({ message: 'Rate Limit Exceeded' }),
});

async function connectRider(k, zwid = '1') {
  const { authorizeUrl } = await k.strava.routes['POST /api/me/strava/connect'](req(zwid), { consent: true });
  await k.strava.callback({ code: 'auth-code', state: new URL(authorizeUrl).searchParams.get('state') });
}

test('a 429 waits, then doubles the wait, and does not call Strava again during it', async () => {
  let fail = true;
  const ok = u => ({ ok: true, status: 200, json: async () => (u.includes('activities') ? activities : u.includes('clubs') ? clubs : starred) });
  const k = kit(undefined, { api: u => (fail ? limited(null) : ok(u)) });
  await connectRider(k);
  const reads = () => k.calls.filter(c => c.url.includes('/api/v3') && !c.url.includes('push_subscriptions')).length;
  const first = await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(first.connected, true);
  assert.match(first.detail, /slow down/);
  assert.equal(reads(), 2);
  await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(reads(), 2);
  k.at(14_000);
  await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(reads(), 2);
  k.at(15_000);
  await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(reads(), 4);
  k.at(44_000);
  await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(reads(), 4);
  fail = false;
  k.at(45_000);
  const back = await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(back.rides.length, 1);
  assert.equal(reads(), 7);
  const cooled = 45_000 + 10 * 60 * 1000;
  fail = true;
  k.at(cooled);
  await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(reads(), 9);
  k.at(cooled + 14_000);
  await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(reads(), 9);
  k.at(cooled + 15_000);
  await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(reads(), 11);
});

test('Retry-After is waited out, and never longer than 15 minutes', async () => {
  const k = kit(undefined, { api: () => limited('120') });
  await connectRider(k);
  const reads = () => k.calls.filter(c => c.url.includes('/api/v3') && !c.url.includes('push_subscriptions')).length;
  await k.strava.routes['GET /api/me/strava'](req('1'));
  k.at(119_000);
  await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(reads(), 2);
  k.at(120_000);
  await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(reads(), 4);
  const huge = kit(undefined, { api: () => limited('86400') });
  await connectRider(huge);
  await huge.strava.routes['GET /api/me/strava'](req('1'));
  huge.at(15 * 60 * 1000 - 1000);
  await huge.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(huge.calls.filter(c => c.url.includes('/api/v3') && !c.url.includes('push_subscriptions')).length, 2);
  huge.at(15 * 60 * 1000);
  await huge.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(huge.calls.filter(c => c.url.includes('/api/v3') && !c.url.includes('push_subscriptions')).length, 4);
});

test('connecting registers the Strava webhook once, and a revoke on Strava deletes the tokens', async () => {
  const k = kit();
  await connectRider(k);
  const posts = k.calls.filter(c => c.url.includes('/push_subscriptions') && c.method === 'POST');
  assert.equal(posts.length, 1);
  assert.match(posts[0].body, /callback_url=https%3A%2F%2Fclub\.cryogen\.team%2Fapi%2Fstrava%2Fwebhook/);
  assert.equal(posts[0].body.includes('csecret'), true);
  const token = new URLSearchParams(posts[0].body).get('verify_token');
  assert.equal(k.strava.webhookHandshake({ 'hub.mode': 'subscribe', 'hub.challenge': 'abc', 'hub.verify_token': 'nope' }), null);
  assert.deepEqual(k.strava.webhookHandshake({ 'hub.mode': 'subscribe', 'hub.challenge': 'abc', 'hub.verify_token': token }), { 'hub.challenge': 'abc' });
  delete k.db['cg:me:strava:push'];
  const mine = await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(k.calls.filter(c => c.url.includes('/push_subscriptions') && c.method === 'POST').length, 2);
  assert.equal(mine.rides.length, 1);
  assert.equal(mine.segmentAccess, false);
  const before = k.calls.filter(c => c.url.includes('/athlete/activities')).length;
  await k.strava.webhookEvent({ object_type: 'activity', aspect_type: 'create', owner_id: 99, updates: {} });
  await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(k.calls.filter(c => c.url.includes('/athlete/activities')).length, before + 1);
  await k.strava.webhookEvent({ object_type: 'athlete', aspect_type: 'update', owner_id: 99, updates: { authorized: 'false' } });
  const gone = await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(gone.connected, false);
  assert.equal(k.db[k.strava.STORE]['1'], undefined);
});

test('linked() tells the cryogen.team Hub only whether a rider connected, nothing else', async () => {
  const k = kit();
  assert.deepEqual(await k.strava.linked('1'), { configured: true, connected: false, connectedAt: null });
  const { authorizeUrl } = await k.strava.routes['POST /api/me/strava/connect'](req('1'), { consent: true });
  await k.strava.callback({ code: 'auth-code', state: new URL(authorizeUrl).searchParams.get('state') });
  const l = await k.strava.linked('1');
  assert.equal(l.connected, true); assert.deepEqual(Object.keys(l).sort(), ['configured', 'connected', 'connectedAt']);
  assert.equal((await k.strava.linked('2')).connected, false);
});

test('the connection list stops at the plan limit, and a new ride is told only to that rider', async () => {
  const noted = [];
  const env = { AUTH_ENC_KEY: 'test-enc-key', STRAVA_CLIENT_ID: 'cid', STRAVA_CLIENT_SECRET: 'csecret', STRAVA_ATHLETE_CAP: '2' };
  const k = kit(env, {
    notify: async (z, text, o) => { noted.push({ z, text, o }); return true; },
    api: u => {
      if (u.includes('/activities/555')) return { ok: true, status: 200, json: async () => ({ name: 'Lunch spin', distance: 12000, moving_time: 1800, start_date: '2026-12-30T12:00:00Z', sport_type: 'Ride' }) };
      if (u.includes('/athlete/activities')) return { ok: true, status: 200, json: async () => activities };
      if (u.includes('/athlete/clubs')) return { ok: true, status: 200, json: async () => clubs };
      if (u.includes('/segments/starred')) return { ok: true, status: 200, json: async () => starred };
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  await connectRider(k, '1');
  await k.strava.webhookEvent({ object_type: 'activity', aspect_type: 'create', object_id: 555, owner_id: 99 });
  assert.equal(noted.length, 1);
  assert.equal(noted[0].z, '1');
  assert.match(noted[0].text, /Lunch spin/);
  assert.equal(noted[0].o.kind, 'strava');
  assert.equal(noted[0].o.key, 'strava:ride:555');
  const mine = await k.strava.routes['GET /api/me/strava'](req('1'));
  assert.equal(mine.arrived.name, 'Lunch spin');
  assert.equal(mine.activityAccess, false);
  await connectRider(k, '2');
  const pub = await k.strava.routes['GET /api/strava/status']({});
  assert.deepEqual(pub.slots, { used: 2, cap: 2, full: true });
  await assert.rejects(() => k.strava.routes['POST /api/me/strava/connect'](req('3'), { consent: true }), e => e.status === 403 && /full/.test(e.message));
  const up = await k.strava.routes['POST /api/me/strava/connect'](req('1'), { consent: true, upgrade: true });
  assert.equal(new URL(up.authorizeUrl).searchParams.get('approval_prompt'), 'force');
  assert.equal((await k.strava.routes['GET /api/me/strava'](req('2'))).arrived, null);
});

test('rides and segments carry a Strava link only when the id is a plain number', () => {
  const st = require('../lib/strava')({ env: {}, redis: async () => [], HttpError: Error, fetchImpl: async () => ({}) });
  const r = st.rideOf({ id: 123456789, name: 'Spin', distance: 20000, moving_time: 3600, start_date: '2026-12-30T08:00:00Z' });
  assert.equal(r.url, 'https://www.strava.com/activities/123456789');
  assert.equal('url' in st.rideOf({ id: '1/../evil', name: 'Spin', distance: 20000, start_date: '2026-12-30T08:00:00Z' }), false);
  assert.equal('url' in st.rideOf({ name: 'Spin', distance: 20000, start_date: '2026-12-30T08:00:00Z' }), false);
  const g = st.segmentOf({ id: 987, name: 'Hill', activity_type: 'Ride', distance: 2700 });
  assert.equal(g.url, 'https://www.strava.com/segments/987');
});
