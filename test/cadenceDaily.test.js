'use strict';
// Slice A2 — Cadence Club daily fetch + day computation. Fixture-based tests with
// a mocked Intervals.icu fetch: backfill, idempotency, the readiness formula,
// warnings, missing fields and missing days. The live side (a real token, real
// field names, real field values) is NOT covered here — it needs the Intervals.icu
// app approved and a live connect, and is a Slice 1 verification item.
// The last test is through the app (status route + sync staff guard); it runs
// in CI against the wired server.js now that PR #333 has merged (main
// 0e3ee9da). It does NOT run in the fixture harness in harness/ — that
// harness has no api/server.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv({ INTERVALS_ICU_CLIENT_ID: '2306', INTERVALS_ICU_CLIENT_SECRET: 'test-secret' });

const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };
const DAY = 86400000;
const ymd = ms => new Date(ms).toISOString().slice(0, 10);

// Deterministic fixtures ending on a given date. Wellness is one record a day;
// activities are 0–2 a day with known TSS, so trailing 7-day sums are hand-checkable.
function wellnessWindow(endMs, count, omit = new Set()) {
  const out = [];
  for (let i = count - 1; i >= 0; i--) {
    const date = ymd(endMs - i * DAY);
    if (omit.has(date)) continue;
    const idx = count - 1 - i;   // 0 at the oldest day, count-1 at the newest
    out.push({
      id: date,
      ctl: 85 + (idx % 7), atl: 90 + (idx % 5),
      hrv: 18 + (idx % 8), restingHR: 52 + (idx % 4),
      sleepSecs: (6 + (idx % 3)) * 3600, weight: 73,
      ...(idx % 5 === 0 ? { spo2: 96 } : {}),
    });
  }
  return out;
}
function activitiesWindow(endMs, count) {
  const out = [];
  for (let i = count - 1; i >= 0; i--) {
    const date = ymd(endMs - i * DAY);
    const idx = count - 1 - i;
    if (idx % 2 === 0) out.push({ start_date_local: `${date}T07:00:00`, type: 'Ride', icu_training_load: 100 + idx });
    if (idx % 5 === 0) out.push({ start_date_local: `${date}T18:00:00`, type: 'Ride', icu_training_load: 50 });
  }
  return out;
}
const PROFILE = { ftp: 254, lthr: 175, weight: 73 };

function make({ nowMs, wellness, activities, profile = PROFILE, token, last = 'i114320', fetchImpl, requireRole } = {}) {
  const db = {};
  const redis = async cmds => cmds.map(c => h.redisRun(db, c));
  const calls = [];
  const fetch = fetchImpl || (async (url, o) => {
    calls.push(String(url));
    const u = String(url);
    if (u.includes('/wellness')) return { ok: true, json: async () => wellness };
    if (u.includes('/activities')) return { ok: true, json: async () => activities };
    if (u.endsWith('/athlete/0')) return { ok: true, json: async () => profile };
    return { ok: false, status: 404, json: async () => ({}) };
  });
  const cd = require('../lib/cadenceDaily')({
    redis, HttpError,
    tokenFor: async () => (token === undefined ? { access: 'tok-abc', name: 'Rick Bowman' } : token),
    lastAthlete: async () => last || '',
    requireRole,
    fetchImpl: fetch,
    now: () => nowMs,
  });
  return { cd, db, calls };
}

const NOW = Date.parse('2026-11-04T10:00:00Z');   // a Wednesday; today = 2026-11-04

