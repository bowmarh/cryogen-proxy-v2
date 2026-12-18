'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
h.setEnv();
let app, admin;
before(async () => { app = await h.startApp(h.createWorld()); admin = await app.login('admin'); });
after(() => app.close());
const A = { get token() { return admin; } };
const T = ['Getting started', 'Group rides'];
test('volunteer, ask, accept: the match becomes a buddy pair; limits, passing and staff matching work', async () => {
  const mo = await app.memberSession('4301', { name: 'Mo Mentor' }), ne = await app.memberSession('4302', { name: 'Nia New' }), n2 = await app.memberSession('4303', { name: 'Ned New' }), n3 = await app.memberSession('4304', { name: 'Nell New' });
  assert.equal((await app.get('/api/mentoring', {})).status, 401);
  assert.equal((await app.post('/api/mentoring/volunteer', { about: 'short', topics: T }, { token: mo })).status, 400);
  assert.equal((await app.post('/api/mentoring/volunteer', { about: 'Three years of racing, happy to help.', topics: ['nope'] }, { token: mo })).status, 400);
  assert.equal((await app.post('/api/mentoring/volunteer', { about: 'Three years of racing, happy to help.', topics: T, max: 1 }, { token: mo })).status, 200);
  assert.equal((await app.get('/api/mentoring', { token: ne })).body.mentors[0].name, 'Mo Mentor');
  assert.equal((await app.post('/api/mentoring/request', { wants: 'Help with my first race', to: '9999' }, { token: ne })).status, 409);
  assert.equal((await app.post('/api/mentoring/request', { wants: 'Help with my first race', topics: T, to: '4301' }, { token: ne })).status, 200);
  assert.equal((await app.get('/api/mentoring', { token: mo })).body.me.incoming.length, 1);
  assert.equal((await app.post('/api/mentoring/accept', { mentee: '4302' }, { token: n2 })).status, 403);   // not a mentor
  assert.equal((await app.post('/api/mentoring/accept', { mentee: '4302' }, { token: mo })).status, 200);
  const me = (await app.get('/api/mentoring', { token: ne })).body.me; assert.equal(me.buddy.name, 'Mo Mentor'); assert.equal(me.request, null);
  assert.equal((await app.get('/api/mentoring', { token: mo })).body.me.mentees[0].name, 'Nia New');
  assert.equal((await app.post('/api/mentoring/request', { wants: 'More help please' }, { token: ne })).status, 409);   // already has a buddy
  assert.equal((await app.get('/api/mentoring', { token: n2 })).body.mentors.length, 0);   // Mo is full
  await app.post('/api/mentoring/request', { wants: 'Looking for a mentor', topics: T }, { token: n2 });
  assert.equal((await app.post('/api/mentoring/accept', { mentee: '4303' }, { token: mo })).status, 409);   // full
  const staff = (await app.get('/api/mentoring', A)).body.staff; assert.equal(staff.open.length, 1); assert.equal(staff.mentors[0].load, 1);
  assert.equal((await app.post('/api/mentoring/volunteer', { about: 'Happy to take two riders on.', topics: T, max: 2 }, { token: mo })).status, 200);
  assert.equal((await app.post('/api/mentoring/accept', { mentee: '4303', mentor: '4301' }, A)).status, 200);   // staff match
  await app.post('/api/mentoring/volunteer', { about: 'Happy to take three riders on.', topics: T, max: 3 }, { token: mo });
  await app.post('/api/mentoring/request', { wants: 'Pick me a mentor', to: '4301' }, { token: n3 });
  assert.equal((await app.post('/api/mentoring/decline', { mentee: '4304' }, { token: ne })).status, 404);
  assert.equal((await app.post('/api/mentoring/decline', { mentee: '4304' }, { token: mo })).status, 200);
  assert.equal((await app.get('/api/mentoring', { token: n3 })).body.me.request.to, '');
  const pairId = Object.values(app.world.db['cg:community:buddies']).map(v => JSON.parse(v)).find(p => p.newcomer.zwid === '4302').id;
  assert.equal((await app.get('/api/mentoring', { token: mo })).body.me.helped, 0);
  for (const step of ['hello', 'ride1', 'ride2', 'ride3']) assert.equal((await app.post('/api/community/buddy/step', { id: pairId, step }, A)).status, 200);
  assert.equal((await app.get('/api/mentoring', { token: mo })).body.me.helped, 1, 'a finished pair counts as helped and frees the mentor');
  assert.equal((await app.post('/api/mentoring/request/cancel', {}, { token: n3 })).status, 200);
  assert.equal((await app.post('/api/mentoring/withdraw', {}, { token: mo })).status, 200);
});
