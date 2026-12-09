'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv();
let app, admin;
before(async () => { app = await h.startApp(h.createWorld()); admin = await app.login('admin'); });
after(() => app.close());
const A = { get token() { return admin; } };

test('staff post a notice, each member clears it for themselves with Got it, and staff see the count', async () => {
  assert.equal((await app.post('/api/notices', { title: 'x' }, A)).status, 400);
  assert.equal((await app.post('/api/notices', { title: 'Ride moved', link: 'javascript:alert(1)' }, A)).status, 400);
  const made = await app.post('/api/notices', { title: 'Ride moved to Thursday', text: 'See you there', urgent: true, link: 'https://club.cryogen.team', until: h.ymd(3) }, A);
  assert.equal(made.status, 200); const id = made.body.id;
  const [a, b] = [await app.memberSession('2101'), await app.memberSession('2102')];
  assert.equal((await app.get('/api/notices', { token: a })).body.notices.length, 1);
  assert.equal((await app.post('/api/notices/ack', { id }, { token: a })).status, 200);
  assert.equal((await app.get('/api/notices', { token: a })).body.notices.length, 0, 'gone for the one who tapped Got it');
  assert.equal((await app.get('/api/notices', { token: b })).body.notices.length, 1, 'still there for everyone else');
  const staffView = (await app.get('/api/notices', A)).body.notices[0]; assert.equal(staffView.acks, 1); assert.equal(staffView.urgent, true);
  assert.equal((await app.post('/api/notices', { title: 'Nope nope' }, { token: a })).status, 401);   // members cannot post
  assert.equal((await app.post('/api/notices/remove', { id }, A)).status, 200);
  assert.equal((await app.get('/api/notices', { token: b })).body.notices.length, 0);
});

test('an ended notice disappears, and only signed-in people can read notices', async () => {
  assert.equal((await app.get('/api/notices')).status, 401);
  const m = await app.post('/api/notices', { title: 'Short notice', until: h.ymd(0) }, A); assert.equal(m.status, 200);
  assert.equal((await app.post('/api/notices', { title: 'Old notice', until: '2020-01-01' }, A)).status, 400);
  assert.equal((await app.get('/api/notices', { token: await app.memberSession('2103') })).body.notices.length, 1);   // still shown on its last day
});
