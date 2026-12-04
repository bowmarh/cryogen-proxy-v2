'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv();
let app, admin, rider;
before(async () => {
  app = await h.startApp(h.createWorld()); admin = await app.login('admin'); rider = await app.memberSession('1002');
  app.world.db['cg:rides'] = {
    past: JSON.stringify({ id: 'past', date: h.ymd(-2), title: 'Sunday social' }),
    old: JSON.stringify({ id: 'old', date: h.ymd(-30), title: 'Ancient' }),
    next: JSON.stringify({ id: 'next', date: h.ymd(3), title: 'Next Sunday' }),
  };
});
after(() => app.close());

test('a rider can rate a recent ride once; old and future rides are closed; staff see no names', async () => {
  assert.equal((await app.get('/api/me/ride-feedback')).status, 401);
  assert.deepEqual((await app.get('/api/me/ride-feedback', { token: rider })).body.rides.map(r => r.id), ['past']);
  assert.equal((await app.post('/api/me/ride-feedback', { rideId: 'past', score: 9 }, { token: rider })).status, 400);
  assert.equal((await app.post('/api/me/ride-feedback', { rideId: 'old', score: 3 }, { token: rider })).status, 404);
  assert.equal((await app.post('/api/me/ride-feedback', { rideId: 'next', score: 3 }, { token: rider })).status, 404);
  assert.equal((await app.post('/api/me/ride-feedback', { rideId: 'past', score: 3, note: 'Great <b>pace</b>' }, { token: rider })).body.ok, true);
  assert.equal((await app.get('/api/me/ride-feedback', { token: rider })).body.rides.length, 0, 'already rated');
  const other = await app.memberSession('1003'); await app.post('/api/me/ride-feedback', { rideId: 'past', score: 1 }, { token: other });
  const fb = (await app.get('/api/community/ridefeedback', { token: admin })).body.rides;
  assert.deepEqual([fb[0].count, fb[0].avg], [2, 2]);
  assert.equal(JSON.stringify(fb).includes('1002') || JSON.stringify(fb).includes('<'), false);
  assert.ok([401, 403].includes((await app.get('/api/community/ridefeedback', { token: rider })).status));
});

test('the ride leader checklist is kept per ride', async () => {
  const c = (await app.get('/api/community/checklist', { token: admin })).body;
  assert.deepEqual(c.rides.map(r => r.id), ['next']); assert.equal(c.items.length, 5);
  assert.deepEqual((await app.post('/api/community/checklist', { rideId: 'next', item: 1 }, { token: admin })).body.done, [1]);
  await app.post('/api/community/checklist', { rideId: 'next', item: 0 }, { token: admin });
  assert.deepEqual((await app.post('/api/community/checklist', { rideId: 'next', item: 1, done: false }, { token: admin })).body.done, [0]);
  assert.equal((await app.post('/api/community/checklist', { rideId: 'next', item: 9 }, { token: admin })).status, 400);
  assert.equal((await app.post('/api/community/checklist', { rideId: 'zzz', item: 1 }, { token: admin })).status, 404);
});
