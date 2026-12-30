'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const rides = require('../lib/rides');

const D = 86400000, base = Date.parse('2027-01-06T12:00:00Z');   // a Wednesday
const act = (daysAgo, o = {}) => ({ id: String(daysAgo) + (o.zwid || 'a'), zwid: o.zwid || '1', name: 'Ride', start: new Date(base - daysAgo * D).toISOString(), m: 20000, ms: 3600000, up: 200, w: 180, hr: 140, ...o });

test('recent rides come newest first with week and month totals', () => {
  const s = rides.summarize([act(10), act(0), act(1)], base);
  assert.equal(s.recent[0].id, '0a'); assert.equal(s.recent.length, 3);
  assert.deepEqual(s.week, { rides: 2, km: 40, hours: 2, climb: 400 });   // Monday-based week: today (Wed) and yesterday (Tue)
  assert.equal(s.month.rides, 2);   // the ride 10 days ago was in December
  assert.equal(s.recent[0].km, 20); assert.equal(s.recent[0].minutes, 60);
});
test('junk activities are ignored', () => { assert.deepEqual(rides.summarize([{ id: 'x' }, null, { start: 'nope' }], base).recent, []); });

test('a weekly streak counts consecutive weeks and survives until the week is over', () => {
  const s = rides.streaks([act(0), act(7), act(14)], base);
  assert.equal(s.weeks.current, 3); assert.equal(s.weeks.best, 3);
  const last = rides.streaks([act(7), act(14)], base);   // nothing yet this week: last week's run still shows
  assert.equal(last.weeks.current, 2);
  const broken = rides.streaks([act(21), act(28)], base);
  assert.equal(broken.weeks.current, 0); assert.equal(broken.weeks.best, 2);
});
test('a daily streak needs back-to-back days; yesterday still counts', () => {
  assert.equal(rides.streaks([act(1), act(2), act(3)], base).days.current, 3);
  assert.equal(rides.streaks([act(0), act(2)], base).days.current, 1);
  assert.equal(rides.streaks([], base).days.best, 0);
});
test('trends list points oldest first with the change since the first', () => {
  const t = rides.trends([{ at: '2027-02-01', zftp: 260, racingScore: 300 }, { at: '2027-01-01', zftp: 250, racingScore: 280 }, { at: '2027-03-01', zftp: 265, racingScore: null }]);
  assert.equal(t.points[0].at, '2027-01-01'); assert.equal(t.change.zftp, 15); assert.equal(t.change.racingScore, 20); assert.equal(t.change.vo2max, null);
});
test('the board shows only opted-in riders, this month, ranked, with the name they had', () => {
  const all = [act(0, { zwid: '1' }), act(1, { zwid: '1', id: 'b' }), act(0, { zwid: '2', m: 90000, id: 'c' }), act(0, { zwid: '3', m: 500000, id: 'd' }), act(40, { zwid: '2', m: 999000, id: 'e' })];
  const rows = rides.board(all, { 1: { name: 'Ann' }, 2: { name: 'Bo' } }, 'km', '2027-01');
  assert.deepEqual(rows.map(r => r.name), ['Bo', 'Ann']);   // rider 3 never opted in; rider 2's old December ride is out of the month
  assert.equal(rows[0].km, 90); assert.equal(rows[1].rides, 2);
  assert.equal(rides.board(all, { 1: { name: 'Ann' } }, 'nonsense', '2027-01')[0].name, 'Ann');
});

test('routes need a signed-in member, and the opt-in flow adds and removes a rider', async () => {
  const store = { acts: { '1:a': JSON.stringify(act(0)) }, board: {}, hist: [] };
  const redis = async cmds => cmds.map(([c, k, f, v]) => {
    if (c === 'HGETALL') return k === 'cg:rides:board' ? Object.entries(store.board).flat() : Object.entries(store.acts).flat();
    if (c === 'HGET') return store.board[f] || null;
    if (c === 'HSET') { store.board[f] = v; return 1; } if (c === 'HDEL') { delete store.board[f]; return 1; }
    if (c === 'LRANGE') return store.hist; return null;
  });
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  let who = null;
  const { routes } = rides({ redis, HttpError, memberFromRequest: () => who, now: () => base });
  await assert.rejects(() => routes['GET /api/me/rides']({}), e => e.status === 401);
  who = { zwid: '1', name: 'Ann Lee' };
  assert.equal((await routes['GET /api/me/rides']({})).hasData, true);
  assert.equal((await routes['GET /api/rides/board']({}, null, {})).rows.length, 0);
  await routes['POST /api/me/rides/board']({}, { on: true });
  const b = await routes['GET /api/rides/board']({}, null, { by: 'km' });
  assert.equal(b.rows[0].name, 'Ann Lee'); assert.equal(b.riders, 1);
  await routes['POST /api/me/rides/board']({}, { on: false });
  assert.equal((await routes['GET /api/rides/board']({}, null, {})).rows.length, 0);
});
