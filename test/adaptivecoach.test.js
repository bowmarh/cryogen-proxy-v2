'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const createAdaptive = require('../lib/adaptivecoach');
const createAiPlans = require('../lib/aiplans');
const createCaptain = require('../lib/captain');
const createCoach = require('../lib/coach');

function mini() {
  const db = {};
  const hash = k => (db[k] = db[k] || {});
  const redis = async cmds => cmds.map(([c, k, ...a]) => {
    switch (c) {
      case 'GET': return db[k] === undefined ? null : db[k];
      case 'SET': db[k] = a[0]; return 'OK';
      case 'EXPIRE': return 1;
      case 'INCR': db[k] = (Number(db[k]) || 0) + 1; return db[k];
      case 'HGET': return hash(k)[a[0]] === undefined ? null : hash(k)[a[0]];
      case 'HSET': hash(k)[a[0]] = a[1]; return 1;
      case 'HDEL': delete hash(k)[a[0]]; return 1;
      case 'HSETNX': if (a[0] in hash(k)) return 0; hash(k)[a[0]] = a[1]; return 1;
      case 'HINCRBY': hash(k)[a[0]] = String((Number(hash(k)[a[0]]) || 0) + Number(a[1])); return Number(hash(k)[a[0]]);
      case 'HGETALL': return Object.entries(hash(k)).flat();
      default: throw new Error('mini redis: ' + c);
    }
  });
  return { db, redis };
}
const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };
const wellness = [
  { id: '2026-12-14', ctl: 50, atl: 55, hrv: 40, sleepSecs: 21600, weight: 75, name: 'Secret Rider' },
  { id: '2026-12-17', ctl: 52, atl: 58, hrv: 44, sleepSecs: 25200, weight: 74 },
  { id: '2026-12-20', ctl: 54, atl: 70, hrv: 48, sleepSecs: 28800, weight: 73 },
];
function kit() {
  const { db, redis } = mini(), calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (String(url).includes('/wellness')) return { ok: true, status: 200, json: async () => wellness };
    if (String(url).includes('/events')) return { ok: true, status: 200, json: async () => ({ id: 999 }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const adaptive = createAdaptive({ redis, HttpError, memberFromRequest: req => req.member || null, fetchImpl, env: { AUTH_ENC_KEY: 'test-enc-key' }, now: () => Date.parse('2026-12-20T12:00:00Z') });
  return { db, redis, calls, adaptive };
}
const req = zwid => ({ member: { zwid, name: 'Secret Rider' } });

test('connect needs coach opt-in + separate consent, verifies, seals key, never returns it', async () => {
  const k = kit();
  await assert.rejects(() => k.adaptive.routes['POST /api/coach/intervals/connect'](req('1'), { athleteId: 'i123', apiKey: 'secret-key-123', consent: true }), /Say yes to the AI Coach first/);
  await k.redis([['HSET', 'cg:coach:consent', '1', 'y']]);
  await assert.rejects(() => k.adaptive.routes['POST /api/coach/intervals/connect'](req('1'), { athleteId: 'i123', apiKey: 'secret-key-123' }), /separate Intervals/);
  const st = await k.adaptive.routes['POST /api/coach/intervals/connect'](req('1'), { athleteId: '123', apiKey: 'secret-key-123', consent: true, shareLoadBand: true });
  assert.equal(st.connected, true); assert.equal(st.athleteId, 'i123'); assert.equal(st.calendarPush, false);
  assert.ok(!JSON.stringify(st).includes('secret-key-123'));
  assert.ok(!JSON.stringify(k.db).includes('secret-key-123'), 'stored sealed, not plaintext');
  assert.match(k.calls[0].opts.headers.Authorization, /^Basic /);
  assert.ok(!k.calls[0].url.includes('secret-key-123'));
  const off = await k.adaptive.routes['POST /api/coach/intervals/disconnect'](req('1'), {});
  assert.equal(off.connected, false);
  assert.equal(k.db['cg:coach:intervals']['1'], undefined, 'disconnect deletes the key');
});

test('aggregates are CTL/ATL/TSB + 7-day HRV/sleep trends only; band thresholds', async () => {
  const k = kit();
  const agg = k.adaptive.aggregate(wellness);
  assert.deepEqual([agg.ctl, agg.atl, agg.tsb], [54, 70, -16]);
  assert.equal(agg.hrv7d.average, 44); assert.ok(agg.hrv7d.trendPercent > 0);
  assert.equal(agg.sleep7dHours.average, 7);
  assert.ok(!/weight|Secret/.test(JSON.stringify(agg)));
  assert.equal(k.adaptive.bandOf(5), 'fresh'); assert.equal(k.adaptive.bandOf(0), 'neutral'); assert.equal(k.adaptive.bandOf(-10), 'fatigued'); assert.equal(k.adaptive.bandOf(null), null);
});

test('load bands only for coach + Intervals + share opt-ins', async () => {
  const k = kit();
  for (const z of ['1', '2', '3']) await k.redis([['HSET', 'cg:coach:consent', z, 'y']]);
  await k.adaptive.routes['POST /api/coach/intervals/connect'](req('1'), { athleteId: 'i1', apiKey: 'secret-key-123', consent: true, shareLoadBand: true });
  await k.adaptive.routes['POST /api/coach/intervals/connect'](req('2'), { athleteId: 'i2', apiKey: 'secret-key-123', consent: true, shareLoadBand: false });
  // 3 never connected
  assert.deepEqual(await k.adaptive.loadBands(['1', '2', '3']), { 1: 'fatigued' });
  await k.redis([['HDEL', 'cg:coach:consent', '1']]);
  assert.deepEqual(await k.adaptive.loadBands(['1']), {}, 'coach opt-out hides the band at once');
});

test('push needs calendar opt-in and is idempotent via already-pushed ids', async () => {
  const k = kit();
  await k.redis([['HSET', 'cg:coach:consent', '1', 'y']]);
  await k.adaptive.routes['POST /api/coach/intervals/connect'](req('1'), { athleteId: 'i1', apiKey: 'secret-key-123', consent: true });
  const workouts = [{ name: 'Threshold', dayOffset: 2, steps: [{ minutes: 10, power: 0.55 }, { minutes: 12, power: 0.92 }] }];
  await assert.rejects(() => k.adaptive.pushWorkouts('1', '2026-12-21', workouts), /Push to my Intervals calendar/);
  await k.adaptive.routes['POST /api/coach/intervals/prefs'](req('1'), { calendarPush: true });
  const first = await k.adaptive.pushWorkouts('1', '2026-12-21', workouts);
  assert.equal(first.results[0].ok, true);
  const eventCall = k.calls.find(c => String(c.url).includes('/events'));
  const body = JSON.parse(eventCall.opts.body);
  assert.deepEqual([body.category, body.type, body.start_date_local, body.moving_time], ['WORKOUT', 'Ride', '2026-12-23T00:00:00', 1320]);
  assert.match(body.description, /- 12m 92%/);
  const n = k.calls.length;
  const again = await k.adaptive.pushWorkouts('1', '2026-12-21', workouts, first.pushed);
  assert.equal(again.results[0].already, true); assert.equal(k.calls.length, n, 'no duplicate push');
});

test('weekly plan: structured workouts, .zwo download without a key, push route stores ids', async () => {
  const { db, redis } = mini();
  const ai = { enabled: () => true, available: async () => true, json: t => { try { return JSON.parse(t); } catch (e) { return null; } }, clip: (v, n) => String(v).slice(0, n),
    complete: async () => JSON.stringify({ text: 'Tue threshold, Thu endurance, race Sunday.', workouts: [{ name: 'Threshold <b>', dayOffset: 1, steps: [{ minutes: 10, power: 0.55 }, { minutes: 12, power: 9 }] }] }) };
  const coach = { context: async () => ({ rider: { ftpWatts: 250 }, upcoming: [], nextClubRaces: [{ what: 'ZRL: Team · race 3', date: '2026-12-27' }], adaptive: { ctl: 54, atl: 70, tsb: -16 } }), SYSTEM: 'S' };
  const pushedCalls = [];
  const adaptive = { pushWorkouts: async (z, week, workouts, already) => { pushedCalls.push([z, week, workouts, already]); return { pushed: { 0: 42 }, results: [{ index: 0, ok: true, id: 42 }] }; } };
  const plans = createAiPlans({ redis, HttpError, memberFromRequest: r => r.member, ai, coach, support: { isSupporter: async () => true }, notify: async () => true, live: { events: async () => [] }, adminReq: () => ({}), fetchRoster: async () => ({ riders: [] }), coachSystem: 'S', asMember: z => ({ z }), adaptive });
  const plan = await plans.writePlan('1', 'Secret Rider');
  assert.equal(plan.workouts[0].steps[1].power, 1.5, 'power clamped');
  await redis([['HSET', 'cg:plan:last', '1', JSON.stringify({ week: '2026-12-21', text: plan.text, workouts: plan.workouts, pushed: {} })]]);
  const file = await plans.downloadZwo(req('1'), 0);
  assert.match(file.filename, /\.zwo$/); assert.match(file.content, /<SteadyState Duration="600" Power="0\.55"\/>/);
  assert.ok(!file.content.includes('<b>'), 'name escaped');
  const out = await plans.routes['POST /api/plan/push-intervals'](req('1'), {});
  assert.equal(out.ok, true); assert.equal(JSON.parse(db['cg:plan:last']['1']).pushed['0'], 42);
  // Fallback when the model returns prose: still structured, gentler when fatigued.
  ai.complete = async () => 'Just ride easy this week.';
  const fb = await plans.writePlan('1', 'Secret Rider');
  assert.ok(fb.workouts.length >= 2); assert.match(fb.workouts[1].name, /fatigued/);
});

test('coach context adds aggregates + next club races, no name/weight/contact', async () => {
  const { redis } = mini();
  const coach = createCoach({ redis, HttpError, memberFromRequest: r => r.member,
    fetchRoster: async () => ({ riders: [{ riderId: 1, name: 'Secret Rider', weight: 75, zpCategory: 'B', zpFTP: 250, power: {}, race: {} }] }),
    myweek: { build: async () => ({ items: [{ kind: 'ZRL', title: 'Team · race 3', date: '2026-12-23', state: 'in' }, { kind: 'Ride', title: 'Social', date: '2026-12-24', state: 'info' }] }) },
    analyse: () => {}, support: {}, adaptive: { aggregates: async () => ({ ctl: 54, atl: 70, tsb: -16, hrv7d: { average: 44, trendPercent: 10, days: 3 }, sleep7dHours: { average: 7, trendPercent: 5, days: 3 }, days: 3 }) } });
  const ctx = await coach.context(req('1'), { zwid: '1' });
  assert.equal(ctx.adaptive.tsb, -16);
  assert.deepEqual(ctx.nextClubRaces.map(r => r.what), ['ZRL: Team · race 3']);
  assert.ok(!/Secret|weight|75/.test(JSON.stringify(ctx)));
});

test('My team shows band only where shared', async () => {
  const zrl = {
    load: async () => ({ round: { name: 'R2', weeks: 6, start: '2026-12-21', racing: 6, teams: [{ id: 't1', name: 'Team One', captain: '9' }] },
      signups: [{ in: true, zwid: '1', name: 'Ann', key: 'ann' }, { in: true, zwid: '2', name: 'Bob', key: 'bob' }], assign: { ann: ['t1'], bob: ['t1'] } }),
    loadWeekly: async () => ({ lineup: {} }), loadResults: async () => ({}), availOf: () => 'yes',
  };
  const captain = createCaptain({ HttpError, memberFromRequest: r => r.member, zrl, aiops: {}, adaptive: { loadBands: async () => ({ 1: 'fresh' }) } });
  const out = await captain.overview({ member: { zwid: '9' } });
  assert.deepEqual(out.teams[0].riders.map(r => r.loadBand), ['fresh', null]);
});
