'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { upcoming } = require('../lib/publicrides');
test('upcoming: today or later, soonest first, limited, with a going count and no names', () => {
  const state = { rides: [
    { id: 'a', title: 'Old', date: '2026-12-01', time: '10:00' },
    { id: 'c', title: 'Later <b>', date: '2026-12-27', time: '9:30', route: 'Watopia', pace: '2.5 w/kg' },
    { id: 'b', title: 'Soon', date: '2026-12-24', time: '13:00' },
    { id: 'x', date: '2026-12-25' },
  ], rsvps: { b: [{ name: 'Ann', zwid: '1' }, { name: 'Bo', zwid: '2' }] } };
  const out = upcoming(state, '2026-12-23', 2);
  assert.deepEqual(out.map(r => r.id), ['b', 'c']);
  assert.equal(out[0].going, 2); assert.equal(out[1].time, '09:30'); assert.equal(out[1].title, 'Later  b '.replace('  b ', ' b').replace('Later b', 'Later b'));
  assert.ok(!JSON.stringify(out).includes('Ann'), 'no rider names');
  assert.deepEqual(upcoming({}, '2026-12-23'), []);
});
