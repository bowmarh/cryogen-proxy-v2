'use strict';
const test = require('node:test'), assert = require('node:assert');
const { lineupPushes } = require('../lib/lineuppush');
const week = { title: 'Thu TTT', teams: [{ id: 'a', name: 'Team A' }, { id: 'b', name: 'Team B' }], captains: { a: 'Ann' } };
const signups = [{ name: 'Ann', zwid: '1', available: true }, { name: 'Bob', zwid: '2', available: true }, { name: 'Cat', zwid: '3', available: true }, { name: 'Dan', available: true }, { name: 'Eve', zwid: '5', available: false }];
const assign = { ann: ['a'], bob: ['a', 'b'], dan: ['a'], eve: ['a'] };
test('one message per placed rider with a Zwift ID', () => {
  const r = lineupPushes(week, signups, assign);
  assert.deepStrictEqual(r.map(x => x.zwid), ['1', '2']);
});
test('captain is told, riders on two teams get both', () => {
  const r = lineupPushes(week, signups, assign);
  assert.match(r[0].body, /captain/); assert.strictEqual(r[1].title, "You're in Team A and Team B"); assert.doesNotMatch(r[1].body, /captain/);
});
test('unplaced, withdrawn and ID-less riders are skipped; bad input is safe', () => {
  assert.deepStrictEqual(lineupPushes(week, signups, {}), []); assert.deepStrictEqual(lineupPushes(null, null, null), []);
});
