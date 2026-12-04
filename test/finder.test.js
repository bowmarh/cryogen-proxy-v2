'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv();
let app, admin, rider;
before(async () => {
  app = await h.startApp(h.createWorld()); admin = await app.login('admin'); rider = await app.memberSession('1002');
  app.world.db['cg:rides'] = { n: JSON.stringify({ id: 'n', date: h.ymd(2), title: 'Sunday' }), later: JSON.stringify({ id: 'later', date: h.ymd(9), title: 'Later' }) };
  app.world.db['cg:rsvps'] = { 'n|ann lee': JSON.stringify({ name: 'Ann Lee' }), 'n|bob': JSON.stringify({ name: 'Bob Stone [CG]' }), 'later|cy': JSON.stringify({ name: 'Cy' }) };
});
after(() => app.close());

test('staff can find a rider by name or Zwift ID, with their buddy and anniversary; riders cannot', async () => {
  const any = (await app.get('/api/staff/find?q=ri', { token: admin })).body.hits;
  assert.ok(any.length > 0 && any.every(x => x.zwid));
  const z = any[0];
  await app.post('/api/community/since', { zwid: z.zwid, name: z.name, date: '2020-01-05' }, { token: admin });
  const again = (await app.get('/api/staff/find?q=' + z.zwid, { token: admin })).body.hits;
  assert.equal(again[0].zwid, z.zwid); assert.equal(again[0].since, '2020-01-05');
  assert.deepEqual((await app.get('/api/staff/find?q=x', { token: admin })).body.hits, [], 'too short');
  assert.ok([401, 403].includes((await app.get('/api/staff/find?q=ri', { token: rider })).status));
});

test("who's riding shows the next ride with first names only", async () => {
  assert.equal((await app.get('/api/rides/whos-riding')).status, 401);
  const r = (await app.get('/api/rides/whos-riding', { token: rider })).body.ride;
  assert.deepEqual([r.id, r.going, r.names.sort()], ['n', 2, ['Ann', 'Bob']]);
});
