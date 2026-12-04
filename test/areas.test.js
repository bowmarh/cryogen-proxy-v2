'use strict';
// Volunteer areas: a moderator limited to some areas can act only there; areas stack; admins and unlimited moderators are unaffected.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv();
let app, owner, mod;
// New accounts must choose their own password first; this signs in, does that, and returns the working token.
const tokens = {};
const login = async (username, password) => { if (tokens[username]) return tokens[username]; const first = (await app.post('/api/login', { username, password })).body.token; return (tokens[username] = (await app.post('/api/auth/password', { current: password, next: 'chosen-password-22' }, { token: first })).body.token); };
before(async () => {
  app = await h.startApp(h.createWorld()); owner = await app.login('owner'); mod = await app.login('mod');
  const mk = (username, areas, role = 'mod') => app.post('/api/staff', { username, name: username, role, password: 'a-long-password-1', areas }, { token: owner });
  await mk('fiona', ['fairplay']); await mk('sam', ['ttt', 'social']); await mk('pat', []); await mk('adam', ['zrl'], 'admin');
});
after(() => app.close());
const status = async (tok, method, path, body) => (method === 'GET' ? await app.get(path, { token: tok }) : await app.post(path, body || {}, { token: tok })).status;

test('areas are saved on a moderator, ignored for an administrator, and bad ones are dropped', async () => {
  const list = (await app.get('/api/staff', { token: owner })).body.users, by = u => list.find(x => x.username === u);
  assert.deepEqual(by('fiona').areas, ['fairplay']); assert.deepEqual(by('sam').areas, ['ttt', 'social']); assert.deepEqual(by('pat').areas, []); assert.deepEqual(by('adam').areas, []);
  const r = await app.post('/api/staff', { username: 'fiona', name: 'fiona', role: 'mod', areas: ['fairplay', 'nonsense', 'fairplay'] }, { token: owner });
  assert.deepEqual(r.body.areas, ['fairplay']);
});

test('a limited moderator can act in their area and is refused elsewhere; areas stack', async () => {
  const fiona = await login('fiona', 'a-long-password-1'), sam = await login('sam', 'a-long-password-1');
  assert.equal(await status(fiona, 'GET', '/api/fairplay'), 200, 'fair play is hers');
  assert.equal(await status(fiona, 'GET', '/api/ttt/export'), 403);
  assert.equal(await status(fiona, 'GET', '/api/control'), 200, 'the Control room overview is open to every volunteer');
  assert.equal(await status(fiona, 'GET', '/api/usage/nav'), 403, 'but usage and other general tools are not');
  assert.equal(await status(sam, 'GET', '/api/community/checklist'), 200, 'social: the ride checklist');
  assert.equal(await status(sam, 'GET', '/api/community/staff'), 403, 'onboarding is not one of his');
  assert.equal(await status(sam, 'GET', '/api/ladder/planner'), 403);
  const mine = (await app.get('/api/staff/my-areas', { token: sam })).body;
  assert.deepEqual(mine.areas, ['ttt', 'social']); assert.equal(mine.all.length, 8);
});

test('an unlimited moderator, a moderator on the shared password and an administrator keep full access', async () => {
  const pat = await login('pat', 'a-long-password-1'), adam = await login('adam', 'a-long-password-1');
  for (const t of [pat, adam, mod]) { assert.equal(await status(t, 'GET', '/api/community/staff'), 200); assert.equal(await status(t, 'GET', '/api/community/checklist'), 200); }
  assert.equal((await app.get('/api/staff/my-areas', { token: pat })).body.areas, null);
});

test('taking an area away works at once, without signing in again', async () => {
  const sam = await login('sam', 'a-long-password-1');
  assert.equal(await status(sam, 'GET', '/api/community/checklist'), 200);
  await app.post('/api/staff', { username: 'sam', name: 'sam', role: 'mod', areas: ['ttt'] }, { token: owner });
  assert.equal(await status(sam, 'GET', '/api/community/checklist'), 403);
});

test('the overview shows who covers each area, and flags an area nobody covers', async () => {
  const cov = (await app.get('/api/staff/coverage', { token: owner })).body.areas, by = id => cov.find(a => a.id === id);
  assert.equal(cov.length, 8);
  assert.ok(by('fairplay').limited.includes('fiona')); assert.ok(by('fairplay').full.includes('pat') && by('fairplay').full.includes('adam'));
  assert.equal(by('fairplay').uncovered, false);
  assert.ok([401, 403].includes((await app.get('/api/staff/coverage', { token: await login('fiona', 'a-long-password-1') })).status));
  for (const u of ['pat', 'adam']) await app.post('/api/staff/remove', { username: u }, { token: owner });
  const after = (await app.get('/api/staff/coverage', { token: owner })).body.areas;
  assert.equal(after.find(a => a.id === 'zrl').uncovered, true); assert.equal(after.find(a => a.id === 'fairplay').uncovered, false);
});
