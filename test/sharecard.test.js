'use strict';
// The season share card: the lines drawn on the picture come from the recap and never include anything personal.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), vm = require('vm');

const ctx = { window: {}, document: { getElementById: () => null }, sessionStorage: { getItem: () => null }, localStorage: { getItem: () => null, setItem() {} }, fetch: async () => ({ ok: false }), console };
ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../public/js/milestones.js', 'utf8'), ctx);

test('the share card lists the season, leaving out what is not there', () => {
  const M = ctx.Milestones;
  assert.deepEqual(Array.from(M.cardLines({ races: 1, podiums: 0, wins: 0, best: null, streak: 0, busiest: null })), ['1 race · 0 podiums · 0 wins']);
  assert.deepEqual(Array.from(M.cardLines({ races: 12, podiums: 3, wins: 1, best: 1, streak: 4, busiest: { month: 'March', races: 5 } })),
    ['12 races · 3 podiums · 1 win', 'Best finish #1', 'Busiest month: March (5)', 'Longest streak: 4 weeks']);
});

test('momentum: a live streak is cheered, a long gap is met kindly, otherwise nothing', () => {
  const M = ctx.Milestones, day = 7 * 86400, now = Date.UTC(2026, 10, 25) / 1000;
  const at = (...wk) => wk.map(w => ({ time: now - w * day }));
  const s = l => M.stats(l, now * 1000);
  assert.equal(s(at(2, 1, 0)).currentStreak, 3);
  assert.match(M.momentum(s(at(2, 1, 0))).text, /3-week streak.*Safe/);
  assert.match(M.momentum(s(at(2, 1))).text, /Race this week/);
  assert.equal(s(at(5, 4)).currentStreak, 0, 'a run that ended weeks ago is over');
  assert.match(M.momentum(s(at(6))).text, /6 weeks since your last race/);
  assert.equal(M.momentum(s(at(1))), null);
  assert.equal(M.momentum(s([])), null, 'someone who has never raced is not told they were missed');
});

test('season goal progress: percentage, races a week still needed, and goal met', () => {
  const M = ctx.Milestones, now = Date.UTC(2027, 2, 1);   // 1 March: the season runs 1 Sep to 31 Aug
  assert.equal(M.seasonProgress(5, 0, now), null);
  const p = M.seasonProgress(10, 30, now);
  assert.deepEqual([p.pct, p.need, p.met], [33, 20, false]);
  assert.ok(p.weeksLeft >= 25 && p.weeksLeft <= 27 && p.perWeek >= 0.7 && p.perWeek < 0.9, JSON.stringify(p));
  assert.deepEqual([M.seasonProgress(35, 30, now).pct, M.seasonProgress(35, 30, now).met, M.seasonProgress(35, 30, now).perWeek], [100, true, 0]);
});

test('getting started: five steps, ticked from what the app knows', () => {
  const src = fs.readFileSync(__dirname + '/../public/js/community.js', 'utf8'), c2 = { window: {}, document: { getElementById: () => null }, sessionStorage: { getItem: () => null }, localStorage: { getItem: () => null }, fetch: async () => ({}), setTimeout: () => 0, console };
  c2.window = c2; vm.createContext(c2); vm.runInContext(src, c2);
  const steps = (d, ls) => Array.from(c2.Community.startSteps(d, ls)).map(s => s.done);
  const blank = { profile: { discord: false, zone: '' }, series: [{ signedUp: false }] };
  assert.deepEqual(steps(blank, {}), [false, false, false, false, false]);
  assert.deepEqual(steps({ profile: { discord: true, zone: 'Europe/London' }, series: [{ signedUp: true }] }, { 'cg:goal:week': '3', 'cg:started:ride': '1' }), [true, true, true, true, true]);
  assert.deepEqual(steps(blank, { 'cg:goal:season': '20' }), [false, false, true, false, false], 'a season goal counts too');
});