test('backfill: 60 days of wellness become history-shaped days, with gap days reported missing', async () => {
  const wellness = wellnessWindow(NOW, 60, new Set(['2026-09-16', '2026-10-16']));
  const activities = activitiesWindow(NOW, 60);
  const { cd, db, calls } = make({ nowMs: NOW, wellness, activities });
  const out = await cd.sync({ athlete: 'i114320', days: 60 });
  assert.equal(out.added.length, 58, 'two gap days produce no record');
  assert.deepEqual(out.missing, ['2026-09-16', '2026-10-16']);
  assert.deepEqual(out.skipped, []);
  assert.equal(out.total, 58);
  assert.equal(out.latest, '2026-11-04');
  assert.equal(out.fields.spo2, true, 'some days carry spo2');
  assert.equal(out.fields.hrv, true);
  assert.equal(out.partial.activities, true);
  assert.equal(out.partial.profile, true);
  assert.match(calls[0], /oldest=2026-08-31&newest=2026-11-04/, 'the backfill asks for 60 days plus 6 for trailing averages');

  const stored = JSON.parse(db['cg:cadence:history:i114320']);
  assert.equal(stored.length, 58);
  assert.ok(stored[0].date > stored[1].date, 'newest first');
  const today = stored[0];
  // 2026-11-04 is fixture index 59: ctl 88, atl 94, hrv 21, sleep 8h.
  // Trailing 7d (idx 53..59): TSS 154+50+156+158 = 518, 4 sessions; HRV avg 21.4, sleep avg 7.1.
  assert.deepEqual(
    { date: today.date, tsb: today.tsb, ctl: today.ctl, atl: today.atl, formLabel: today.formLabel, statusTag: today.statusTag, readiness: today.readiness, hrv: today.hrv, hrvAvg: today.hrvAvg, rhr: today.rhr, sleepHrs: today.sleepHrs, sleepAvg: today.sleepAvg, spo2: today.spo2, weightKg: today.weightKg, ftp: today.ftp, lthr: today.lthr, wkg: today.wkg, tss7d: today.tss7d, sessions7d: today.sessions7d, warning: today.warning, races: today.races },
    { date: '2026-11-04', tsb: -6, ctl: 88, atl: 94, formLabel: 'Neutral', statusTag: 'NEUTRAL', readiness: 76, hrv: 21, hrvAvg: 21.4, rhr: 55, sleepHrs: 8, sleepAvg: 7.1, spo2: null, weightKg: 73, ftp: 254, lthr: 175, wkg: 3.48, tss7d: 518, sessions7d: 4, warning: null, races: null });
  assert.deepEqual(
    { noteStatus: today.noteStatus, noteSessionTitle: today.noteSessionTitle, noteSession: today.noteSession, noteFocusTitle: today.noteFocusTitle, noteFocus: today.noteFocus, noteFull: today.noteFull },
    { noteStatus: null, noteSessionTitle: null, noteSession: null, noteFocusTitle: null, noteFocus: null, noteFull: null },
    'note text is Slice A3 — never invented here');
});

test('idempotency: a second run adds nothing, and a later note is never overwritten', async () => {
  const { cd, db } = make({ nowMs: NOW, wellness: wellnessWindow(NOW, 60), activities: activitiesWindow(NOW, 60) });
  await cd.sync({ athlete: 'i114320', days: 60 });
  const second = await cd.sync({ athlete: 'i114320', days: 14 });
  assert.deepEqual(second.added, []);
  assert.equal(second.skipped.length, 14, 'the 14-day window is already stored');
  assert.equal(second.total, 60);

  // Simulate Slice A3 writing a note onto today, then re-run: the note survives.
  const stored = JSON.parse(db['cg:cadence:history:i114320']);
  stored[0].noteFull = 'A3 wrote this.';
  db['cg:cadence:history:i114320'] = JSON.stringify(stored);
  await cd.sync({ athlete: 'i114320', days: 14 });
  assert.equal(JSON.parse(db['cg:cadence:history:i114320'])[0].noteFull, 'A3 wrote this.');
});

test('daily run: the day after a backfill adds exactly one day', async () => {
  const first = make({ nowMs: NOW, wellness: wellnessWindow(NOW, 60), activities: activitiesWindow(NOW, 60) });
  await first.cd.sync({ athlete: 'i114320', days: 60 });
  // Next morning, same Redis: only 2026-11-05 is new.
  const nextNow = NOW + DAY;
  const second = make({ nowMs: nextNow, wellness: wellnessWindow(nextNow, 61), activities: activitiesWindow(nextNow, 61) });
  second.db['cg:cadence:history:i114320'] = first.db['cg:cadence:history:i114320'];
  const out = await second.cd.sync({ athlete: 'i114320', days: 14 });
  assert.deepEqual(out.added, ['2026-11-05']);
  assert.equal(out.total, 61);
  assert.equal(out.latest, '2026-11-05');
});

