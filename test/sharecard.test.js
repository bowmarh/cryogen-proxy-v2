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
