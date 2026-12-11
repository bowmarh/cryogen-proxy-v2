'use strict';
// Zwift Link: connecting a rider, keeping the tokens sealed, and receiving Zwift's notifications safely.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

const UID = '11111111-2222-4333-8444-555555555555', NID = n => `aaaaaaaa-bbbb-4ccc-8ddd-${String(n).padStart(12, '0')}`;
const jwt = sub => `x.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.y`;
function make(env = {}, fetchImpl) {
  const db = {}, redis = async cmds => cmds.map(c => h.redisRun(db, c)), calls = [];
  const states = {};
  const z = require('../lib/zwiftlink')({ redis, HttpError: class extends Error { constructor(s, m) { super(m); this.status = s; } }, requireRole: () => 'admin', memberFromRequest: () => ({ zwid: '1002', name: 'Rider' }), siteUrl: 'https://club.test',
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
  await new Promise(r => setTimeout(r, 20));
  assert.ok(seen.includes('POST https://api.test/api/thirdparty/activity/subscribe'));
  await z.webhook({ notificationType: 'ActivitySaved', userId: UID, activityId: '123456', notificationId: NID(5) });
  await new Promise(r => setTimeout(r, 50));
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
});

<<<<<<< HEAD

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
=======
test('allProfiles lists connected riders and their numbers only', async () => {
  const { z, db } = make();
  db['cg:zwiftlink:links'] = { '1002': '{"user":"u","tokens":"secret.sealed.value"}', 'bad': '{}' };
  db['cg:zwiftlink:profiles'] = { '1002': JSON.stringify({ zwid: '1002', zftp: 250, zmap: 300, vo2max: 55, racingScore: 600, category: 'B', kg: 70, at: 'now', tokens: 'nope' }), '77': 'not json' };
  const out = await z.allProfiles();
  assert.deepEqual(out.connected, ['1002']);
  assert.deepEqual(out.profiles, [{ zwid: '1002', zftp: 250, zmap: 300, vo2max: 55, racingScore: 600, category: 'B', kg: 70, at: 'now' }]);
  assert.equal(JSON.stringify(out).includes('sealed'), false, 'no tokens in the output');
>>>>>>> 505e8f4 (Signed /api/wp/zwift-profiles: connected riders and their Zwift Link numbers for the website plugin)
});