test('readiness: the formula is explicit — low HRV, good sleep, deep negative TSB', () => {
  const { cd } = make({ nowMs: NOW, wellness: [], activities: [] });
  // HRV 12 vs avg 20 (ratio 0.6 → 14.3), sleep 8h (30), TSB -20 (0) → 44.
  assert.equal(cd.readiness(12, 20, 8, -20), 44);
  // HRV above average, long sleep, fresh legs → 50 + 30 + 18 = 98.
  assert.equal(cd.readiness(23, 20, 8.5, 8), 98);
  // Nothing known → neutral half marks: 25 + 15 + 10 = 50.
  assert.equal(cd.readiness(null, null, null, null), 50);
  // Clamped at both ends: never 0, never 100.
  assert.equal(cd.readiness(40, 20, 12, 30), 99);
  assert.equal(cd.readiness(6, 20, 0, -40), 10);
  // Rick's real 10 Dec 2026 day, from his dashboard history: HRV 19 vs avg 21.9,
  // 8h sleep, TSB -6.8 → 67, exactly his generator's number that day.
  assert.equal(cd.readiness(19, 21.9, 8, -6.8), 67);
});

test('warnings: the same vocabulary and thresholds as Rick’s history', () => {
  const { cd } = make({ nowMs: NOW, wellness: [], activities: [] });
  const w = o => cd.warningFor(o);
  assert.equal(w({ readiness: 67, hrv: 19, hrvAvg: 21.9, sleepHrs: 8 }), null,
    '10 Dec 2026 is the one borderline his generator called SUPPRESSED (gap 2.9 vs the 3.0 threshold)');
  assert.equal(w({ readiness: 37, hrv: 19.1, hrvAvg: 24.6, sleepHrs: 5.6 }), 'LOW READINESS / HRV SUPPRESSED');
  assert.equal(w({ readiness: 18, hrv: 16.1, hrvAvg: 20.6, sleepHrs: 4 }), 'CRITICAL READINESS / HRV LOW / SEVERE SLEEP DEFICIT');
  assert.equal(w({ readiness: 70, hrv: 14, hrvAvg: 17.2, sleepHrs: 5.1 }), 'HRV LOW / SLEEP DEFICIT');
  assert.equal(w({ readiness: 60, hrv: 20, hrvAvg: 18, sleepHrs: 3.9 }), 'SEVERE SLEEP DEFICIT');
  assert.equal(w({ readiness: 45, hrv: 22, hrvAvg: 22, sleepHrs: 7 }), null, 'readiness 45 is not LOW (below 45 is)');
  assert.equal(w({ readiness: 30, hrv: 22, hrvAvg: 22, sleepHrs: 7 }), 'CRITICAL READINESS');
});

test('formLabel: the bands fitted to Rick’s 62 days', () => {
  const { cd } = make({ nowMs: NOW, wellness: [], activities: [] });
  assert.equal(cd.formLabel(26), 'Very Fresh');
  assert.equal(cd.formLabel(25), 'Fresh');
  assert.equal(cd.formLabel(6), 'Fresh');
  assert.equal(cd.formLabel(5), 'Neutral');
  assert.equal(cd.formLabel(-9.9), 'Neutral');
  assert.equal(cd.formLabel(-10), 'Fatigued');
  assert.equal(cd.formLabel(-24.9), 'Fatigued');
  assert.equal(cd.formLabel(-25), 'Very Fatigued');
  assert.equal(cd.formLabel(null), null);
});

test('missing spo2 degrades to null, and a day with no wellness record is skipped, not invented', async () => {
  const wellness = [
    { id: '2026-11-02', ctl: 88, atl: 94, hrv: 20, restingHR: 54, sleepSecs: 6 * 3600, weight: 73 },
    { id: '2026-11-03', ctl: 89, atl: 95, hrv: 22, restingHR: 53, sleepSecs: 7 * 3600, weight: 73, spo2: 95 },
    // 2026-11-04 has no wellness record at all.
  ];
  const { cd } = make({ nowMs: NOW, wellness, activities: [] });
  const out = await cd.sync({ athlete: 'i114320', days: 3 });
  assert.deepEqual(out.added, ['2026-11-02', '2026-11-03']);
  assert.deepEqual(out.missing, ['2026-11-04']);
  assert.equal(out.fields.spo2, true, 'one day carries spo2, so the field is confirmed present');
  const days = await cd.history({ athlete: 'i114320' });
  assert.equal(days.find(d => d.date === '2026-11-02').spo2, null, 'a day without spo2 records null, not a guess');
  assert.equal(days.find(d => d.date === '2026-11-03').spo2, 95);

  const noSpo2 = make({ nowMs: NOW, wellness: wellness.map(({ spo2, ...w }) => w), activities: [] });
  const out2 = await noSpo2.cd.sync({ athlete: 'i114320', days: 3 });
  assert.equal(out2.fields.spo2, false, 'no record carries spo2, so the field is reported absent');
});

