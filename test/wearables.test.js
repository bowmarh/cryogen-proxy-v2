'use strict';
// Garmin (partner-gated scaffold + OAuth2 PKCE + push/ping webhook) and
// Apple Health Shortcut intake, for club riders and Cadence subscribers.
// Aggregates only; HRV never stored; tokens sealed / hashed; disconnect
// deletes. Honest not-configured state until GARMIN_*/CADENCE_GARMIN_* set.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const createWearables = require('../lib/wearables');

const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };
const NOW = Date.parse('2026-12-20T08:00:00Z');
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function make(env = {}) {
  const hashes = new Map(), strings = new Map();
  const redis = async cmds => cmds.map(([op, key, ...rest]) => {
    if (op === 'HGET') { const h = hashes.get(key); return h && rest[0] in h ? h[rest[0]] : null; }
    if (op === 'HSET') { const h = hashes.get(key) || {}; h[rest[0]] = rest[1]; hashes.set(key, h); return 1; }
    if (op === 'HDEL') { const h = hashes.get(key); if (h) delete h[rest[0]]; return 1; }
    if (op === 'GET') return strings.has(key) ? strings.get(key) : null;
    if (op === 'DEL') { strings.delete(key); return 1; }
    if (op === 'SET') {
      if (rest.includes('NX') && strings.has(key)) return null;
      strings.set(key, rest[0]); return 'OK';
    }
    throw new Error('redis op ' + op);
  });
  hashes.set('cg:coach:consent', { 123: '1' });
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const u = new URL(String(url));
    if (u.pathname === '/di-oauth2-service/oauth/token') {
      const body = new URLSearchParams(opts.body);
      assert.equal(body.get('grant_type'), 'authorization_code');
      assert.ok(body.get('code_verifier'));
      return json({ access_token: 'g-access', refresh_token: 'g-refresh', expires_in: 86400 });
    }
    if (u.pathname === '/wellness-api/rest/user/id') return json({ userId: 'garmin-user-1' });
    if (u.pathname.startsWith('/wellness-api/rest/backfill/')) return json({}, 202);
    if (u.pathname === '/wellness-api/rest/user/registration') return json({}, 204);
    if (u.hostname === 'apis.garmin.com' && u.pathname === '/ping/sleeps') {
      return json([{ userId: 'garmin-user-1', calendarDate: '2026-12-19', durationInSeconds: 7 * 3600, overallSleepScore: { value: 81 }, hrv: 55 }]);
    }
    return json({}, 404);
  };
  const customers = { byToken: async t => (t === 'tok-active'
    ? { email: 'Rider@Example.com', status: 'active' }
    : t === 'tok-frozen' ? { email: 'frozen@example.com', status: 'frozen' } : null) };
  const w = createWearables({ redis, HttpError, customers, fetchImpl,
    memberFromRequest: req => (req && req.zwid ? { zwid: req.zwid } : null),
    signState: p => 'signed:' + p.nonce,
    readState: t => (String(t).startsWith('signed:') ? { nonce: String(t).slice(7) } : null),
    env: { AUTH_ENC_KEY: 'test-enc-key', ...env }, now: () => NOW });
  return { w, hashes, strings, calls };
}
const GARMIN_ENV = { GARMIN_CLIENT_ID: 'club-id', GARMIN_CLIENT_SECRET: 'club-secret',
  CADENCE_GARMIN_CLIENT_ID: 'cad-id', CADENCE_GARMIN_CLIENT_SECRET: 'cad-secret' };

test('garmin honest not-configured until partner credentials set', async () => {
  const { w } = make();
  const pub = await w.routes['GET /api/garmin/status']();
  assert.equal(pub.configured, false);
  assert.match(pub.detail, /Developer Program approval/);
  await assert.rejects(() => w.routes['POST /api/coach/garmin/connect']({ zwid: 123 }, { consent: true }),
    e => e.status === 503);
  const st = await w.garminStatus('cadence', w.cadenceOwner('rider@example.com'));
  assert.equal(st.configured, false); assert.equal(st.connected, false);
});

