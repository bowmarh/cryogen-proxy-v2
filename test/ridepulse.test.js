'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const create = require('../lib/ridecheckin');
function fake() { const h = {}; return async cmds => cmds.map(([c, k, f, v]) => { h[k] = h[k] || {}; if (c === 'HSET') { h[k][f] = v; return 1; } if (c === 'HSETNX') { if (f in h[k]) return 0; h[k][f] = v; return 1; } if (c === 'HGETALL') return Object.entries(h[k]).flat(); return null; }); }
class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
test('"How was it?": only checked-in riders, only after the ride, once each; staff see the average', async () => {
  const clock = { t: Date.parse('2026-12-01T12:10:00Z') }, redis = fake(), req = z => ({ m: { zwid: z, name: 'R' + z } });
  await redis([['HSET', 'cg:rides', 'r1', JSON.stringify({ id: 'r1', title: 'Sunday spin', date: '2026-12-01', time: '12:00' })], ['HSET', 'cg:rsvp:zwid', 'r1|a', '1'], ['HSET', 'cg:rsvps', 'r1|a', JSON.stringify({ name: 'R1' })], ['HSET', 'cg:rsvps', 'r1|b', JSON.stringify({ name: 'R2' })], ['HSET', 'cg:rsvp:zwid', 'r1|b', '2']]);
  const api = create({ redis, HttpError, requireRole: () => {}, memberFromRequest: r => r.m, now: () => clock.t });
  await api['POST /api/me/checkin'](req('1'), { rideId: 'r1' });
  assert.deepEqual((await api['GET /api/me/checkin'](req('1'))).rate, [], 'ride still on');
  clock.t = Date.parse('2026-12-01T16:00:00Z');
  assert.equal((await api['GET /api/me/checkin'](req('1'))).rate.length, 1);
  assert.equal((await api['GET /api/me/checkin'](req('2'))).rate.length, 0, 'did not check in');
  await assert.rejects(api['POST /api/me/ridepulse'](req('2'), { rideId: 'r1', score: 3 }), e => e.status === 403);
  await assert.rejects(api['POST /api/me/ridepulse'](req('1'), { rideId: 'r1', score: 9 }), e => e.status === 400);
  await api['POST /api/me/ridepulse'](req('1'), { rideId: 'r1', score: 1, note: 'Too fast for me' });
  assert.equal((await api['GET /api/me/checkin'](req('1'))).rate.length, 0, 'asked once');
  const row = (await api['GET /api/rides/checkins']({})).rides.find(r => r.id === 'r1');
  assert.equal(row.pulse.n, 1); assert.equal(row.pulse.avg, 1); assert.deepEqual(row.pulse.notes, ['Too fast for me']);
});
