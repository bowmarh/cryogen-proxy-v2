'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const make = (events, db = {}, rideOnWeek) => {
  const redis = async cmds => cmds.map(c => h.redisRun(db, c)), posted = [];
  const clubResults = { list: async () => events, leaderboard: async () => ({ challenge: { done: 31, goal: 45 } }) };
  const feed = { add: async (ch, p) => { posted.push([ch, p.content]); return true; } };
  return { d: require('../lib/clubdigest')({ redis, clubResults, feed, ...(rideOnWeek ? { rideOnWeek } : {}) }), posted };
};
const MON = Date.parse('2026-11-23T09:00:00Z'), ev = (t, riders) => ({ id: String(t), time: t / 1000, riders });

test('the weekly club news line sums up the last seven days and is posted once a week', async () => {
  const { d, posted } = make([
    ev(MON - 2 * 864e5, [{ zwid: '1', name: 'Ann Able [CRYO]', catPos: 1 }, { zwid: '2', name: 'Bo Brown', catPos: 7 }]),
    ev(MON - 5 * 864e5, [{ zwid: '1', name: 'Ann Able [CRYO]', catPos: 3 }]),
    ev(MON - 20 * 864e5, [{ zwid: '3', name: 'Old', catPos: 1 }]),   // too old to count
  ]);
  const out = await d.runSchedule(MON);
  assert.deepEqual(out, ['Last week: 3 finishes from 2 riders, 2 podiums. Best: Ann (1st). Club challenge: 31/45.']);
  assert.deepEqual(posted.map(p => p[0]), ['news']);
  assert.deepEqual(await d.runSchedule(MON + 3600000), [], 'the same week is never posted twice');
  assert.equal((await d.runSchedule(MON + 7 * 864e5 - 1)).length, 0, 'still the same Monday-based week');
});

test('nothing is posted with no finishes, or before the morning', async () => {
  const quiet = make([]);
  assert.deepEqual(await quiet.d.runSchedule(MON), []);
  assert.equal(quiet.posted.length, 0);
  const early = make([ev(MON - 864e5, [{ zwid: '1', name: 'Ann', catPos: 2 }])]);
  assert.deepEqual(await early.d.runSchedule(Date.parse('2026-11-23T03:00:00Z')), []);
  assert.equal((await early.d.runSchedule(MON)).length, 1, 'later that morning it goes out');
});

test('Ride Ons given on social rides join the weekly line, and a week with only Ride Ons is still worth a line', async () => {
  const races = [ev(MON - 2 * 864e5, [{ zwid: '1', name: 'Ann Able [CRYO]', catPos: 1 }])];
  const both = make(races, {}, async () => ({ total: 5, top: { name: 'Bo Brown', n: 3 } }));
  assert.deepEqual(await both.d.runSchedule(MON), ['Last week: 1 finish from 1 rider, 1 podium. Best: Ann (1st). 💪 5 Ride Ons given on social rides, most to Bo (3). Club challenge: 31/45.']);
  const single = make(races, {}, async () => ({ total: 1, top: { name: 'Bo Brown', n: 1 } }));
  assert.match((await single.d.runSchedule(MON))[0], /💪 1 Ride On given on social rides, most to Bo \(1\)\./);
  const onlyRideOns = make([], {}, async () => ({ total: 2, top: { name: 'Cy Cole', n: 2 } }));
  assert.deepEqual(await onlyRideOns.d.runSchedule(MON), ['Last week: 💪 2 Ride Ons given on social rides, most to Cy (2).']);
});

test('no Ride Ons, or a Ride On lookup that fails, leaves the weekly line exactly as it was', async () => {
  const races = [ev(MON - 2 * 864e5, [{ zwid: '1', name: 'Ann Able [CRYO]', catPos: 1 }])];
  const plain = 'Last week: 1 finish from 1 rider, 1 podium. Best: Ann (1st). Club challenge: 31/45.';
  assert.deepEqual(await make(races, {}, async () => ({ total: 0, top: null })).d.runSchedule(MON), [plain]);
  assert.deepEqual(await make(races, {}, async () => null).d.runSchedule(MON), [plain]);
  assert.deepEqual(await make(races, {}, async () => { throw new Error('storage down'); }).d.runSchedule(MON), [plain]);
  const quiet = make([], {}, async () => ({ total: 0, top: null }));
  assert.deepEqual(await quiet.d.runSchedule(MON), [], 'nothing at all to say: nothing is posted');
});

test('the Monday post also goes to Discord with anniversaries and new records, and a Discord failure does not lose the bell line', async () => {
  const db = {}, redis = async cmds => cmds.map(c => h.redisRun(db, c)), bell = [], discord = [];
  const mk = post => require('../lib/clubdigest')({ redis, clubResults: { list: async () => [], leaderboard: async () => ({}) }, feed: { add: async (c, p) => bell.push(p.content) }, extra: async () => '🎂 Anniversaries this week: Ann (2 years).', post });
  assert.deepEqual(await mk(async t => { discord.push(t); }).runSchedule(MON), ['🎂 Anniversaries this week: Ann (2 years).']);
  assert.equal(discord.length, 1); assert.equal(bell.length, 1);
  assert.equal((await mk(async () => { throw new Error('discord down'); }).runSchedule(MON + 8 * 864e5)).length, 1, 'bell still posted');
  assert.equal(bell.length, 2);
});

test('the community desk builds the Monday line from anniversaries and recent records', async () => {
  const db = {}, redis = async cmds => cmds.map(c => h.redisRun(db, c));
  const c = require('../lib/community')({ redis, HttpError: Error, requireRole: () => 'admin', memberFromRequest: () => null, now: () => MON });
  const y = Number(new Date(MON).toISOString().slice(0, 4)) - 2, d2 = new Date(MON + 2 * 864e5).toISOString().slice(4, 10);
  await c.routes['POST /api/community/since']({}, { zwid: '5', name: 'Ann Able [CRYO]', date: `${y}${d2}` });
  await c.routes['POST /api/community/record']({}, { title: 'Best 20 min', holder: 'Bo Brown', value: '4.3 w/kg' });
  assert.equal(await c.weekLine(), '🎂 Anniversaries this week: Ann (2 years). 🏆 New records: Best 20 min: Bo 4.3 w/kg.');
});
