'use strict';
// The community desk: newcomer buddies, anniversaries and the records board. Staff keep them; a rider sees the records and what concerns them.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv();
let app, admin, mod, rider, other;
before(async () => {
  app = await h.startApp(h.createWorld());
  admin = await app.login('admin'); mod = await app.login('mod');
  rider = await app.memberSession('1002'); other = await app.memberSession('1003');
});
after(() => app.close());
const staff = () => app.get('/api/community/staff', { token: admin }).then(r => r.body);

test('only staff can read or change the community desk, and riders need to sign in', async () => {
  assert.equal((await app.get('/api/community/staff')).status, 401);
  assert.ok([401, 403].includes((await app.get('/api/community/staff', { token: rider })).status), 'a rider is not staff');
  assert.ok([401, 403].includes((await app.post('/api/community/record', { title: 'x', holder: 'y', value: 'z' }, { token: rider })).status));
  assert.equal((await app.get('/api/me/community')).status, 401);
  assert.equal((await app.get('/api/community/staff', { token: mod })).status, 200);
});

test('a buddy pair is tracked step by step and is validated', async () => {
  assert.equal((await app.post('/api/community/buddy', { newcomerName: 'New Rider' }, { token: admin })).status, 400, 'a buddy is needed');
  assert.equal((await app.post('/api/community/buddy', { newcomerZwid: '1002', buddyZwid: '1002' }, { token: admin })).status, 400, 'not their own buddy');
  const b = (await app.post('/api/community/buddy', { newcomerZwid: '1002', newcomerName: 'Rider Two', buddyZwid: '1003', buddyName: '<b>Buddy</b>', note: 'likes the Sunday ride' }, { token: admin })).body;
  assert.equal(b.of, 4); assert.equal(b.done, 0);
  assert.equal(b.buddy.name.includes('<'), false);
  assert.equal((await app.post('/api/community/buddy/step', { id: b.id, step: 'nonsense' }, { token: admin })).status, 400);
  assert.equal((await app.post('/api/community/buddy/step', { id: 'nope', step: 'hello' }, { token: admin })).status, 404);
  await app.post('/api/community/buddy/step', { id: b.id, step: 'hello' }, { token: admin });
  const s = (await app.post('/api/community/buddy/step', { id: b.id, step: 'ride1' }, { token: admin })).body;
  assert.equal(s.done, 2); assert.equal(s.complete, false);
  assert.equal((await app.post('/api/community/buddy/step', { id: b.id, step: 'ride1', done: false }, { token: admin })).body.done, 1, 'a step can be undone');
  // each rider sees only their own pair
  const mine = (await app.get('/api/me/community', { token: rider })).body.buddies, theirs = (await app.get('/api/me/community', { token: other })).body.buddies;
  assert.deepEqual([mine[0].role, theirs[0].role], ['newcomer', 'buddy']);
  assert.equal(JSON.stringify(mine).includes('likes the Sunday'), false, 'staff notes stay private');
  assert.equal((await app.post('/api/community/buddy/delete', { id: b.id }, { token: admin })).body.ok, true);
  assert.equal((await staff()).buddies.length, 0);
});

test('anniversaries list the next 30 days (and the last 3) for members of a year or more', async () => {
  const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10), back = (n, yrs) => `${Number(day(n).slice(0, 4)) - yrs}${day(n).slice(4)}`;
  assert.equal((await app.post('/api/community/since', { zwid: '1002', name: 'Rider Two', date: day(5) }, { token: admin })).status, 400, 'not in the future');
  assert.equal((await app.post('/api/community/since', { zwid: '1002', name: 'Rider Two', date: '2025-02-30' }, { token: admin })).status, 400, 'a real date');
  assert.equal((await app.post('/api/community/since', { name: 'No ID', date: day(-400) }, { token: admin })).status, 400, 'an ID is needed');
  await app.post('/api/community/since', { zwid: '1002', name: 'Rider Two', date: back(0, 2) }, { token: admin });   // today, 2 years
  await app.post('/api/community/since', { zwid: '1003', name: 'Rider Three', date: back(10, 1) }, { token: admin });   // in 10 days, 1 year
  await app.post('/api/community/since', { zwid: '1004', name: 'Rider Four', date: back(60, 3) }, { token: admin });   // too far off
  await app.post('/api/community/since', { zwid: '1005', name: 'Rider Five', date: day(-100) }, { token: admin });   // not yet a year
  const a = (await staff()).anniversaries;
  assert.deepEqual(a.map(x => [x.zwid, x.years, x.inDays]), [['1002', 2, 0], ['1003', 1, 10]]);
  const me = (await app.get('/api/me/community', { token: rider })).body;
  assert.deepEqual([me.anniversary.years, me.anniversary.today], [2, true]);
  assert.equal((await app.get('/api/me/community', { token: other })).body.anniversary, null, 'only today or the next 0 days, so a future one is not shown');
  await app.post('/api/community/since/delete', { zwid: '1002' }, { token: admin });
  assert.equal((await staff()).since.some(s => s.zwid === '1002'), false);
});

test('the records board: staff edit it, riders read it, and bad entries are refused', async () => {
  assert.equal((await app.post('/api/community/record', { title: 'Longest ride' }, { token: admin })).status, 400);
  assert.equal((await app.post('/api/community/record', { title: 'x', holder: 'y', value: 'z', date: 'soon' }, { token: admin })).status, 400);
  const r = (await app.post('/api/community/record', { title: 'Best 20 min', holder: 'Ann', value: '4.1 w/kg', date: '2026-11-02', category: 'Power' }, { token: mod })).body;
  const edited = (await app.post('/api/community/record', { id: r.id, title: 'Best 20 min', holder: 'Bob', value: '4.3 w/kg', category: 'Power' }, { token: admin })).body;
  assert.equal(edited.id, r.id);
  const list = (await app.get('/api/me/community', { token: rider })).body.records;
  assert.deepEqual(list.map(x => [x.title, x.holder]), [['Best 20 min', 'Bob']], 'edited in place, not duplicated');
  await app.post('/api/community/record/delete', { id: r.id }, { token: admin });
  assert.equal((await app.get('/api/me/community', { token: rider })).body.records.length, 0);
});

test('a rider asking a team to answer before any ZRL round exists is told no, not given an error', async () => {
  assert.equal((await app.post('/api/me/cockpit/nudge', {}, { token: rider })).status, 403);
});
