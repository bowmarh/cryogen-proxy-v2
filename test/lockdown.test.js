'use strict';
// With member login on (the live setting) the sign-up lists, roster and member list are for signed-in people only, and the Intervals.icu "who is connected" detail is for staff only.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv(); process.env.REQUIRE_MEMBER_LOGIN = '1';
let app, admin, rider;
before(async () => { app = await h.startApp(h.createWorld()); admin = await app.login('admin'); rider = await app.memberSession('3081', { name: 'Some Rider' }); });
after(() => { delete process.env.REQUIRE_MEMBER_LOGIN; return app.close(); });

test('sign-up lists: refused signed out, served to riders and staff', async () => {
  assert.equal((await app.get('/api/state', { token: null })).status, 401);
  assert.equal((await app.get('/api/state', { token: rider })).status, 200);
  assert.equal((await app.get('/api/state', { token: admin })).status, 200);
});
test('roster: signed out gets an empty locked reply, riders and staff get the real one', async () => {
  const out = (await app.get('/api/roster', { token: null })).body;
  assert.deepEqual([out.locked, out.riders.length, out.members], [true, 0, undefined]);
  const r = (await app.get('/api/roster', { token: rider })).body; assert.ok(!r.locked && r.riders.length > 0);
  assert.ok(Array.isArray((await app.get('/api/roster', { token: admin })).body.members));
});
test('Intervals.icu status and verify name nobody to the public', async () => {
  const s = (await app.get('/api/intervals/status', { token: null })).body, v = (await app.get('/api/intervals/verify', { token: null })).body;
  assert.ok(!('athleteName' in s) && !('athleteId' in s) && !('athleteId' in v));
  assert.ok('athleteId' in (await app.get('/api/intervals/status', { token: admin })).body);
});
