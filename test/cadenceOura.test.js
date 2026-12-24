'use strict';
// Cadence Oura OAuth: daily scope only, explicit consent, sealed tokens
// keyed to the Cadence subscriber (personal token link), readiness/sleep
// aggregates only (no HRV anywhere), disconnect deletes. The registered
// redirect URI is the cadenceclub.coach bridge; the exchange happens here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const h = require('./helpers');

h.setEnv({});

const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };
const NOW = Date.parse('2026-12-20T08:00:00Z');
const ENV = {
  CADENCE_OURA_CLIENT_ID: 'cadence-client',
  CADENCE_OURA_CLIENT_SECRET: 'cadence-secret',
  AUTH_ENC_KEY: 'test-enc-key',
};

function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function make(overrides = {}) {
  const db = {};
  const redis = async cmds => cmds.map(c => h.redisRun(db, c));
  const people = {
    'tok-active': { email: 'Rider@Example.com', slug: 'rider', status: 'active', athleteId: 'i111' },
    'tok-trial': { email: 'trial@example.com', slug: 'trial', status: 'trialing', athleteId: null },
    'tok-frozen': { email: 'frozen@example.com', slug: 'frozen', status: 'frozen', athleteId: 'i222' },
  };
  const customers = {
    byToken: async t => people[t] || null,
    get: async email => Object.values(people)
      .find(c => c.email.toLowerCase() === String(email).toLowerCase()) || null,
    list: async () => Object.values(people),
  };
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const u = new URL(String(url));
    if (u.pathname === '/oauth/token') {
      const body = new URLSearchParams(opts.body);
      if (body.get('grant_type') === 'refresh_token') {
        return json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 2592000, scope: 'daily' });
      }
      return json({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 2592000, scope: 'daily' });
    }
    if (u.pathname === '/oauth/revoke') return json({}, 200);
    if (u.pathname.endsWith('/daily_readiness')) {
      return json({ data: [
        { day: '2026-12-19', score: 71, contributors: { hrv_balance: 80 }, temperature_deviation: 0.1 },
        { day: '2026-12-20', score: 82, contributors: { hrv_balance: 90 } },
      ] });
    }
    if (u.pathname.endsWith('/daily_sleep')) {
      return json({ data: [
        { day: '2026-12-19', score: 77, contributors: { total_sleep: 70 } },
        { day: '2026-12-20', score: 88, contributors: { total_sleep: 92 } },
      ] });
    }
    if (u.pathname.endsWith('/sleep')) {
      return json({ data: [
        { day: '2026-12-20', type: 'long_sleep', total_sleep_duration: 27000, average_hrv: 42, average_heart_rate: 48 },
        { day: '2026-12-20', type: 'late_nap', total_sleep_duration: 1800, average_hrv: 30 },
        { day: '2026-12-19', type: 'long_sleep', total_sleep_duration: 25200, average_hrv: 39 },
      ] });
    }
    return json({}, 404);
  };
  const oura = require('../lib/cadenceOura')({
    redis, HttpError, customers, fetchImpl, env: { ...ENV }, now: () => NOW, ...overrides,
  });
  return { oura, db, calls, people };
}

async function connect(oura, people) {
  const url = new URL(await oura.connectUrl(people['tok-active'], { consent: '1' }));
  const outcome = await oura.callback({ code: 'auth-code', state: url.searchParams.get('state') });
  return { url, outcome };
}

test('not configured without the Cadence Oura env: honest status, connect refused', async () => {
  const { oura } = make({ env: { AUTH_ENC_KEY: 'x' } });
  assert.equal(oura.configured(), false);
  const status = await oura.routes['GET /api/cadence/oura/status']({}, undefined, { token: 'tok-active' });
  assert.deepEqual(
    { configured: status.configured, connected: status.connected, scope: status.scope },
    { configured: false, connected: false, scope: 'daily' });
  await assert.rejects(
    () => oura.connectUrl({ email: 'rider@example.com', status: 'active' }, { consent: '1' }),
    e => e.status === 503 && /not switched on yet/.test(e.message));
  assert.equal(await oura.callback({ code: 'x', state: 'y'.repeat(30) }), 'failed');
});