test('club garmin OAuth PKCE, webhook aggregates only, disconnect deletes', async () => {
  const { w, hashes } = make(GARMIN_ENV);
  await assert.rejects(() => w.routes['POST /api/coach/garmin/connect']({ zwid: 123 }, {}),
    e => e.status === 400); // separate consent required
  const { authorizeUrl } = await w.routes['POST /api/coach/garmin/connect']({ zwid: 123 }, { consent: true });
  const u = new URL(authorizeUrl);
  assert.equal(u.origin + u.pathname, 'https://connect.garmin.com/oauth2Confirm');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://club.cryogen.team/api/garmin/callback');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  const outcome = await w.garminCallback('club', { code: 'code1', state: u.searchParams.get('state') });
  assert.equal(outcome, 'ok');
  assert.equal(await w.garminCallback('club', { code: 'code1', state: u.searchParams.get('state') }), 'expired'); // single use
  const stored = hashes.get('cg:coach:garmin')['123'];
  assert.ok(stored && !stored.includes('g-access')); // sealed, never plaintext
  // Push webhook: sleep + steps kept, HRV/heart-rate dropped.
  const out = await w.garminWebhook('club', {
    sleeps: [{ userId: 'garmin-user-1', calendarDate: '2026-12-20', durationInSeconds: 8 * 3600, overallSleepScore: { value: 90 }, averageHRV: 60 }],
    dailies: [{ userId: 'garmin-user-1', calendarDate: '2026-12-20', steps: 9000, restingHeartRateInBeatsPerMinute: 48 }],
    hrv: [{ userId: 'garmin-user-1', lastNightAvg: 62 }],
  });
  assert.equal(out.accepted, 1);
  const agg = await w.aggregatesFor('club', 123);
  assert.equal(agg.garmin.sleepHours.latest, 8);
  assert.equal(agg.garmin.sleepScore.latest, 90);
  assert.equal(agg.garmin.steps.latest, 9000);
  assert.ok(!JSON.stringify(agg).match(/hrv|heart/i));
  // Unknown user dropped.
  assert.equal((await w.garminWebhook('club', { sleeps: [{ userId: 'nobody', calendarDate: '2026-12-20', durationInSeconds: 3600 }] })).accepted, 0);
  const disc = await w.routes['POST /api/coach/garmin/disconnect']({ zwid: 123 });
  assert.equal(disc.disconnected, true); assert.equal(disc.connected, false);
  assert.equal(await w.aggregatesFor('club', 123), null);
});

test('cadence garmin callback bridge + ping webhook + webhook secret', async () => {
  const { w } = make({ ...GARMIN_ENV, CADENCE_GARMIN_WEBHOOK_SECRET: 'whsec' });
  const { authorizeUrl } = await w.garminConnect('cadence', w.cadenceOwner('rider@example.com'), true);
  const u = new URL(authorizeUrl);
  assert.equal(u.searchParams.get('redirect_uri'), 'https://cadenceclub.coach/api/garmin/callback');
  assert.equal(await w.garminCallback('cadence', { code: 'c', state: u.searchParams.get('state') }), 'ok');
  await assert.rejects(() => w.garminWebhook('cadence', { sleeps: [] }, 'wrong'), e => e.status === 401);
  const out = await w.garminWebhook('cadence',
    { sleeps: [{ userId: 'garmin-user-1', callbackURL: 'https://apis.garmin.com/ping/sleeps' }] }, 'whsec');
  assert.equal(out.accepted, 1);
  const agg = await w.aggregatesFor('cadence', w.cadenceOwner('Rider@Example.com'));
  assert.equal(agg.garmin.sleepHours.latest, 7);
  assert.ok(!JSON.stringify(agg).match(/hrv/i));
});

test('apple health shortcut intake: hashed token, consent, disconnect deletes', async () => {
  const { w, hashes } = make(GARMIN_ENV);
  await assert.rejects(() => w.routes['POST /api/coach/apple-health/connect']({ zwid: 123 }, {}),
    e => e.status === 400);
  const { token, intakeUrl, instructions } = await w.routes['POST /api/coach/apple-health/connect']({ zwid: 123 }, { consent: true });
  assert.match(token, /^ah_/);
  assert.equal(intakeUrl, 'https://club.cryogen.team/api/apple-health/intake');
  assert.ok(instructions.length >= 3);
  assert.ok(!JSON.stringify([...hashes.values()]).includes(token)); // only the hash is stored
  const req = { headers: { authorization: 'Bearer ' + token } };
  const out = await w.routes['POST /api/apple-health/intake'](req,
    { date: '2026-12-20', sleepHours: 7.5, steps: 8000, hrv: 58, heartRate: 50 });
  assert.equal(out.ok, true);
  const agg = await w.aggregatesFor('club', 123);
  assert.equal(agg.appleHealth.sleepHours.latest, 7.5);
  assert.equal(agg.appleHealth.steps.latest, 8000);
  assert.ok(!JSON.stringify(agg).match(/hrv|heart/i));
  await assert.rejects(() => w.routes['POST /api/apple-health/intake']({ headers: { authorization: 'Bearer nope' } }, { sleepHours: 7 }),
    e => e.status === 401);
  await assert.rejects(() => w.routes['POST /api/apple-health/intake'](req, { sleepHours: 99 }),
    e => e.status === 400);
  const disc = await w.routes['POST /api/coach/apple-health/disconnect']({ zwid: 123 });
  assert.equal(disc.connected, false);
  await assert.rejects(() => w.routes['POST /api/apple-health/intake'](req, { sleepHours: 7 }),
    e => e.status === 401); // token dead after disconnect
});

test('cadence apple: active connects, frozen cannot, intake is audience-scoped', async () => {
  const { w } = make(GARMIN_ENV);
  await assert.rejects(() => w.routes['POST /api/cadence/apple-health/connect']({}, { token: 'tok-frozen', consent: true }),
    e => e.status === 403);
  const { token } = await w.routes['POST /api/cadence/apple-health/connect']({}, { token: 'tok-active', consent: true });
  const req = { headers: { authorization: 'Bearer ' + token } };
  assert.equal((await w.routes['POST /api/cadence/apple-health/intake'](req, { date: '2026-12-20', sleepHours: 6.5 })).ok, true);
  await assert.rejects(() => w.routes['POST /api/apple-health/intake'](req, { sleepHours: 6.5 }),
    e => e.status === 401); // cadence token does not work on the club intake
  const st = await w.routes['GET /api/cadence/apple-health/status']({}, undefined, { token: 'tok-active' });
  assert.equal(st.connected, true);
  assert.equal(st.aggregates.sleepHours.latest, 6.5);
});

