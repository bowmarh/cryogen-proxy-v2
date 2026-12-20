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
