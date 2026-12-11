'use strict';
// Slice A3 — Cadence coaching-note generation, plus the athletedata-audit
// fixes in cadenceDaily (overlapping-recording dedupe, sportSettings
// FTP/LTHR). Fixture-based: a fake Redis history and a fake callClaude, so
// no network and no Anthropic key. The live side (a real Claude reply, the
// wired route through api/server.js) is not covered here.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };
const NOTE_FIELDS = ['noteStatus', 'noteSessionTitle', 'noteSession', 'noteFocusTitle', 'noteFocus', 'noteFull'];

function makeDay(date, over = {}) {
  return {
    date, tsb: -6.8, ctl: 89, atl: 95.8, formLabel: 'Neutral', statusTag: 'NEUTRAL',
    readiness: 67, hrv: 19, hrvAvg: 21.9, rhr: 48, sleepHrs: 8, sleepAvg: 7.1,
    spo2: null, weightKg: 73, ftp: 282, lthr: 174, wkg: 3.86,
    tss7d: 302, sessions7d: 7, warning: null, races: null,
    noteStatus: null, noteSessionTitle: null, noteSession: null,
    noteFocusTitle: null, noteFocus: null, noteFull: null,
    ...over,
  };
}
const GOOD = JSON.stringify({
  noteStatus: 'Readiness 67 with neutral form: a normal training day.',
  noteSessionTitle: 'Endurance 75 minutes',
  noteSession: '75 minutes endurance, capped at 212W (75% FTP) and below 157bpm.',
  noteFocusTitle: 'Consistency',
  noteFocus: 'Keep the week steady and protect sleep.',
  // noteFull omitted on purpose: parseNote must compose it
});

function make({ days, callClaude, requireRole } = {}) {
  const db = { 'cg:cadence:history:i114320': JSON.stringify(days) };
  const redis = async cmds => cmds.map(c => h.redisRun(db, c));
  const daily = require('../lib/cadenceDaily')({
    redis, HttpError, requireRole,
    tokenFor: async () => ({ access: 'tok-abc', name: 'Rick Bowman' }),
    lastAthlete: async () => 'i114320',
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  });
  const calls = [];
  const note = require('../lib/cadenceNote')({
    redis, HttpError, requireRole, daily,
    callClaude: callClaude || (async (messages, maxTokens, system) => { calls.push({ messages, maxTokens, system }); return GOOD; }),
  });
  const stored = () => JSON.parse(db['cg:cadence:history:i114320']);
  return { note, daily, db, calls, stored };
}

test('only the six note fields are written; computed fields are untouched and noteFull is composed', async () => {
  const days = [makeDay('2026-12-10'), makeDay('2026-12-09', { readiness: 61 })];
  const { note, stored } = make({ days });
  const out = await note.generateForAthlete({ athlete: 'i114320' });
  assert.deepEqual(out, { athlete: 'i114320', generated: ['2026-12-10', '2026-12-09'], failed: [] });
  for (const [i, before] of days.entries()) {
    const after = stored()[i];
    for (const k of Object.keys(before)) {
      if (!NOTE_FIELDS.includes(k)) assert.deepEqual(after[k], before[k], `${k} must not change`);
    }
    for (const f of NOTE_FIELDS) assert.ok(typeof after[f] === 'string' && after[f].length, `${f} filled`);
    assert.match(after.noteFull, /Endurance 75 minutes: 75 minutes endurance/);
    assert.match(after.noteFull, /Consistency: Keep the week steady/);
  }
});

test('failure isolation: one Claude failure leaves that day untouched and the others still generate', async () => {
  const days = [makeDay('2026-12-10'), makeDay('2026-12-09'), makeDay('2026-12-08')];
  let n = 0;
  const { note, stored } = make({
    days,
    callClaude: async () => { n++; if (n === 2) throw new HttpError(502, 'The coach could not be reached just now.'); return GOOD; },
  });
  const out = await note.generateForAthlete({ athlete: 'i114320' });
  assert.deepEqual(out.generated, ['2026-12-10', '2026-12-08']);
  assert.deepEqual(out.failed, [{ date: '2026-12-09', error: 'The coach could not be reached just now.' }]);
  const failedDay = stored().find(d => d.date === '2026-12-09');
  assert.deepEqual(NOTE_FIELDS.map(f => failedDay[f]), [null, null, null, null, null, null], 'failed day exactly as computed');
  assert.equal(failedDay.readiness, 67);
  assert.ok(stored().find(d => d.date === '2026-12-10').noteFull);
  assert.ok(stored().find(d => d.date === '2026-12-08').noteFull);
});

