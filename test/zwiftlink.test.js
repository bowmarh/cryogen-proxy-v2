'use strict';
// Zwift Link: connecting a rider, keeping the tokens sealed, and receiving Zwift's notifications safely.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

const UID = '11111111-2222-4333-8444-555555555555', NID = n => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, '0')}`;
const jwt = sub => `x.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.y`;
// Connect and webhooks kick off profile pulls without awaiting them. Wait for the stored result instead of a fixed sleep.
async function waitFor(check, label) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > 2000) throw new Error(`timed out waiting for ${label}`);
    await new Promise(r => setTimeout(r, 5));
  }
}
function make(env = {}, fetchImpl, customers) {
  const db = {}, redis = async cmds => cmds.map(c => h.redisRun(db, c)), calls = [];
  const states = {};
  const z = require('../lib/zwiftlink')({ redis, HttpError: class extends Error { constructor(s, m) { super(m); this.status = s; } }, requireRole: () => 'admin', memberFromRequest: () => ({ zwid: '1002', name: 'Rider' }), customers, siteUrl: 'https://club.test',
    signState: p => { const k = `s${Object.keys(states).length}`; states[k] = p; return k; }, readState: t => states[t] || null,
    env: { ZWIFT_LINK_CLIENT_ID: 'cid', ZWIFT_LINK_CLIENT_SECRET: 'secret', ADMIN_PASSWORD: 'pw', ...env },
    fetchImpl: fetchImpl || (async (url, o) => { calls.push([url, String(o.body)]); return { ok: true, json: async () => ({ access_token: jwt(UID), refresh_token: 'r-token', expires_in: 1800, scope: 'activity' }) }; }) });
  return { z, db, calls };
}

test('connecting: the start link carries the right client and redirect; the callback seals the tokens and works once', async () => {
  const { z, db, calls } = make();
  const url = (await z.routes['GET /api/me/zwiftlink/start']({})).url;
  assert.match(url, /^https:\/\/secure\.zwift\.com\/auth\/realms\/zwift\/protocol\/openid-connect\/auth\?/);
  const q = new URL(url).searchParams;
  assert.deepEqual([q.get('client_id'), q.get('response_type'), q.get('redirect_uri')], ['cid', 'code', 'https://club.test/api/zwiftlink/callback']);
  assert.equal(await z.callback({ code: 'abc', state: q.get('state') }), 'ok');
  assert.match(calls[0][1], /grant_type=authorization_code/); assert.match(calls[0][1], /client_secret=secret/);
  const stored = db['cg:zwiftlink:links']['1002'];
  assert.equal(stored.includes('r-token'), false, 'the refresh token is not stored in the clear');
  assert.equal(db['cg:zwiftlink:byuser'][UID], '1002');
  assert.equal(await z.callback({ code: 'abc', state: q.get('state') }), 'expired', 'a connect link works once');
  assert.equal(await z.callback({ error: 'access_denied', state: q.get('state') }), 'denied');
  assert.equal(await z.callback({ code: 'x', state: 'nonsense' }), 'expired');
  assert.equal((await z.routes['GET /api/me/zwiftlink']({})).connected, true);
});

test('an unconfigured club cannot start a connection, and a failing Zwift gives "failed"', async () => {
  const off = make({ ZWIFT_LINK_CLIENT_ID: '' });
  await assert.rejects(() => off.z.routes['GET /api/me/zwiftlink/start']({}), /not switched on/);
  const { z } = make({}, async () => ({ ok: false, status: 500, json: async () => ({}) }));
  const q = new URL((await z.routes['GET /api/me/zwiftlink/start']({})).url).searchParams;
  assert.equal(await z.callback({ code: 'abc', state: q.get('state') }), 'failed');
});

test('notifications: recorded once, rubbish ignored with a 204, a disconnect removes the link, the key is checked', async () => {
  const { z, db } = make({ ZWIFT_LINK_WEBHOOK_KEY: 'sesame' });
  db['cg:zwiftlink:links'] = { 1002: JSON.stringify({ user: UID }) }; db['cg:zwiftlink:byuser'] = { [UID]: '1002' };
  const act = { notificationType: 'ActivitySaved', userId: UID, activityId: '123456', notificationId: NID(1), metadata: { eventId: '77', eventSubgroupId: '88' } };
  assert.equal((await z.webhook(act, 'wrong')).status, 403);
  assert.equal((await z.webhook(act, 'sesame')).status, 204);
  assert.equal((await z.webhook(act, 'sesame')).duplicate, true, 'Zwift retries are not recorded twice');
  assert.equal((await z.webhook({ nope: 1 }, 'sesame')).status, 204, 'rubbish is acknowledged, not retried');
  const ev = (await z.routes['GET /api/zwiftlink/events']({})).events;
  assert.deepEqual([ev.length, ev[0].zwid, ev[0].activityId, ev[0].eventId, ev[0].subgroupId], [1, '1002', '123456', '77', '88']);
  await z.webhook({ notificationType: 'UserDisconnected', userId: UID, notificationId: NID(2) }, 'sesame');
  assert.equal((await z.routes['GET /api/me/zwiftlink']({})).connected, false);
});

test('activities: connecting subscribes, an ActivitySaved is fetched and kept as a summary, an expired token is refreshed', async () => {
  const seen = [];
  let first = true;
  const f = async (url, o) => {
    seen.push(`${o.method} ${url}`);
    if (url.endsWith('/token')) return { ok: true, status: 200, json: async () => ({ access_token: jwt(UID), refresh_token: 'r2', expires_in: 1800 }) };
    if (url.includes('/activity/123456') && first) { first = false; return { ok: false, status: 401, json: async () => ({}) }; }
    if (url.includes('/activity/123456')) return { ok: true, status: 200, json: async () => ({ activityId: '123456', activityName: 'Zwift - Race', startDateTime: '2026-12-01T10:00:00Z', sport: 'CYCLING', distanceInMeters: 40000, avgWatts: 250, fitFileURL: 'https://secret/fit' }) };
    if (url.includes('racing-profile')) return { ok: true, status: 200, json: async () => ({ competitionMetrics: { racingScore: 250.7, zftp: 261 } }) };
    if (url.includes('power-profile')) return { ok: true, status: 200, json: async () => ({ zftp: 260, zmap: 330, vo2max: 55.1, category: 'B', categoryWomen: 'B', weightInGrams: 72500, validPowerProfile: true }) };
    return { ok: true, status: 204, json: async () => ({}) };
  };
  const { z, db } = make({ ZWIFT_LINK_API_BASE: 'https://api.test/' }, f);
  const q = new URL((await z.routes['GET /api/me/zwiftlink/start']({})).url).searchParams;
  assert.equal(await z.callback({ code: 'abc', state: q.get('state') }), 'ok');
  await waitFor(() => seen.includes('POST https://api.test/api/thirdparty/activity/subscribe'), 'activity subscribe');
  assert.ok(seen.includes('POST https://api.test/api/thirdparty/activity/subscribe'));
  await z.webhook({ notificationType: 'ActivitySaved', userId: UID, activityId: '123456', notificationId: NID(5) });
  await waitFor(() => db['cg:zwiftlink:acts'] && db['cg:zwiftlink:acts']['1002:123456'] && db['cg:zwiftlink:profiles'] && db['cg:zwiftlink:profiles']['1002'], 'activity and profile');
  const a = (await z.routes['GET /api/me/zwiftlink/activities']({})).activities;
  assert.deepEqual([a.length, a[0].name, a[0].w], [1, 'Zwift - Race', 250]);
  const pr = (await z.routes['GET /api/me/zwiftlink/profile']({})).profile;
  assert.deepEqual([pr.zftp, pr.zmap, pr.category, pr.kg], [260, 330, 'B', 72.5]);
  assert.equal(pr.racingScore, 250.7);
  assert.equal((await z.profileOf('1002')).category, 'B'); assert.equal(await z.profileOf('999'), null);
  assert.ok(seen.includes('POST https://api.test/api/thirdparty/racing-score/subscribe') && seen.includes('POST https://api.test/api/thirdparty/power-curve/subscribe'));
  assert.equal((await z.webhook({ notificationType: 'RacingScoreUpdated', userId: UID, notificationId: NID(6) })).status, 204);
  assert.equal((await z.routes['GET /api/zwiftlink/events']({})).profiles.length, 1);
  assert.ok(!JSON.stringify(db).includes('secret/fit'), 'the FIT link is not kept');
  // Only field NAMES are recorded for staff to see what Zwift sends: never values.
  const fields = (await z.routes['GET /api/zwiftlink/events']({})).fields;
  assert.ok(fields.activity.keys.includes('avgWatts') && fields['power-profile'].keys.includes('vo2max') && fields['racing-profile'].keys.includes('competitionMetrics.racingScore'));
  assert.ok(!JSON.stringify(fields).includes('72500') && !JSON.stringify(fields).includes('Zwift - Race'));
});


test('activitiesOf: returns only activities for the requested rider, newest first', async () => {
    const { z, db } = make();
    db['cg:zwiftlink:acts'] = {
          '1002:1': JSON.stringify({ id: '1', zwid: '1002', name: 'Ride one', start: '2026-12-01T10:00:00Z', m: 40000, up: 500 }),
          '1002:2': JSON.stringify({ id: '2', zwid: '1002', name: 'Ride two', start: '2026-12-02T10:00:00Z', m: 25000, up: 300 }),
          '999:3': JSON.stringify({ id: '3', zwid: '999', name: 'Someone else', start: '2026-12-03T10:00:00Z', m: 100000, up: 1000 }),
    };
    assert.deepEqual((await z.activitiesOf('1002')).map(a => a.id), ['2', '1']);
    assert.deepEqual((await z.activitiesOf('999')).map(a => a.id), ['3']);
    assert.deepEqual(await z.activitiesOf('123'), []);
});

test('allProfiles lists connected riders and their numbers only', async () => {
  const { z, db } = make();
  db['cg:zwiftlink:links'] = { '1002': '{"user":"u","tokens":"secret.sealed.value"}', 'bad': '{}' };
  db['cg:zwiftlink:profiles'] = { '1002': JSON.stringify({ zwid: '1002', zftp: 250, zmap: 300, vo2max: 55, racingScore: 600, category: 'B', kg: 70, at: 'now', tokens: 'nope' }), '77': 'not json' };
  const out = await z.allProfiles();
  assert.deepEqual(out.connected, ['1002']);
  assert.deepEqual(out.profiles, [{ zwid: '1002', zftp: 250, zmap: 300, vo2max: 55, racingScore: 600, category: 'B', kg: 70, at: 'now' }]);
  assert.equal(JSON.stringify(out).includes('sealed'), false, 'no tokens in the output');
});

test('coach: Zwift connected for racing is not fed to the coach until separate consent; aggregates exclude weight; revoke stops the feed', async () => {
  const { z, db } = make();
  db['cg:coach:consent'] = { 1002: 'yes' };
  const q = new URL((await z.routes['GET /api/me/zwiftlink/start']({})).url).searchParams;
  assert.equal(await z.callback({ code: 'abc', state: q.get('state') }), 'ok');
  await waitFor(() => db['cg:zwiftlink:profiles'] && db['cg:zwiftlink:profiles']['1002'], 'club profile');
  const seed = () => { db['cg:zwiftlink:profiles'] = { 1002: JSON.stringify({ zwid: '1002', zftp: 260.4, zmap: 330, vo2max: 55.14, racingScore: 601.6, category: 'B', kg: 72.5, at: 'now' }) }; };
  seed(); db['cg:zwiftlink:profiles'] = { 1002: JSON.stringify({ zwid: '1002', zftp: 260.4, zmap: 330, vo2max: 55.14, racingScore: 601.6, category: 'B', kg: 72.5, at: 'now' }) };
  assert.equal(await z.aggregates('club', '1002'), null, 'no coach consent yet, no feed');
  let st = await z.routes['GET /api/coach/zwiftlink']({});
  assert.deepEqual([st.configured, st.connected, st.coachConsent, st.aggregates], [true, true, false, null]);
  await assert.rejects(() => z.routes['POST /api/coach/zwiftlink/connect']({}, { consent: false }), /separate Zwift consent/);
  st = await z.routes['POST /api/coach/zwiftlink/connect']({}, { consent: true });
  assert.equal(st.authorizeUrl, null, 'already connected: consent only, no second OAuth');
  await waitFor(() => JSON.parse(db['cg:zwiftlink:profiles']['1002']).at !== 'now', 'coach profile refresh');
  seed();
  const agg = await z.aggregates('club', '1002');
  assert.deepEqual(agg, { zftpW: 260, zmapW: 330, vo2max: 55.1, racingScore: 602, category: 'B', updatedAt: 'now' });
  assert.equal(JSON.stringify(agg).includes('72.5'), false, 'weight never reaches the coach');
  st = await z.routes['POST /api/coach/zwiftlink/revoke-coach']({});
  assert.deepEqual([st.connected, st.coachConsent], [true, false], 'revoking coach consent keeps the racing link');
  assert.equal(await z.aggregates('club', '1002'), null);
  st = await z.routes['POST /api/coach/zwiftlink/disconnect']({});
  assert.deepEqual([st.connected, st.coachConsent], [false, false]);
  assert.equal(db['cg:zwiftlink:profiles']['1002'], undefined, 'profile deleted on disconnect');
  assert.equal(db['cg:zwiftlink:byuser'][UID], undefined);
});

test('coach connect from scratch requires AI Coach opt-in and carries coach consent through the callback', async () => {
  const { z, db } = make();
  await assert.rejects(() => z.routes['POST /api/coach/zwiftlink/connect']({}, { consent: true }), /AI Coach first/);
  db['cg:coach:consent'] = { 1002: 'yes' };
  const out = await z.routes['POST /api/coach/zwiftlink/connect']({}, { consent: true });
  const q = new URL(out.authorizeUrl).searchParams;
  assert.equal(q.get('redirect_uri'), 'https://club.test/api/zwiftlink/callback');
  assert.match(q.get('scope'), /fitness_metrics:read/);
  assert.equal(await z.callback({ code: 'abc', state: q.get('state') }), 'ok');
  const st = await z.routes['GET /api/coach/zwiftlink']({});
  assert.deepEqual([st.connected, st.coachConsent], [true, true]);
});

test('cadence: honest not-configured, then separate app connects, aggregates only, disconnect deletes', async () => {
  const customers = { byToken: async t => t === 'tok' ? { email: 'Rider@Example.com', status: 'active' } : null };
  const off = make({}, undefined, customers);
  let st = await off.z.routes['GET /api/cadence/zwiftlink/status']({}, null, { token: 'tok' });
  assert.deepEqual([st.configured, st.connected], [false, false]);
  assert.match(st.detail, /CADENCE_ZWIFT_LINK_CLIENT_ID/);
  assert.equal(st.setupGuide.redirectUri, 'https://cadenceclub.coach/api/zwift/callback');
  const pub = await off.z.routes['GET /api/cadence/zwift/public-status']();
  assert.equal(pub.configured, false);
  assert.equal(pub.setupGuide.redirectUri, 'https://cadenceclub.coach/api/zwift/callback');
  await assert.rejects(() => off.z.coachConnect('cadence', off.z.cadenceOwner('rider@example.com'), true), /not configured/);

  const seen = [];
  const f = async (url, o) => { seen.push(`${o.method} ${url} ${String(o.body || '')}`);
    if (url.endsWith('/token')) return { ok: true, status: 200, json: async () => ({ access_token: jwt(UID), refresh_token: 'cad-r', expires_in: 1800 }) };
    if (url.includes('power-profile')) return { ok: true, status: 200, json: async () => ({ zftp: 240, zmap: 300, vo2max: 50, category: 'C', weightInGrams: 80000 }) };
    if (url.includes('racing-profile')) return { ok: true, status: 200, json: async () => ({ competitionMetrics: { racingScore: 450 } }) };
    return { ok: true, status: 204, json: async () => ({}) }; };
  const { z, db } = make({ CADENCE_ZWIFT_LINK_CLIENT_ID: 'cad-cid', CADENCE_ZWIFT_LINK_CLIENT_SECRET: 'cad-secret' }, f, customers);
  const out = await z.coachConnect('cadence', z.cadenceOwner('rider@example.com'), true);
  const q = new URL(out.authorizeUrl).searchParams;
  assert.deepEqual([q.get('client_id'), q.get('redirect_uri')], ['cad-cid', 'https://cadenceclub.coach/api/zwift/callback']);
  assert.equal(await z.callback({ code: 'abc', state: q.get('state') }), 'ok');
  const owner = z.cadenceOwner('rider@example.com');
  await waitFor(() => db['cg:cadence:zwiftlink:profiles'] && db['cg:cadence:zwiftlink:profiles'][owner], 'cadence profile');
  st = await z.routes['GET /api/cadence/zwiftlink/status']({}, null, { token: 'tok' });
  assert.deepEqual([st.configured, st.connected, st.coachConsent], [true, true, true]);
  assert.deepEqual(st.aggregates.zftpW, 240);
  const agg = await z.aggregatesForCadence('rider@example.com');
  assert.equal(agg.racingScore, 450);
  assert.equal(JSON.stringify(db).includes('cad-r'), false, 'cadence refresh token sealed');
  const saved = JSON.parse(db['cg:cadence:zwiftlink:profiles'][owner]);
  // Check the stored fields. A substring search of the JSON can match digits in `at` (for example .980Z).
  assert.equal(saved.kg, undefined, 'no weight stored for Cadence');
  assert.equal(saved.weightInGrams, undefined);
  assert.equal(Object.hasOwn(saved, 'kg'), false);
  assert.match(db['cg:zwiftlink:byuser'][UID], /^cadence:/);
  // ActivitySaved for a Cadence subscriber refreshes aggregates, stores no activity.
  const pullsBefore = seen.filter(x => x.includes('power-profile')).length;
  await z.webhook({ notificationType: 'ActivitySaved', userId: UID, activityId: '999', notificationId: NID(9) });
  await waitFor(() => seen.filter(x => x.includes('power-profile')).length > pullsBefore, 'cadence profile refresh');
  assert.equal(db['cg:zwiftlink:acts'], undefined);
  const refreshed = JSON.parse(db['cg:cadence:zwiftlink:profiles'][owner]);
  assert.equal(refreshed.kg, undefined, 'no weight stored for Cadence');
  assert.equal(refreshed.weightInGrams, undefined);
  st = await z.routes['GET /api/cadence/zwift/status']({}, null, { token: 'tok' });   // merged dashboard slug alias
  assert.equal(st.connected, true);
  st = await z.routes['POST /api/cadence/zwiftlink/disconnect']({}, { token: 'tok' });
  assert.equal(st.connected, false);
  assert.equal(await z.aggregatesForCadence('rider@example.com'), null);
  assert.ok(seen.some(x => x.includes('/revoke')), 'disconnect revokes at Zwift');
});