test('connect needs consent and an active/trialing subscriber; authorize URL is daily + PKCE + bridge redirect', async () => {
  const { oura, people } = make();
  await assert.rejects(() => oura.connectUrl(people['tok-active'], {}),
    e => e.status === 400 && /consent/.test(e.message));
  await assert.rejects(() => oura.connectUrl(people['tok-frozen'], { consent: '1' }),
    e => e.status === 403 && /paused/.test(e.message));
  const url = new URL(await oura.connectUrl(people['tok-trial'], { consent: '1' }));
  assert.equal(url.origin + url.pathname, 'https://cloud.ouraring.com/oauth/authorize');
  assert.equal(url.searchParams.get('client_id'), 'cadence-client');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://cadenceclub.coach/api/oura/callback');
  assert.equal(url.searchParams.get('scope'), 'daily');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(url.searchParams.get('code_challenge'));
  assert.ok(!url.toString().includes('cadence-secret'));
  assert.ok(!url.toString().includes('trial@example.com'));   // identity stays server-side
});

test('callback exchanges with the registered redirect, seals tokens, syncs aggregates with no HRV stored', async () => {
  const { oura, db, calls, people } = make();
  const { outcome } = await connect(oura, people);
  assert.equal(outcome, 'connected');

  const tokenCall = calls.find(c => c.url.includes('/oauth/token'));
  const body = new URLSearchParams(tokenCall.opts.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('redirect_uri'), 'https://cadenceclub.coach/api/oura/callback');
  assert.ok(body.get('code_verifier'));
  assert.match(tokenCall.opts.headers.Authorization, /^Basic /);

  const stored = JSON.stringify(db);
  assert.ok(!stored.includes('access-1') && !stored.includes('refresh-1'), 'tokens sealed, never plaintext');
  // Look for stored field NAMES, not the letters anywhere: sealed tokens are random text and would sometimes contain "hrv" by chance.
  assert.ok(!/"[a-z_]*(hrv|average_heart|temperature)[a-z_]*"\s*:/i.test(stored), 'no HRV/HR/temperature persisted');
  assert.ok(!stored.includes('Rider@Example.com'), 'keyed by email hash');

  const status = await oura.routes['GET /api/cadence/oura/status']({}, undefined, { token: 'tok-active' });
  assert.equal(status.configured, true);
  assert.equal(status.connected, true);
  assert.ok(status.consentAt && status.connectedAt && status.lastSyncAt);
  assert.deepEqual(status.latest,
    { day: '2026-12-20', readinessScore: 82, sleepScore: 88, sleepHours: 7.5 });   // nap ignored
  assert.equal(status.last7Days.daysRecorded, 2);
  assert.equal(status.last7Days.avgReadinessScore, 76.5);
  assert.equal(status.last7Days.avgSleepHours, 7.3);
  assert.ok(!/hrv/i.test(JSON.stringify(status)));

  const agg = await oura.aggregatesFor('rider@example.com');
  assert.equal(agg.source, 'oura');
  assert.equal(agg.latest.readinessScore, 82);
});

test('callback: denied, bad/expired/replayed state never connect', async () => {
  const { oura, people } = make();
  assert.equal(await oura.callback({ error: 'access_denied', state: 'x'.repeat(30) }), 'denied');
  assert.equal(await oura.callback({ code: 'c', state: 'nope' }), 'expired');
  assert.equal(await oura.callback({ code: 'c', state: 'z'.repeat(43) }), 'expired');
  const { url, outcome } = await connect(oura, people);
  assert.equal(outcome, 'connected');
  assert.equal(
    await oura.callback({ code: 'auth-code', state: url.searchParams.get('state') }),
    'expired');   // one use only
});

test('status/sync/disconnect need the personal token; frozen can disconnect but not sync', async () => {
  const { oura, people } = make();
  await assert.rejects(
    () => oura.routes['GET /api/cadence/oura/status']({}, undefined, { token: 'nope' }),
    e => e.status === 401);
  await assert.rejects(
    () => oura.routes['POST /api/cadence/oura/sync']({}, { token: 'tok-frozen' }),
    e => e.status === 403);
  await connect(oura, people);
  const synced = await oura.routes['POST /api/cadence/oura/sync']({}, { token: 'tok-active' });
  assert.equal(synced.connected, true);
  assert.equal(synced.latest.sleepHours, 7.5);
});