test('a day with a wellness record but no ctl/atl is skipped', async () => {
  const wellness = [
    { id: '2026-11-03', hrv: 22, restingHR: 53, sleepSecs: 7 * 3600, weight: 73 },
    { id: '2026-11-04', ctl: 89, atl: 95, hrv: 21, restingHR: 53, sleepSecs: 8 * 3600, weight: 73 },
  ];
  const { cd } = make({ nowMs: NOW, wellness, activities: [] });
  const out = await cd.sync({ athlete: 'i114320', days: 2 });
  assert.deepEqual(out.added, ['2026-11-04']);
  assert.deepEqual(out.missing, ['2026-11-03']);
});

test('no token: sync refuses with 503 and status reports unconnected, not an error', async () => {
  const { cd } = make({ nowMs: NOW, wellness: [], activities: [], token: null });
  await assert.rejects(() => cd.sync({ athlete: 'i114320' }), err => err.status === 503 && /No Intervals.icu athlete connected/.test(err.message));
  assert.deepEqual(await cd.status({ athlete: 'i114320' }), { connected: false, athleteId: 'i114320', athleteName: '', days: 0, latest: null });
  const none = make({ nowMs: NOW, wellness: [], activities: [], token: null, last: null });
  assert.deepEqual(await none.cd.status({}), { connected: false, athleteId: null, athleteName: '', days: 0, latest: null });
});

test('an Intervals.icu error is reported, not mistaken for empty data', async () => {
  const { cd } = make({
    nowMs: NOW, wellness: [], activities: [],
    fetchImpl: async url => (String(url).includes('/wellness')
      ? { ok: false, status: 401, json: async () => ({}) }
      : { ok: true, json: async () => [] }),
  });
  await assert.rejects(() => cd.sync({ athlete: 'i114320' }), /Intervals.icu answered 401/);
});

test('a failed activities or profile fetch is best-effort: the days still compute, with nulls and a partial flag', async () => {
  const wellness = wellnessWindow(NOW, 3);
  const { cd } = make({
    nowMs: NOW, wellness, activities: [],
    fetchImpl: async url => {
      const u = String(url);
      if (u.includes('/wellness')) return { ok: true, json: async () => wellness };
      return { ok: false, status: 500, json: async () => ({}) };   // activities and profile both fail
    },
  });
  const out = await cd.sync({ athlete: 'i114320', days: 3 });
  assert.equal(out.added.length, 3, 'wellness alone is enough for a day');
  assert.deepEqual(out.partial, { activities: false, profile: false });
  const days = await cd.history({ athlete: 'i114320' });
  assert.equal(days[0].tss7d, null, 'unknown TSS is null, not a zero that claims a rest day');
  assert.equal(days[0].sessions7d, null);
  assert.equal(days[0].ftp, null);
  assert.equal(days[0].wkg, null);
  assert.equal(days[0].weightKg, 73, 'weight still comes from the wellness record');
});

// Through the app (runs in CI, not in the fixture harness — the harness has
// no api/server.js). Verified by inspection against main 0e3ee9da: the status
// route returns the unconnected object when no athlete is stored; the sync
// route's requireRole throws 401 without a staff token; with an admin token
// and no stored Intervals token, sync() throws 503.
test('through the app: cadence daily status reports unconnected, sync needs staff', async () => {
  const world = h.createWorld({});
  const app = await h.startApp(world);
  try {
    assert.deepEqual((await app.get('/api/cadence/daily/status')).body,
      { connected: false, athleteId: null, athleteName: '', days: 0, latest: null });
    assert.equal((await app.post('/api/cadence/daily/sync', { athlete: 'i114320', days: 14 })).status, 401);
    const token = await app.login('admin');
    assert.equal((await app.post('/api/cadence/daily/sync', { athlete: 'i114320', days: 14 }, { token })).status, 503);
  } finally { await app.close(); }
});