// ---- Whoop + Polar ---------------------------------------------------------
const WP_ENV = { WHOOP_CLIENT_ID: 'w-club-id', WHOOP_CLIENT_SECRET: 'w-club-secret',
  CADENCE_WHOOP_CLIENT_ID: 'w-cad-id', CADENCE_WHOOP_CLIENT_SECRET: 'w-cad-secret',
  POLAR_CLIENT_ID: 'p-club-id', POLAR_CLIENT_SECRET: 'p-club-secret',
  CADENCE_POLAR_CLIENT_ID: 'p-cad-id', CADENCE_POLAR_CLIENT_SECRET: 'p-cad-secret',
  HUAWEI_CLIENT_ID: 'h-club-id', HUAWEI_CLIENT_SECRET: 'h-club-secret',
  CADENCE_HUAWEI_CLIENT_ID: 'h-cad-id', CADENCE_HUAWEI_CLIENT_SECRET: 'h-cad-secret' };

function makeProviders(env = WP_ENV) {
  const hashes = new Map(), strings = new Map(), calls = [];
  const redis = async cmds => cmds.map(([op, key, ...rest]) => {
    if (op === 'HGET') { const h = hashes.get(key); return h && rest[0] in h ? h[rest[0]] : null; }
    if (op === 'HSET') { const h = hashes.get(key) || {}; h[rest[0]] = rest[1]; hashes.set(key, h); return 1; }
    if (op === 'HDEL') { const h = hashes.get(key); if (h) delete h[rest[0]]; return 1; }
    if (op === 'GET') return strings.has(key) ? strings.get(key) : null;
    if (op === 'DEL') { strings.delete(key); return 1; }
    if (op === 'SET') { if (rest.includes('NX') && strings.has(key)) return null; strings.set(key, rest[0]); return 'OK'; }
    throw new Error('redis op ' + op);
  });
  hashes.set('cg:coach:consent', { 123: '1' });
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const u = new URL(String(url));
    if (u.hostname === 'api.prod.whoop.com' && u.pathname === '/oauth/oauth2/token') {
      const body = new URLSearchParams(opts.body);
      if (body.get('grant_type') === 'refresh_token') {
        assert.equal(body.get('scope'), 'offline');
        return json({ access_token: 'w-access-2', refresh_token: 'w-refresh-2', expires_in: 3600 });
      }
      assert.equal(body.get('grant_type'), 'authorization_code');
      assert.ok(body.get('client_id')); assert.ok(body.get('client_secret'));
      return json({ access_token: 'w-access', refresh_token: 'w-refresh', expires_in: 3600 });
    }
    if (u.hostname === 'api.prod.whoop.com' && u.pathname === '/developer/v2/recovery') {
      return json({ records: [{ created_at: '2026-12-20T07:00:00Z', score_state: 'SCORED',
        score: { recovery_score: 82, hrv_rmssd_milli: 61, resting_heart_rate: 47, spo2_percentage: 97 } },
        { created_at: '2026-12-19T07:00:00Z', score_state: 'PENDING_SCORE', score: null }] });
    }
    if (u.hostname === 'api.prod.whoop.com' && u.pathname === '/developer/v2/activity/sleep') {
      return json({ records: [{ end: '2026-12-20T06:30:00Z', nap: false, score_state: 'SCORED',
        score: { sleep_performance_percentage: 91, respiratory_rate: 14,
          stage_summary: { total_light_sleep_time_milli: 4 * 3600000, total_slow_wave_sleep_time_milli: 1.5 * 3600000,
            total_rem_sleep_time_milli: 2 * 3600000, total_awake_time_milli: 1800000 } } },
        { end: '2026-12-20T15:00:00Z', nap: true, score_state: 'SCORED',
          score: { sleep_performance_percentage: 50, stage_summary: { total_light_sleep_time_milli: 3600000 } } }] });
    }
    if (u.hostname === 'api.prod.whoop.com' && u.pathname === '/developer/v2/user/access') {
      assert.equal(opts.method, 'DELETE'); return json({}, 204);
    }
    if (u.hostname === 'polarremote.com' && u.pathname === '/v2/oauth2/token') {
      assert.match(opts.headers.Authorization, /^Basic /);
      const body = new URLSearchParams(opts.body);
      assert.equal(body.get('grant_type'), 'authorization_code');
      return json({ access_token: 'p-access', token_type: 'bearer', expires_in: 31535999, x_user_id: 4242 });
    }
    if (u.hostname === 'www.polaraccesslink.com' && u.pathname === '/v3/users' && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      assert.ok(body['member-id'] && !/123|example/i.test(body['member-id'])); // opaque, no zwid/email
      return json({ 'polar-user-id': 4242, 'member-id': body['member-id'], 'first-name': 'Nope', weight: 70 });
    }
    if (u.hostname === 'www.polaraccesslink.com' && u.pathname === '/v3/users/sleep') {
      return json({ nights: [{ date: '2026-12-20', light_sleep: 14400, deep_sleep: 5400, rem_sleep: 7200,
        unrecognized_sleep_stage: 0, sleep_score: 84, heart_rate_samples: { '00:41': 50 } }] });
    }
    if (u.hostname === 'www.polaraccesslink.com' && u.pathname === '/v3/users/nightly-recharge') {
      return json({ recharges: [{ date: '2026-12-20', nightly_recharge_status: 5,
        heart_rate_variability_avg: 55, hrv_samples: { '00:41': 55 }, heart_rate_avg: 48 }] });
    }
    if (u.hostname === 'www.polaraccesslink.com' && u.pathname === '/v3/users/4242' && opts.method === 'DELETE') {
      return json({}, 204);
    }
    if (u.hostname === 'oauth-login.cloud.huawei.com' && u.pathname === '/oauth2/v3/token') {
      const body = new URLSearchParams(opts.body);
      assert.ok(['authorization_code', 'refresh_token'].includes(body.get('grant_type')));
      assert.ok(body.get('client_id')); assert.ok(body.get('client_secret'));
      return json({ access_token: 'h-access', refresh_token: 'h-refresh', expires_in: 3600 });
    }
    if (u.hostname === 'health-api.cloud.huawei.com' && u.pathname === '/healthkit/v2/healthRecords') {
      assert.equal(u.searchParams.get('dataType'), 'com.huawei.health.record.sleep');
      assert.ok(opts.headers['x-client-id']);
      return json({ healthRecords: [{ wakeup_time: Date.parse('2026-12-20T06:30:00Z'),
        all_sleep_time: 450, sleep_score: 88, hrv: 61, heart_rate: 47, spo2: 97 }] });
    }
    return json({}, 404);
  };
  const customers = { byToken: async t => (t === 'tok-active'
    ? { email: 'Rider@Example.com', status: 'active' }
    : t === 'tok-frozen' ? { email: 'frozen@example.com', status: 'frozen' } : null) };
  const w = createWearables({ redis, HttpError, customers, fetchImpl,
    memberFromRequest: req => (req && req.zwid ? { zwid: req.zwid } : null),
    signState: p => 'signed:' + p.nonce,
    readState: t => (String(t).startsWith('signed:') ? { nonce: String(t).slice(7) } : null),
    env: { AUTH_ENC_KEY: 'test-enc-key', ...env }, now: () => NOW });
  return { w, hashes, strings, calls };
}

