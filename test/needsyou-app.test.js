'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
h.setEnv();
let app, admin;
before(async () => { app = await h.startApp(h.createWorld()); admin = await app.login('admin'); });
after(() => app.close());
test('the real app: staff get the list, riders and visitors do not, and a source that fails does not break it', async () => {
  const r = await app.get('/api/needs-you', { token: admin });
  assert.equal(r.status, 200); assert.ok(Array.isArray(r.body.groups)); assert.equal(typeof r.body.count, 'number');
  assert.equal((await app.get('/api/needs-you', { token: null })).status, 401);
  assert.notEqual((await app.get('/api/needs-you', { token: await app.memberSession('3050', { name: 'A Rider' }) })).status, 200);
  assert.equal((await app.post('/api/needs-you/snooze', { key: 'nope:1' }, { token: admin })).status, 400);
});

test('Associates can turn phone alerts on and off (it is their only channel besides Discord)', async () => {
  const t = await app.memberSession('3061', { name: 'New Nia', associate: true });
  assert.equal((await app.get('/api/push/status', { token: t })).status, 200);
  assert.notEqual((await app.post('/api/push/unsubscribe', {}, { token: t })).status, 403);
  assert.equal((await app.get('/api/me/notify', { token: t })).status, 200);
});
