'use strict';
// Regression test for the midnight boundary: at 23:50 a ride starting at 00:00
// the next day is already open for member check-in, so staff must see it too.
// The clock is pinned here (each test file runs in its own process), so this
// reproduces the Clock matrix failure (2026-11-06T23:50:00Z) at any time of day.
process.env.TEST_CLOCK = '2026-11-06T23:50:00Z';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
h.setEnv();
let app, admin;
before(async () => { app = await h.startApp(h.createWorld()); admin = await app.login('admin'); });
after(() => app.close());
const A = { get token() { return admin; } };

test('staff see a ride starting just after midnight that members can already check in to', async () => {
  const a = await app.memberSession('6102', { name: 'Bo Away' });
  const b = await app.memberSession('6101', { name: 'Ann Here' });
  const t = new Date(Date.now() + 10 * 60000), hhmm = t.toISOString().slice(11, 16), date = t.toISOString().slice(0, 10);
  assert.equal(date, '2026-11-07', 'the ride starting 10 minutes from 23:50 is dated the next day');
  const mk = async (title, d, tm) => { await app.post('/api/rides', { title, date: d, time: tm, max: 20 }, A); return (await app.get('/api/state')).body.rides.find(r => r.title === title); };
  const now = await mk('Starting just after midnight', date, hhmm);
  await app.post('/api/rsvps', { rideId: now.id, name: 'Ann Here' }, { token: a });
  await app.post('/api/rsvps', { rideId: now.id, name: 'Bo Away' }, { token: b });
  const list = (await app.get('/api/me/checkin', { token: a })).body.rides; assert.equal(list.length, 1); assert.equal(list[0].id, now.id);
  assert.equal((await app.post('/api/me/checkin', { rideId: now.id }, { token: a })).status, 200);
  const row = (await app.get('/api/rides/checkins', A)).body.rides.find(r => r.id === now.id); assert.equal(row.signed, 2); assert.deepEqual(row.here, ['Ann Here']);
});