test('whoop/polar honest not-configured until env set', async () => {
  const { w } = makeProviders({});
  for (const prov of ['whoop', 'polar']) {
    const pub = await w.routes[`GET /api/${prov}/status`]();
    assert.equal(pub.configured, false); assert.equal(pub.hrvStored, false);
    await assert.rejects(() => w.routes[`POST /api/coach/${prov}/connect`]({ zwid: 123 }, { consent: true }),
      e => e.status === 503);
    assert.equal(await w.providerCallback('club', prov, { code: 'x', state: 'y' }), 'not_configured');
  }
});

test('club whoop OAuth: 8-char state, minimal scopes, aggregates only, disconnect revokes+deletes', async () => {
  const { w, hashes, calls } = makeProviders();
  await assert.rejects(() => w.routes['POST /api/coach/whoop/connect']({ zwid: 123 }, {}), e => e.status === 400);
  await assert.rejects(() => w.routes['POST /api/coach/whoop/connect']({ zwid: 999 }, { consent: true }), e => e.status === 403);
  const { authorizeUrl } = await w.routes['POST /api/coach/whoop/connect']({ zwid: 123 }, { consent: true });
  const u = new URL(authorizeUrl);
  assert.equal(u.origin + u.pathname, 'https://api.prod.whoop.com/oauth/oauth2/auth');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://club.cryogen.team/api/whoop/callback');
  assert.equal(u.searchParams.get('scope'), 'read:recovery read:sleep offline');
  assert.equal(u.searchParams.get('state').length, 8); // Whoop requirement
  assert.equal(await w.providerCallback('club', 'whoop', { code: 'c1', state: u.searchParams.get('state') }), 'ok');
  assert.equal(await w.providerCallback('club', 'whoop', { code: 'c1', state: u.searchParams.get('state') }), 'expired');
  const stored = hashes.get('cg:coach:whoop')['123'];
  assert.ok(stored && !stored.includes('w-access')); // sealed
  const agg = await w.aggregatesFor('club', 123);
  assert.equal(agg.whoop.readiness.latest, 82);
  assert.equal(agg.whoop.sleepHours.latest, 7.5);
  assert.equal(agg.whoop.sleepScore.latest, 91);
  assert.ok(!JSON.stringify(agg).match(/hrv|heart|spo2|respiratory/i));
  const disc = await w.routes['POST /api/coach/whoop/disconnect']({ zwid: 123 });
  assert.equal(disc.disconnected, true); assert.equal(disc.revoked, true); assert.equal(disc.connected, false);
  assert.ok(calls.some(c => c.url.includes('/developer/v2/user/access') && c.opts.method === 'DELETE'));
  assert.equal(await w.aggregatesFor('club', 123), null);
});

