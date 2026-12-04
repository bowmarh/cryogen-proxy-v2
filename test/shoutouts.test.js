'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv();
let app, ann, bob, admin;
before(async () => {
  const world = h.createWorld();
  for (let i = 0; i < 6; i++) world.members.push({ id: 7000 + i, zwift_id: String(7000 + i), name: `Extra Rider ${i}`, status: 'active', tier: 'full' });
  app = await h.startApp(world); admin = await app.login('owner');
  ann = await app.memberSession('1002', { name: 'Rider Two' }); bob = await app.memberSession('1003', { name: 'Rider Three' });
});
after(() => app.close());

test('a rider can thank a clubmate; the thanked rider and the club feed see it; limits hold', async () => {
  assert.equal((await app.get('/api/me/shoutouts')).status, 401);
  const found = (await app.get('/api/me/shoutouts/find?q=rider', { token: ann })).body.riders;
  assert.ok(found.length && found.every(r => r.zwid !== '1002'), 'not herself');
  assert.equal((await app.post('/api/me/shoutouts', { to: '1002', msg: 'me' }, { token: ann })).status, 400);
  assert.equal((await app.post('/api/me/shoutouts', { to: '1003', msg: 'x' }, { token: ann })).status, 400, 'too short');
  const s = (await app.post('/api/me/shoutouts', { to: '1003', msg: 'Great <b>sweep</b> on Sunday' }, { token: ann })).body;
  assert.equal(s.msg.includes('<'), false);
  assert.equal((await app.post('/api/me/shoutouts', { to: '1003', msg: 'again' }, { token: ann })).status, 409, 'once a day per person');
  const b = (await app.get('/api/me/shoutouts', { token: bob })).body;
  assert.equal(b.mine.length, 1); assert.match(b.recent[0].fromName, /Rider/);
  assert.equal((await app.get('/api/me/shoutouts', { token: ann })).body.mine.length, 0);
  await app.post('/api/community/shoutout/delete', { id: s.id }, { token: admin });
  assert.equal((await app.get('/api/me/shoutouts', { token: bob })).body.recent.length, 0);
  assert.equal((await app.post('/api/me/shoutouts', { to: '555555', msg: 'hello there' }, { token: ann })).status, 404, 'not in the club');
});

test('five thank-yous a day at most', async () => {
  const targets = app.world.members.map(m => String(m.zwift_id)).filter(z => z !== '1002' && z !== '1003').slice(-6);
  const codes = []; for (const z of targets.slice(0, 6)) codes.push((await app.post('/api/me/shoutouts', { to: z, msg: 'Thank you!' }, { token: ann })).status);
  assert.equal(codes[5], 429, 'the sixth is refused');
});
