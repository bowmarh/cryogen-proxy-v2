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

test('phone-notification buttons: the reply route accepts only a valid push-reply token and a yes/no', async () => {
  const crypto = require('crypto');
  const secret = process.env.SESSION_SECRET || crypto.createHash('sha256').update(`cg-session|${process.env.ADMIN_PASSWORD || ''}|${process.env.MOD_PASSWORD || ''}`).digest('hex');
  const tok = (role, extra = {}, exp = Date.now() + 3600000) => { const p = Buffer.from(JSON.stringify({ ...extra, role, iat: Date.now(), exp })).toString('base64url'); return `${p}.${crypto.createHmac('sha256', secret).update(p).digest('base64url')}`; };
  const good = tok('push-reply', { zwid: '3050', series: 'zrl', id: '1:nope' });
  assert.equal((await app.post('/api/push/reply', { t: 'garbage', status: 'yes' }, { token: null })).status, 401);
  assert.equal((await app.post('/api/push/reply', { t: tok('push-reply', { zwid: '3050', series: 'zrl', id: 'x' }, Date.now() - 1000), status: 'yes' }, { token: null })).status, 401, 'expired');
  assert.equal((await app.post('/api/push/reply', { t: await app.memberSession('3050', { name: 'A Rider' }), status: 'yes' }, { token: null })).status, 401, 'a normal sign-in token is not a reply token');
  assert.equal((await app.post('/api/push/reply', { t: good, status: 'maybe' }, { token: null })).status, 400);
  const r = await app.post('/api/push/reply', { t: good, status: 'no' }, { token: null });
  assert.notEqual(r.status, 401, 'a valid token gets as far as saving (there is no round in this test world, so the save itself is refused)'); assert.notEqual(r.status, 200);
});

test('the real app: rider of the month is visible to riders and Associates, suggestions and picking are staff only', async () => {
  const assoc = await app.memberSession('3071', { name: 'New Nia', associate: true }), rider = await app.memberSession('3072', { name: 'A Rider' });
  for (const t of [assoc, rider]) { const r = await app.get('/api/spotlight', { token: t }); assert.equal(r.status, 200); assert.equal(r.body.staff, undefined); }
  assert.equal((await app.get('/api/spotlight', { token: null })).status, 401);
  const s = await app.get('/api/spotlight', { token: admin }); assert.equal(s.status, 200); assert.equal(s.body.staff.months.length, 2);
  assert.ok([401, 403].includes((await app.post('/api/spotlight/pick', { month: '2026-01', name: 'X Y' }, { token: rider })).status));
  const month = s.body.staff.months[1].month;
  const p = await app.post('/api/spotlight/pick', { month, name: 'Test Rider' }, { token: admin }); assert.equal(p.status, 200); assert.equal(p.body.pick.name, 'Test Rider');
  assert.equal((await app.get('/api/spotlight', { token: rider })).body.pick.name, 'Test Rider');
  await app.post('/api/spotlight/clear', { month }, { token: admin });
});

test('the real app: Race Ready path is for signed-in riders and Associates, ticks stick, practice races are flagged by staff', async () => {
  const assoc = await app.memberSession('3081', { name: 'Path Pat', associate: true });
  assert.equal((await app.get('/api/racepath', { token: null })).status, 401);
  let v = await app.get('/api/racepath', { token: assoc }); assert.equal(v.status, 200); assert.ok(v.body.stage >= 1 && v.body.items.length === 6);
  v = await app.post('/api/racepath/tick', { id: 'kit', done: true }, { token: assoc }); assert.equal(v.body.items.find(i => i.id === 'kit').done, true);
  const e = await app.post('/api/cevents/save', { title: 'Practice crit', start: '2020-01-01', status: 'open', practice: true }, { token: admin });
  assert.equal(e.status, 200); assert.equal(e.body.event.practice, true);
  const future = await app.post('/api/cevents/save', { title: 'Practice later', start: '2099-01-01', status: 'open', practice: true }, { token: admin });
  const sign = (id, status) => { app.world.db[`cg:cev:in:${id}`] = { '3081': JSON.stringify({ key: '3081', zwid: '3081', name: 'Path Pat', status, at: '2019-12-01T00:00:00Z' }) }; };   // answers given before it closed
  sign(e.body.event.id, 'in'); sign(future.body.event.id, 'in');
  v = await app.get('/api/racepath', { token: assoc }); assert.equal(v.body.practice.done, 1, 'only the practice race that has happened counts');
});

test('the real app: staff see the Race Ready counts, riders do not, and the hourly job runs', async () => {
  const rider = await app.memberSession('3091', { name: 'Just A Rider' });
  const s = await app.get('/api/racepath/staff', { token: admin }); assert.equal(s.status, 200); assert.equal(s.body.counts.length, 4);
  assert.ok([401, 403].includes((await app.get('/api/racepath/staff', { token: rider })).status));
  const t = await app.call('GET', '/api/cron/tick', { headers: { Authorization: 'Bearer cron-secret' } }); assert.equal(t.status, 200);
});