test('cadence whoop uses separate app + cadenceclub.coach redirect', async () => {
  const { w } = makeProviders();
  const { authorizeUrl } = await w.providerConnect('cadence', 'whoop', w.cadenceOwner('rider@example.com'), true);
  const u = new URL(authorizeUrl);
  assert.equal(u.searchParams.get('client_id'), 'w-cad-id');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://cadenceclub.coach/api/whoop/callback');
  assert.equal(await w.providerCallback('cadence', 'whoop', { code: 'c', state: u.searchParams.get('state') }), 'ok');
  const st = await w.routes['GET /api/cadence/whoop/status']({}, undefined, { token: 'tok-active' });
  assert.equal(st.connected, true); assert.equal(st.aggregates.readiness.latest, 82);
});

test('club polar OAuth: read_all scope, register user, aggregates only, disconnect de-registers', async () => {
  const { w, hashes, calls } = makeProviders();
  await assert.rejects(() => w.routes['POST /api/coach/polar/connect']({ zwid: 123 }, {}), e => e.status === 400);
  const { authorizeUrl } = await w.routes['POST /api/coach/polar/connect']({ zwid: 123 }, { consent: true });
  const u = new URL(authorizeUrl);
  assert.equal(u.origin + u.pathname, 'https://flow.polar.com/oauth2/authorization');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://club.cryogen.team/api/polar/callback');
  assert.equal(u.searchParams.get('scope'), 'accesslink.read_all');
  assert.equal(await w.providerCallback('club', 'polar', { code: 'c1', state: u.searchParams.get('state') }), 'ok');
  const stored = hashes.get('cg:coach:polar')['123'];
  assert.ok(stored && !stored.includes('p-access') && !stored.includes('Nope')); // sealed, profile discarded
  const agg = await w.aggregatesFor('club', 123);
  assert.equal(agg.polar.sleepHours.latest, 7.5);
  assert.equal(agg.polar.sleepScore.latest, 84);
  assert.equal(agg.polar.rechargeStatus.latest, 5);
  assert.ok(!JSON.stringify(agg).match(/hrv|heart/i));
  const disc = await w.routes['POST /api/coach/polar/disconnect']({ zwid: 123 });
  assert.equal(disc.revoked, true); assert.equal(disc.connected, false);
  assert.ok(calls.some(c => c.url.endsWith('/v3/users/4242') && c.opts.method === 'DELETE'));
});

test('cadence polar separate app/redirect; frozen cannot sync', async () => {
  const { w } = makeProviders();
  const { authorizeUrl } = await w.providerConnect('cadence', 'polar', w.cadenceOwner('rider@example.com'), true);
  const u = new URL(authorizeUrl);
  assert.equal(u.searchParams.get('client_id'), 'p-cad-id');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://cadenceclub.coach/api/polar/callback');
  assert.equal(await w.providerCallback('cadence', 'polar', { code: 'c', state: u.searchParams.get('state') }), 'ok');
  const st = await w.routes['GET /api/cadence/polar/status']({}, undefined, { token: 'tok-active' });
  assert.equal(st.connected, true); assert.equal(st.aggregates.sleepScore.latest, 84);
  await assert.rejects(() => w.routes['POST /api/cadence/polar/sync']({}, { token: 'tok-frozen' }), e => e.status === 403);
  const disc = await w.routes['POST /api/cadence/polar/disconnect']({}, { token: 'tok-active' });
  assert.equal(disc.connected, false);
});

// ---- Easier Apple setup + admin setup guides -------------------------------
test('apple guided setup: 3 steps, honest signed note, token once in own QR/download only', async () => {
  const { w, hashes } = make(GARMIN_ENV);
  const before = await w.routes['GET /api/coach/apple-health']({ zwid: 123 });
  assert.equal(before.setup.steps.length, 3);
  assert.equal(before.setup.signedShortcut.available, false);
  assert.match(before.setup.signedShortcut.note, /signed shortcuts.*Mac signed into iCloud/);
  assert.match(before.setup.honestNote, /no web API/);
  assert.equal(before.setup.qrSvg, null); // no install link, no token: no QR
  assert.equal(before.setup.downloadText, null);
  const d = await w.routes['POST /api/coach/apple-health/connect']({ zwid: 123 }, { consent: true });
  assert.equal(d.setup.steps.length, 3);
  assert.equal(d.setup.deepLinks.createShortcut, 'shortcuts://create-shortcut');
  assert.match(d.setup.deepLinks.runShortcut, /^shortcuts:\/\/run-shortcut\?name=/);
  assert.equal(d.setup.copyPaste.intakeUrl, 'https://club.cryogen.team/api/apple-health/intake');
  assert.equal(d.setup.copyPaste.authorization, 'Bearer ' + d.token);
  assert.match(d.setup.qrSvg, /^<svg/); assert.equal(d.setup.qrKind, 'own-token-setup');
  assert.ok(d.setup.downloadText.includes(d.token)); // own download only
  assert.ok(!JSON.stringify([...hashes.values()]).includes(d.token)); // still hash-only at rest
  const st = await w.routes['GET /api/coach/apple-health']({ zwid: 123 });
  assert.ok(!JSON.stringify(st).includes(d.token)); // status never re-shows the token
  assert.equal(st.setup.downloadText, null);
  assert.equal(st.lastSyncAt, null);
  // Test-sync ping proves the token and stores nothing.
  const req = { headers: { authorization: 'Bearer ' + d.token } };
  const ping = await w.routes['POST /api/apple-health/intake'](req, { test: true });
  assert.deepEqual([ping.ok, ping.test, ping.stored], [true, true, false]);
  assert.equal((await w.routes['GET /api/coach/apple-health']({ zwid: 123 })).lastSyncAt, null);
  assert.equal(await w.aggregatesFor('club', 123), null);
  await w.routes['POST /api/apple-health/intake'](req, { date: '2026-12-20', sleepHours: 7, steps: 5000 });
  const after = await w.routes['GET /api/coach/apple-health']({ zwid: 123 });
  assert.ok(after.lastSyncAt); // real run shows as last received
  const ping2 = await w.routes['POST /api/apple-health/intake'](req, { test: true });
  assert.equal(ping2.lastSyncAt, after.lastSyncAt);
});

