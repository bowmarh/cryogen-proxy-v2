'use strict';
const test = require('node:test'), assert = require('node:assert');
const create = require('../lib/clubcal');
class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
const NOW = Date.parse('2026-12-28T09:00:00Z');   // a Monday
const make = over => create({ memberFromRequest: () => ({ zwid: '1', name: 'A' }), HttpError,
  loadTtt: async () => ({ week: { date: '2026-12-30', title: 'Midweek TTT', open: true } }),
  loadState: async () => ({ rides: [{ id: 'r1', date: '2026-12-29', time: '18:30', title: 'Social spin', pace: '2.5 w/kg' }, { id: 'r2', date: '2027-03-01', time: '10:00', title: 'Too far' }] }),
  zrl: { load: async () => ({ round: { start: '2026-12-28', weeks: 2, teams: [{ slot: 'Sat 17:00 UTC' }, { slot: 'Sat 17:00 UTC' }, { slot: 'Sun 09:30 UTC' }, { slot: 'nonsense' }] } }) },
  cover: { load: async () => ({}), view: () => ({ series: [{ title: 'Tuesday Social', pace: 'Easy', occurrences: [{ date: '2026-12-29', startMs: Date.parse('2026-12-29T19:00:00Z'), cancelled: false, gaps: ['sweeper'], cover: { leader: { name: 'Sam' }, sweeper: null } }, { date: '2027-01-05', startMs: Date.parse('2027-01-05T19:00:00Z'), cancelled: true, gaps: [], cover: {} }] }] }) }, ...over });

test('club calendar merges TTT, ZRL, rides and weekly rides in time order, within four weeks', async () => {
  const r = await make().build({}, NOW);
  assert.deepEqual(r.problems, []);
  assert.ok(r.items.every((x, i, a) => !i || a[i - 1].atMs <= x.atMs), 'sorted');
  assert.equal(r.items.find(x => x.title === 'Too far'), undefined, 'outside the window');
  const kinds = r.items.map(x => x.kind); for (const k of ['TTT', 'ZRL', 'Ride', 'Weekly ride']) assert.ok(kinds.includes(k), k);
  const zrl = r.items.filter(x => x.kind === 'ZRL');
  assert.equal(zrl.length, 4, 'two slots x two weeks; the unreadable slot is skipped');
  assert.equal(zrl[0].note, '2 CRYO-GEN teams'); assert.equal(zrl[0].atMs, Date.parse('2027-01-02T17:00:00Z'));
  const w = r.items.find(x => x.title === 'Tuesday Social' && !x.cancelled);
  assert.match(w.note, /Lead: Sam/); assert.equal(w.gaps, true);
  assert.equal(r.items.find(x => x.cancelled).title, 'Tuesday Social');
});
test('one failing source does not hide the others, and signed-out riders are refused', async () => {
  const r = await make({ loadState: async () => { throw new Error('x'); } }).build({}, NOW);
  assert.deepEqual(r.problems, ['Rides']); assert.ok(r.items.length >= 3);
  await assert.rejects(() => make({ memberFromRequest: () => null }).build({}, NOW), e => e.status === 401);
});
test('staff logins (no member session) can see the calendar too', async () => {
  const r = await make({ memberFromRequest: () => null, isStaff: () => true }).build({}, NOW);
  assert.ok(r.items.length > 3);
});