test('bad JSON is a reported failure, never a half-written note; fences and extra keys are tolerated', async () => {
  const { note, stored } = make({ days: [makeDay('2026-12-10')], callClaude: async () => 'Sorry, here is your note: ride easy today.' });
  const out = await note.generateForAthlete({ athlete: 'i114320' });
  assert.deepEqual(out.generated, []);
  assert.equal(out.failed.length, 1);
  assert.equal(out.failed[0].date, '2026-12-10');
  assert.match(out.failed[0].error, /not JSON/);
  assert.equal(stored()[0].noteFull, null);

  const fenced = '```json\n' + JSON.stringify({ ...JSON.parse(GOOD), noteFull: 'Full text.', readiness: 1, evil: 'x' }) + '\n```';
  const parsed = note.parseNote(fenced);
  assert.deepEqual(Object.keys(parsed).sort(), [...NOTE_FIELDS].sort(), 'only the six fields survive');
  assert.equal(parsed.noteFull, 'Full text.');
  assert.throws(() => note.parseNote('{"noteStatus":"x"}'), /missing noteSessionTitle/);
  assert.throws(() => note.parseNote(''), /not JSON/);
});

test('cap: at most 3 notes per run, newest first; days that already have a note are skipped', async () => {
  const days = ['2026-12-10', '2026-12-09', '2026-12-08', '2026-12-07', '2026-12-06'].map(d => makeDay(d));
  days[1].noteFull = 'Already written.';
  const { note, calls, stored } = make({ days });
  const out = await note.generateForAthlete({ athlete: 'i114320' });
  assert.deepEqual(out.generated, ['2026-12-10', '2026-12-08', '2026-12-07']);
  assert.equal(calls.length, 3);
  assert.equal(stored().find(d => d.date === '2026-12-09').noteFull, 'Already written.');
  assert.equal(stored().find(d => d.date === '2026-12-06').noteFull, null, 'the 4th note-less day waits for the next run');
});

test('prompt: watt/HR caps come from the day ftp/lthr, HRV/sleep are attributed to their recorded date', () => {
  const { note } = make({ days: [] });
  const day = makeDay('2026-12-10');
  const prior = Array.from({ length: 10 }, (_, i) => makeDay(`2026-12-0${9 - i}`.slice(0, 10), { hrv: 30 - i }));
  const { system, user } = note.buildPrompt(day, prior);
  assert.match(user, /FTP for 2026-12-10 is 282W/);
  assert.match(user, /endurance at or below 212W \(75% FTP\)/);
  assert.match(user, /LTHR for 2026-12-10 is 174bpm/);
  assert.match(user, /recorded for 2026-12-10/);
  assert.match(user, /each figure belongs to its own recorded date, not to 2026-12-10/);
  assert.match(system, /never present a previous date's HRV or sleep as today's/);
  assert.match(system, /Do not invent a device or data source/);
  assert.match(system, /no medical advice/i);
  assert.match(system, /mandatory rest/);
  assert.match(system, /strict JSON only/);
  // Only the day plus up to 7 prior records are sent.
  assert.ok(user.includes('"date":"2026-12-03"'), '7th prior record included');
  assert.ok(!user.includes('"date":"2026-12-02"'), '8th prior record is not sent');
});

test('prompt: null ftp/lthr means %FTP/RPE only — never invented watts or bpm', () => {
  const { note } = make({ days: [] });
  const { user } = note.buildPrompt(makeDay('2026-12-10', { ftp: null, lthr: null, wkg: null }), []);
  assert.match(user, /FTP for 2026-12-10 is null/);
  assert.match(user, /only as %FTP and RPE/);
  assert.match(user, /Never invent watts/);
  assert.match(user, /Do not give heart-rate bpm targets/);
  assert.ok(!/\d+W\b/.test(user.replace(/"ftp":null/g, '')), 'no watt figure is offered to copy');
});