test('apple one-tap install only from a genuine shared iCloud shortcut link', async () => {
  const good = make({ ...GARMIN_ENV, APPLE_SHORTCUT_ICLOUD_URL: 'https://www.icloud.com/shortcuts/abc123XYZ' });
  const st = await good.w.routes['GET /api/coach/apple-health']({ zwid: 123 });
  assert.equal(st.setup.signedShortcut.available, true);
  assert.equal(st.setup.signedShortcut.installUrl, 'https://www.icloud.com/shortcuts/abc123XYZ');
  assert.match(st.setup.qrSvg, /^<svg/); assert.equal(st.setup.qrKind, 'install-link');
  assert.match(st.setup.signedShortcut.note, /contains no token/);
  const bad = make({ ...GARMIN_ENV, APPLE_SHORTCUT_ICLOUD_URL: 'https://example.com/shortcuts/abc' });
  const st2 = await bad.w.routes['GET /api/coach/apple-health']({ zwid: 123 });
  assert.equal(st2.setup.signedShortcut.available, false);
  assert.equal(st2.setup.qrSvg, null);
});

test('setup guides: exact club redirects, portal links and env names', async () => {
  const { w } = make(GARMIN_ENV);
  const g = (await w.routes['GET /api/coach/garmin']({ zwid: 123 })).setupGuide;
  assert.equal(g.redirectUri, 'https://club.cryogen.team/api/garmin/callback');
  assert.equal(g.webhookUrl, 'https://club.cryogen.team/api/garmin/webhook');
  assert.equal(g.portalUrl, 'https://developer.garmin.com/gc-developer-program/');
  assert.ok(g.envNames.some(x => x.startsWith('GARMIN_CLIENT_ID')));
  assert.ok(g.envNames.some(x => x.startsWith('GARMIN_CLIENT_SECRET')));
  assert.ok(!JSON.stringify(g).includes('club-secret')); // names only, never values
  const whoop = (await w.routes['GET /api/whoop/status']()).setupGuide;
  assert.equal(whoop.redirectUri, 'https://club.cryogen.team/api/whoop/callback');
  assert.equal(whoop.portalUrl, 'https://developer-dashboard.whoop.com');
  assert.ok(whoop.envNames.some(x => x.startsWith('WHOOP_CLIENT_ID')));
  assert.match(whoop.steps.join(' '), /read:recovery, read:sleep and offline/);
  const polar = (await w.routes['GET /api/polar/status']()).setupGuide;
  assert.equal(polar.redirectUri, 'https://club.cryogen.team/api/polar/callback');
  assert.equal(polar.portalUrl, 'https://admin.polaraccesslink.com');
  assert.ok(polar.envNames.some(x => x.startsWith('POLAR_CLIENT_SECRET')));
  // Cadence twins: separate apps, cadenceclub.coach redirects, CADENCE_ env.
  const cg = w.garminSetupGuide('cadence');
  assert.equal(cg.redirectUri, 'https://cadenceclub.coach/api/garmin/callback');
  assert.ok(cg.envNames.some(x => x.startsWith('CADENCE_GARMIN_CLIENT_ID')));
  assert.equal(w.providerSetupGuide('cadence', 'whoop').redirectUri, 'https://cadenceclub.coach/api/whoop/callback');
  assert.equal(w.providerSetupGuide('cadence', 'polar').redirectUri, 'https://cadenceclub.coach/api/polar/callback');
});

test('coach page: apple 3-step card, test sync and admin guides are wired', () => {
  const fs = require('node:fs'), path = require('node:path');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'coach.js'), 'utf8');
  for (const needle of ['Install Shortcut (one tap)', 'Open Shortcuts to create it', 'Test sync',
    'Download my setup file', 'coachAppleCopy', 'coachAppleTest', 'Setting up', 'admin guide',
    'Exact redirect URI to register', 'hPanel env names', 'shown once'])
    assert.ok(ui.includes(needle), needle);
  assert.ok(!ui.includes('localStorage.setItem(\'cg:apple')); // token never persisted in the browser
});

