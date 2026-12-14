'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { streaksFrom } = require('../lib/rideon');

test('streaksFrom: live streaks only, longest first, names matched ignoring case/spacing', () => {
  const today = '2026-12-11'; // a Friday
  const rides = [{ id: 'a', date: '2026-12-10' }, { id: 'b', date: '2026-12-03' }, { id: 'c', date: '2026-11-26' }, { id: 'd', date: '2026-10-01' }, { id: 'f', date: '2026-12-20' }];
  const rsvps = {
    a: [{ name: 'Ann  Rider' }, { name: 'Bob' }], b: [{ name: 'ann rider' }, { name: 'Bob' }], c: [{ name: 'Ann Rider' }],
    d: [{ name: 'Old Timer' }], f: [{ name: 'Future' }],
  };
  const out = streaksFrom({ rides, rsvps }, today);
  assert.deepEqual(out.map(x => [x.name, x.current]), [['Ann Rider', 3], ['Bob', 2]]);
  assert.equal(out[0].thisWeek, true);
});

test('monthFrom: this month only, past rides, riders counted per ride', () => {
  const { monthFrom } = require('../lib/rideon');
  const rides = [{ id: 'a', date: '2026-12-02' }, { id: 'b', date: '2026-12-09' }, { id: 'c', date: '2026-11-28' }, { id: 'd', date: '2026-12-20' }];
  const rsvps = { a: [{ name: 'Ann Rider' }, { name: 'Bob' }], b: [{ name: 'ann  rider' }], c: [{ name: 'Old' }], d: [{ name: 'Future' }] };
  const m = monthFrom({ rides, rsvps }, '2026-12-11');
  assert.equal(m.month, '2026-12'); assert.equal(m.rides, 2); assert.equal(m.places, 3); assert.equal(m.riders, 2);
  assert.deepEqual(m.byName, [{ name: 'Ann Rider', n: 2 }, { name: 'Bob', n: 1 }]);
});

test('challenges.publicView: this month only, safe fields', () => {
  const { publicView } = require('../lib/challenges');
  const rows = [
    { id: 'a', title: 'Dec rides', type: 'rides', month: '2026-12', members: 7, joined: true, secret: 'x', progress: { value: 3, target: 10, unit: 'rides', pct: 30, complete: false, extra: 1 } },
    { id: 'b', title: 'Nov', type: 'distance', month: '2026-11', members: 2 },
  ];
  const v = publicView(rows, '2026-12');
  assert.equal(v.length, 1); assert.equal(v[0].id, 'a'); assert.equal(v[0].secret, undefined);
  assert.deepEqual(v[0].progress, { value: 3, target: 10, unit: 'rides', pct: 30, complete: false });
});
