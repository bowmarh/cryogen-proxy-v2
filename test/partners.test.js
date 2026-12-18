'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { pickPartner, nudgesFor } = require('../lib/partners');
h.setEnv();
let app;
before(async () => { app = await h.startApp(h.createWorld()); });
after(() => app.close());

test('pickPartner takes the longest-waiting unpaired member, never me or someone already paired', () => {
  const l = [{ zwid: '1', at: '2026-01-02', with: '' }, { zwid: '2', at: '2026-01-01', with: '9' }, { zwid: '3', at: '2026-01-03', with: '' }];
  assert.equal(pickPartner(l, '5').zwid, '1');
  assert.equal(pickPartner(l, '1').zwid, '3');
  assert.equal(pickPartner([{ zwid: '1', at: 'x', with: '' }], '1'), null);
});

test('nudgesFor: only Fri to Sun, only when exactly one of a mutual pair has ridden this week', () => {
  const pair = [{ zwid: '1', name: 'Ann Lee', with: '2' }, { zwid: '2', name: 'Bo Ray', with: '1' }];
  const fri = Date.parse('2026-12-18T10:00:00Z'), wed = Date.parse('2026-12-16T10:00:00Z');
  assert.deepEqual(nudgesFor(pair, new Set(['bo ray']), fri), [{ to: '1', name: 'Ann Lee', partner: 'Bo' }]);
  assert.deepEqual(nudgesFor(pair, new Set(['bo ray']), wed), []);
  assert.deepEqual(nudgesFor(pair, new Set(['bo ray', 'ann lee']), fri), []);
  assert.deepEqual(nudgesFor(pair, new Set(), fri), []);
  assert.deepEqual(nudgesFor([{ zwid: '1', name: 'Ann', with: '2' }, { zwid: '2', name: 'Bo', with: '' }], new Set(['bo']), fri), [], 'a one-sided link is ignored');
});

test('join pairs two members, a third waits, leaving frees the partner, and sign-in is required', async () => {
  assert.equal((await app.get('/api/partners', {})).status, 401);
  const a = await app.memberSession('5101', { name: 'Ann Lee' }), b = await app.memberSession('5102', { name: 'Bo Ray' }), c = await app.memberSession('5103', { name: 'Cy Day' });
  assert.equal((await app.post('/api/partners/join', {}, { token: a })).body.partner, null);
  assert.equal((await app.post('/api/partners/join', {}, { token: b })).body.partner, 'Ann');
  assert.equal((await app.get('/api/partners', { token: a })).body.partner.name, 'Bo');
  await app.post('/api/partners/join', {}, { token: c });
  assert.equal((await app.get('/api/partners', { token: c })).body.partner, null);
  await app.post('/api/partners/leave', {}, { token: a });
  assert.equal((await app.get('/api/partners', { token: b })).body.partner, null);
  assert.equal((await app.get('/api/partners', { token: a })).body.joined, false);
});