// ---- Huawei Health + Android Health Connect --------------------------------
test('huawei honest not-configured until Health Service Kit approval + env set', async () => {
  const { w } = makeProviders({});
  const pub = await w.routes['GET /api/huawei/status']();
  assert.equal(pub.configured, false); assert.equal(pub.hrvStored, false);
  assert.match(pub.detail, /Health Service Kit approval/);
  assert.equal(pub.scope, 'openid https://www.huawei.com/healthkit/sleep.read');
  assert.equal(pub.setupGuide.redirectUri, 'https://club.cryogen.team/api/huawei/callback');
  assert.ok(pub.setupGuide.envNames.some(x => x.startsWith('HUAWEI_CLIENT_ID')));
  assert.ok(pub.setupGuide.envNames.some(x => x.startsWith('HUAWEI_CLIENT_SECRET')));
  await assert.rejects(() => w.routes['POST /api/coach/huawei/connect']({ zwid: 123 }, { consent: true }),
    e => e.status === 503);
  assert.equal(await w.providerCallback('club', 'huawei', { code: 'x', state: 'y' }), 'not_configured');
  assert.equal(w.providerSetupGuide('cadence', 'huawei').redirectUri, 'https://cadenceclub.coach/api/huawei/callback');
  assert.ok(w.providerSetupGuide('cadence', 'huawei').envNames.some(x => x.startsWith('CADENCE_HUAWEI_CLIENT_SECRET')));
});

test('club huawei OAuth: sleep.read only, offline, aggregates only, disconnect deletes', async () => {
  const { w, hashes, calls } = makeProviders();
  await assert.rejects(() => w.routes['POST /api/coach/huawei/connect']({ zwid: 123 }, {}), e => e.status === 400);
  await assert.rejects(() => w.routes['POST /api/coach/huawei/connect']({ zwid: 999 }, { consent: true }), e => e.status === 403);
  const { authorizeUrl } = await w.routes['POST /api/coach/huawei/connect']({ zwid: 123 }, { consent: true });
  const u = new URL(authorizeUrl);
  assert.equal(u.origin + u.pathname, 'https://oauth-login.cloud.huawei.com/oauth2/v3/authorize');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://club.cryogen.team/api/huawei/callback');
  assert.equal(u.searchParams.get('scope'), 'openid https://www.huawei.com/healthkit/sleep.read');
  assert.ok(!u.searchParams.get('scope').match(/heartrate|hrv/i));
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(await w.providerCallback('club', 'huawei', { code: 'c1', state: u.searchParams.get('state') }), 'ok');
  assert.equal(await w.providerCallback('club', 'huawei', { code: 'c1', state: u.searchParams.get('state') }), 'expired');
  const stored = hashes.get('cg:coach:huawei')['123'];
  assert.ok(stored && !stored.includes('h-access')); // sealed, never plaintext
  assert.ok(calls.some(c => c.url.includes('health-api.cloud.huawei.com/healthkit/v2/healthRecords')
    && c.url.includes('com.huawei.health.record.sleep') && c.opts.headers['x-client-id'] === 'h-club-id'));
  const agg = await w.aggregatesFor('club', 123);
  assert.equal(agg.huawei.sleepHours.latest, 7.5);
  assert.equal(agg.huawei.sleepScore.latest, 88);
  assert.ok(!JSON.stringify(agg).match(/hrv|heart|spo2/i));
  const disc = await w.routes['POST /api/coach/huawei/disconnect']({ zwid: 123 });
  assert.equal(disc.disconnected, true); assert.equal(disc.connected, false);
  assert.equal(await w.aggregatesFor('club', 123), null);
});

test('cadence huawei separate app/redirect; frozen cannot sync', async () => {
  const { w } = makeProviders();
  const { authorizeUrl } = await w.providerConnect('cadence', 'huawei', w.cadenceOwner('rider@example.com'), true);
  const u = new URL(authorizeUrl);
  assert.equal(u.searchParams.get('client_id'), 'h-cad-id');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://cadenceclub.coach/api/huawei/callback');
  assert.equal(await w.providerCallback('cadence', 'huawei', { code: 'c', state: u.searchParams.get('state') }), 'ok');
  const st = await w.routes['GET /api/cadence/huawei/status']({}, undefined, { token: 'tok-active' });
  assert.equal(st.connected, true); assert.equal(st.aggregates.sleepHours.latest, 7.5);
  await assert.rejects(() => w.routes['POST /api/cadence/huawei/sync']({}, { token: 'tok-frozen' }), e => e.status === 403);
  const disc = await w.routes['POST /api/cadence/huawei/disconnect']({}, { token: 'tok-active' });
  assert.equal(disc.connected, false);
});