test('disconnect revokes best-effort and deletes tokens + aggregates', async () => {
  const { oura, db, calls, people } = make();
  await connect(oura, people);
  const out = await oura.routes['POST /api/cadence/oura/disconnect']({}, { token: 'tok-active' });
  assert.equal(out.connected, false);
  assert.equal(out.latest, null);
  assert.ok(calls.some(c => c.url.includes('/oauth/revoke')));
  assert.ok(!Object.keys(db).some(k => k.includes(':oura:token:') || k.includes(':oura:signals:')));
  assert.equal(await oura.aggregatesFor('rider@example.com'), null);
  await assert.rejects(() => oura.syncForEmail('rider@example.com'), e => e.status === 409);
});

test('extractDays keeps only readiness/sleep scores and sleep hours', () => {
  const { oura } = make();
  const days = oura.extractDays(
    [{ day: '2026-12-20', score: 105, contributors: { hrv_balance: 1 } }, { day: 'bad', score: 50 }],
    [{ day: '2026-12-20', score: 88 }],
    [{ day: '2026-12-20', type: 'long_sleep', total_sleep_duration: 28800, average_hrv: 50 }]);
  assert.deepEqual(days, [{ day: '2026-12-20', readinessScore: 100, sleepScore: 88, sleepHours: 8 }]);
});

test('coach context carries Oura aggregates only; daily runner syncs Oura best-effort', async () => {
  const { oura, people } = make();
  await connect(oura, people);
  const db = {};
  const redis = async cmds => cmds.map(c => h.redisRun(db, c));
  const claude = [];
  const api = require('../lib/cadenceApi')({
    redis, HttpError, oura,
    customers: {
      byToken: async t => people[t] || null,
      list: async () => [people['tok-active'], people['tok-trial']],
      get: async () => null,
    },
    daily: {
      history: async () => [{ date: '2026-12-20', readiness: 70, ftp: 280, sleepHrs: 7 }],
      sync: async () => ({ total: 1 }),
    },
    note: null,
    callClaude: async messages => { claude.push(messages); return 'Easy spin.'; },
    requireRole: () => 'admin', env: {}, now: () => NOW,
  });
  const out = await api.coachChat({ token: 'tok-active', message: 'What today?' });
  assert.equal(out.reply, 'Easy spin.');
  const sent = claude[0].map(m => m.content).join('\n');
  assert.match(sent, /"oura":\{"source":"oura","scope":"daily"/);
  assert.match(sent, /"readinessScore":82/);
  assert.match(sent, /"avgSleepHours":7\.3/);
  assert.doesNotMatch(sent, /hrv_balance|average_hrv|Rider@Example\.com/i);

  const run = await api.runDaily();
  const bySlug = Object.fromEntries(run.results.map(r => [r.slug, r]));
  assert.equal(bySlug.rider.ok, true);
  assert.equal(bySlug.rider.oura, true);
  assert.equal(bySlug.trial.skipped, 'no-athlete');   // no Intervals, no Oura: skipped as before
});

test('server wiring: connect/callback routes and cadenceOura routes are mounted', () => {
  const fs = require('fs');
  const path = require('path');
  const server = fs.readFileSync(path.join(__dirname, '..', 'api', 'server.js'), 'utf8');
  assert.match(server, /require\('\.\.\/lib\/cadenceOura'\)/);
  assert.match(server, /pathname === '\/api\/cadence\/oura\/connect'/);
  assert.match(server, /pathname === '\/api\/cadence\/oura\/callback'/);
  assert.match(server, /cadenceOura\.routes\[`\$\{req\.method\} \$\{pathname\}`\]/);
  assert.match(server, /oura: cadenceOura/);
  assert.match(server, /dashboard\.html\?oura=\$\{outcome\}/);
  // Distinct from any club Oura module/env: Cadence names only here.
  const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'cadenceOura.js'), 'utf8');
  assert.match(lib, /CADENCE_OURA_CLIENT_ID/);
  assert.match(lib, /CADENCE_OURA_CLIENT_SECRET/);
  assert.doesNotMatch(lib, /env\.OURA_CLIENT/);
  assert.ok(crypto.randomBytes);   // keep linters honest about the import
});