test('route is staff-only', async () => {
  const requireRole = (req, roles) => { assert.deepEqual(roles, ['admin', 'mod']); throw new HttpError(401, 'Staff only.'); };
  const { note } = make({ days: [makeDay('2026-12-10')], requireRole });
  await assert.rejects(() => note.routes['POST /api/cadence/note/generate']({}, { athlete: 'i114320' }),
    err => err.status === 401);
});

test('applyNote sets only the six note fields and returns false for an absent date', async () => {
  const { daily, stored } = make({ days: [makeDay('2026-12-10')] });
  assert.equal(await daily.applyNote('i114320', '2026-12-01', { noteFull: 'x' }), false);
  assert.equal(await daily.applyNote('i114320', '2026-12-10', { noteFull: 'x', readiness: 1, date: '2020-01-01' }), true);
  const day = stored()[0];
  assert.equal(day.noteFull, 'x');
  assert.equal(day.readiness, 67, 'computed fields cannot be overwritten through applyNote');
  assert.equal(day.date, '2026-12-10');
});

test('dedupe: overlapping Zwift+Garmin recordings count once (higher load kept); distinct sessions both count', () => {
  const { daily } = make({ days: [] });
  const zwift = { start_date_local: '2026-12-09T07:00:00', type: 'VirtualRide', elapsed_time: 3116, icu_training_load: 46 };
  const garmin = { start_date_local: '2026-12-09T07:02:00', type: 'Ride', elapsed_time: 3050, icu_training_load: 40 };
  const evening = { start_date_local: '2026-12-09T18:00:00', type: 'Ride', elapsed_time: 3600, icu_training_load: 80 };
  assert.deepEqual(daily.dedupeActivities([garmin, zwift]), [zwift], 'one ride, the fuller recording kept');
  assert.equal(daily.dedupeActivities([zwift, evening]).length, 2, 'morning and evening are distinct');
  // No durations: starts within 5 minutes are duplicates, 30 minutes apart are not.
  const a = { start_date_local: '2026-12-09T07:00:00', type: 'Ride', icu_training_load: 46 };
  const b = { start_date: '2026-12-09T07:04:00Z', type: 'VirtualRide', icu_training_load: 44 };
  const c = { start_date_local: '2026-12-09T07:30:00', type: 'Ride', icu_training_load: 20 };
  assert.equal(daily.dedupeActivities([a, b]).length, 1);
  assert.equal(daily.dedupeActivities([a, c]).length, 2);
  // Through computeDay: the duplicated Wednesday counts once in tss7d/sessions7d.
  const day = daily.computeDay({
    date: '2026-12-09',
    wellness: { id: '2026-12-09', ctl: 89, atl: 95, hrv: 20, restingHR: 50, sleepSecs: 8 * 3600, weight: 73 },
    prior: [], activities: [zwift, garmin, evening], profile: { ftp: 282, lthr: 174, weight: 73 },
  });
  assert.equal(day.sessions7d, 2);
  assert.equal(day.tss7d, 126);
});

test('sportSettings: cycling FTP/LTHR win over the stale top-level anchor; top-level is the fallback', () => {
  const { daily } = make({ days: [] });
  const wellness = { id: '2026-12-10', ctl: 89, atl: 95, hrv: 19, restingHR: 48, sleepSecs: 8 * 3600, weight: 73 };
  const profile = {
    ftp: 254, lthr: 175, weight: 73,
    sportSettings: [
      { types: ['Run'], ftp: 0, lthr: 180 },
      { types: ['Ride', 'VirtualRide'], ftp: 282, lthr: 174 },
    ],
  };
  const day = daily.computeDay({ date: '2026-12-10', wellness, prior: [], activities: [], profile });
  assert.equal(day.ftp, 282, 'cycling sportSettings FTP, not the stale 254');
  assert.equal(day.lthr, 174);
  assert.equal(day.wkg, 3.86);
  const fallback = daily.computeDay({ date: '2026-12-10', wellness, prior: [], activities: [], profile: { ftp: 254, lthr: 175, weight: 73 } });
  assert.equal(fallback.ftp, 254);
  assert.equal(fallback.lthr, 175);
  const none = daily.computeDay({ date: '2026-12-10', wellness, prior: [], activities: [], profile: null });
  assert.equal(none.ftp, null, 'never hard-coded');
  assert.equal(none.lthr, null);
});