test('health connect guided intake: hashed audience token, test-sync, HRV ignored, disconnect deletes', async () => {
  const { w, hashes } = make(GARMIN_ENV);
  const pub = await w.routes['GET /api/health-connect/status']();
  assert.equal(pub.hrvStored, false); assert.match(pub.detail, /no web API/);
  await assert.rejects(() => w.routes['POST /api/coach/health-connect/connect']({ zwid: 123 }, {}), e => e.status === 400);
  await assert.rejects(() => w.routes['POST /api/coach/health-connect/connect']({ zwid: 999 }, { consent: true }), e => e.status === 403);
  const d = await w.routes['POST /api/coach/health-connect/connect']({ zwid: 123 }, { consent: true });
  assert.match(d.token, /^hc_/);
  assert.equal(d.intakeUrl, 'https://club.cryogen.team/api/health-connect/intake');
  assert.equal(d.setup.steps.length, 3);
  assert.match(d.setup.honestNote, /no web API/);
  assert.match(d.setup.qrSvg, /^<svg/);
  assert.ok(d.setup.downloadText.includes(d.token)); // own download only
  assert.ok(!JSON.stringify([...hashes.values()]).includes(d.token)); // hash-only at rest
  const st = await w.routes['GET /api/coach/health-connect']({ zwid: 123 });
  assert.ok(!JSON.stringify(st).includes(d.token)); // status never re-shows it
  const req = { headers: { authorization: 'Bearer ' + d.token } };
  const ping = await w.routes['POST /api/health-connect/intake'](req, { test: true });
  assert.deepEqual([ping.ok, ping.test, ping.stored, ping.hrvStored], [true, true, false, false]);
  assert.equal(await w.aggregatesFor('club', 123), null); // test stored nothing
  const out = await w.routes['POST /api/health-connect/intake'](req,
    { date: '2026-12-20', sleepHours: 7.5, sleepScore: 86, readiness: 80, hrv: 58, heartRate: 50, steps: 9000 });
  assert.equal(out.ok, true);
  const agg = await w.aggregatesFor('club', 123);
  assert.equal(agg.healthConnect.sleepHours.latest, 7.5);
  assert.equal(agg.healthConnect.sleepScore.latest, 86);
  assert.equal(agg.healthConnect.readiness.latest, 80);
  assert.equal(agg.healthConnect.steps, null); // sleep/readiness only
  assert.ok(!JSON.stringify(agg).match(/hrv|heart/i));
  await assert.rejects(() => w.routes['POST /api/cadence/health-connect/intake'](req, { sleepHours: 7 }),
    e => e.status === 401); // club token does not work on the Cadence intake
  await assert.rejects(() => w.routes['POST /api/health-connect/intake'](req, { sleepHours: 99 }), e => e.status === 400);
  const disc = await w.routes['POST /api/coach/health-connect/disconnect']({ zwid: 123 });
  assert.equal(disc.connected, false);
  await assert.rejects(() => w.routes['POST /api/health-connect/intake'](req, { sleepHours: 7 }), e => e.status === 401);
});

test('cadence health connect: active connects, frozen cannot, intake audience-scoped', async () => {
  const { w } = make(GARMIN_ENV);
  await assert.rejects(() => w.routes['POST /api/cadence/health-connect/connect']({}, { token: 'tok-frozen', consent: true }),
    e => e.status === 403);
  const { token, intakeUrl } = await w.routes['POST /api/cadence/health-connect/connect']({}, { token: 'tok-active', consent: true });
  assert.equal(intakeUrl, 'https://club.cryogen.team/api/cadence/health-connect/intake');
  const req = { headers: { authorization: 'Bearer ' + token } };
  assert.equal((await w.routes['POST /api/cadence/health-connect/intake'](req, { test: true })).stored, false);
  assert.equal((await w.routes['POST /api/cadence/health-connect/intake'](req, { date: '2026-12-20', sleepHours: 6.5, readiness: 72 })).ok, true);
  await assert.rejects(() => w.routes['POST /api/health-connect/intake'](req, { sleepHours: 6.5 }), e => e.status === 401);
  const st = await w.routes['GET /api/cadence/health-connect/status']({}, undefined, { token: 'tok-active' });
  assert.equal(st.connected, true); assert.equal(st.aggregates.sleepHours.latest, 6.5);
  const disc = await w.routes['POST /api/cadence/health-connect/disconnect']({}, { token: 'tok-active' });
  assert.equal(disc.connected, false);
});

test('coach page: huawei + health connect cards wired, shell bumped', () => {
  const fs = require('node:fs'), path = require('node:path');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'coach.js'), 'utf8');
  for (const needle of ["providerCard('huawei'", 'healthConnectCard()', 'Android Health Connect',
    'coachHcConnect', 'coachHcTest', 'coachHcImport', 'Manual import', '/api/coach/health-connect'])
    assert.ok(ui.includes(needle), needle);
  const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  assert.match(sw, /SHELL_VERSION = '\d+'/);
  const idx = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.match(idx, /\?v=\d+/);   // the exact number is checked against sw.js in pwa.test.js
});

test('cadence garmin/whoop/polar public-status is honest configured:false with Cadence env names', async () => {
  const { w } = make();
  for (const [prov, envName, redirect] of [
    ['garmin', 'CADENCE_GARMIN_CLIENT_ID', 'https://cadenceclub.coach/api/garmin/callback'],
    ['whoop', 'CADENCE_WHOOP_CLIENT_ID', 'https://cadenceclub.coach/api/whoop/callback'],
    ['polar', 'CADENCE_POLAR_CLIENT_ID', 'https://cadenceclub.coach/api/polar/callback'],
  ]) {
    const pub = await w.routes[`GET /api/cadence/${prov}/public-status`]();
    assert.equal(pub.configured, false, prov);
    assert.equal(pub.hrvStored, false, prov);
    assert.match(JSON.stringify(pub.setupGuide), new RegExp(envName), prov);
    assert.equal(pub.setupGuide.redirectUri, redirect, prov);
    assert.match(pub.detail, /not configured yet/, prov);
  }
});
