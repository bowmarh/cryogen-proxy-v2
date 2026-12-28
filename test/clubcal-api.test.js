'use strict';
// The club calendar through the real app: who may see it, and the weekly-ride "I'm in" route.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv();
let app, rider, assoc, admin;
before(async () => {
  app = await h.startApp(h.createWorld());
  admin = await app.login('owner'); rider = await app.memberSession('1010', { name: 'Cal Rider' }); assoc = await app.memberSession('1011', { name: 'Cal Assoc', associate: true });
});
after(() => app.close());

test('the calendar needs a sign-in; members, Associates and staff can read it, only members and Associates can act', async () => {
  assert.equal((await app.get('/api/club-calendar')).status, 401);
  for (const [who, tok, act] of [['member', rider, true], ['associate', assoc, true], ['staff', admin, false]]) {
    const r = await app.get('/api/club-calendar', { token: tok });
    assert.equal(r.status, 200, who); assert.equal(r.body.canAct, act, who); assert.ok(Array.isArray(r.body.items), who);
  }
});

test('"I\'m in" on a ride that does not exist is a clear 404; staff cannot tick it', async () => {
  assert.equal((await app.post('/api/club-calendar/going', { series: 'nope', date: '2026-12-29' }, { token: rider })).status, 404);
  assert.equal((await app.post('/api/club-calendar/going', { series: 'nope', date: '2026-12-29' }, { token: assoc })).status, 404, 'Associates are allowed through');
  assert.equal((await app.post('/api/club-calendar/going', { series: 'nope', date: '2026-12-29' }, { token: admin })).status, 401);
  assert.equal((await app.post('/api/club-calendar/going', { series: 'nope', date: '2026-12-29' })).status, 401);
});
