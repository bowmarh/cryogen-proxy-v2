'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv();
let app, admin;
before(async () => { app = await h.startApp(h.createWorld()); admin = await app.login('admin'); });
after(() => app.close());
const A = { get token() { return admin; } };

test('staff ask a question, members vote once and can change or withdraw, and the totals add up', async () => {
  assert.equal((await app.post('/api/polls', { question: 'Which evening?', options: ['Tuesday'] }, A)).status, 400);
  const made = await app.post('/api/polls', { question: 'Which evening?', options: ['Tuesday', 'Thursday', 'Tuesday'] , closes: h.ymd(5) }, A);
  assert.equal(made.status, 200); const id = made.body.id;
  const [a, b] = [await app.memberSession('2001'), await app.memberSession('2002')];
  assert.equal((await app.post('/api/polls/vote', { id, choices: [0] }, { token: a })).status, 200);
  assert.equal((await app.post('/api/polls/vote', { id, choices: [1] }, { token: b })).status, 200);
  assert.equal((await app.post('/api/polls/vote', { id, choices: [0, 1] }, { token: b })).status, 400);   // one answer only
  assert.equal((await app.post('/api/polls/vote', { id, choices: [0] }, { token: b })).status, 200);       // changed their mind
  let p = (await app.get('/api/polls', { token: a })).body.polls[0];
  assert.deepEqual(p.options.map(o => o.votes), [2, 0]); assert.equal(p.voters, 2); assert.deepEqual(p.you, [0]);
  await app.post('/api/polls/vote', { id, choices: [] }, { token: a });                                    // took the vote back
  p = (await app.get('/api/polls', { token: a })).body.polls[0]; assert.deepEqual(p.options.map(o => o.votes), [1, 0]); assert.equal(p.you, null);
  assert.equal((await app.post('/api/polls', { question: 'x?x', options: ['a', 'b'] }, { token: a })).status, 401);   // members cannot ask
  assert.equal((await app.post('/api/polls/close', { id }, A)).status, 200);
  assert.equal((await app.post('/api/polls/vote', { id, choices: [1] }, { token: a })).status, 409);
  assert.equal((await app.get('/api/polls', { token: a })).body.polls[0].open, false);
  assert.equal((await app.post('/api/polls/remove', { id }, A)).status, 200);
  assert.equal((await app.get('/api/polls', { token: a })).body.polls.length, 0);
});

test('only signed-in members can see or vote in polls', async () => {
  assert.equal((await app.get('/api/polls')).status, 401);
  assert.equal((await app.post('/api/polls/vote', { id: 'x', choices: [0] })).status, 401);
});
