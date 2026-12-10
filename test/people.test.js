'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
h.setEnv();
let app, admin, world;
before(async () => { world = h.createWorld(); world.wpUsers = [{ id: 77, name: 'Rider Two', email: 'rider.two@example.test', slug: 'ridertwo' }]; app = await h.startApp(world); admin = await app.login('admin'); });
after(() => app.close());
const A = { get token() { return admin; } };
test('staff find a person by name, Zwift ID, user name, email or Discord, and see everything on the card', async () => {
  assert.equal((await app.post('/api/comms/link', { zwid: '1002', discordId: '123456789012345678' }, A)).status, 200);
  for (const q of ['rider two', '1002', 'ridertwo', 'rider.two@example', '123456789012345678']) {
    const r = await app.get('/api/people/search?q=' + encodeURIComponent(q), A); assert.equal(r.status, 200, q);
    const p = r.body.people.find(x => x.zwid === '1002'); assert.ok(p, 'found by ' + q);
    assert.equal(p.email, 'rider.two@example.test'); assert.equal(p.username, 'ridertwo'); assert.equal(p.discordId, '123456789012345678'); assert.match(p.links.discord, /discord\.com\/users\/1234/); assert.match(p.links.wordpress, /user_id=77/);
  }
  assert.deepEqual((await app.get('/api/people/search?q=x', A)).body.people, []);
});
test('members see only a short public card, never email or Discord, and cannot search', async () => {
  const m = await app.memberSession('1000');
  assert.equal((await app.get('/api/people/search?q=rider', { token: m })).status, 401);
  const c = await app.get('/api/people/card?zwid=1002', { token: m }); assert.equal(c.status, 200);
  assert.equal(c.body.person.name, 'Rider Two'); assert.equal(c.body.person.email, undefined); assert.equal(c.body.person.discordId, undefined); assert.equal(c.body.staff, false);
  assert.equal((await app.get('/api/people/card?zwid=1002')).status, 401);
  assert.equal((await app.get('/api/people/card?zwid=999999', A)).status, 404);
});
test('staff keep a private note on a person; members never see it', async () => {
  assert.equal((await app.post('/api/people/note', { zwid: '1002', note: 'Prefers evening rides' }, A)).status, 200);
  await new Promise(r => setTimeout(r, 20));
  assert.equal((await app.get('/api/people/card?zwid=1002', A)).body.person.note, 'Prefers evening rides');
  assert.equal(JSON.stringify((await app.get('/api/people/card?zwid=1002', { token: await app.memberSession('1000') })).body).includes('evening'), false);
  assert.equal((await app.post('/api/people/note', { zwid: '1002', note: 'x' }, { token: await app.memberSession('1000') })).status, 401);
});
