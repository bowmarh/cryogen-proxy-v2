'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const create = require('../lib/customevents');
function fake() { const h = {}; return async cmds => cmds.map(([c, k, f, v]) => { h[k] = h[k] || {}; if (c === 'HSET') { h[k][f] = v; return 1; } if (c === 'HGET') return h[k][f] || null; if (c === 'HGETALL') return Object.entries(h[k]).flat(); if (c === 'DEL') { delete h[k]; return 1; } return null; }); }
class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
const mk = ai => create({ redis: fake(), HttpError, requireRole: () => {}, memberFromRequest: () => null, roleFromRequest: () => 'admin', ai, now: () => Date.parse('2026-12-01T10:00:00Z') });
async function seed(api) { return (await api.routes['POST /api/cevents/save']({}, { title: 'Winter Cup', summary: 'Race one', details: 'Be on time', start: '2027-01-10', end: '2027-01-11', deadline: '2027-01-05', status: 'open', capacity: 20 })).event; }
test('duplicate makes dated DRAFT copies a week apart with the same shape', async () => {
  const api = mk(null), src = await seed(api);
  const r = await api.routes['POST /api/cevents/duplicate']({}, { id: src.id, copies: 3 });
  assert.equal(r.events.length, 3);
  assert.deepEqual(r.events.map(e => e.start), ['2027-01-17', '2027-01-24', '2027-01-31']);
  assert.deepEqual(r.events.map(e => e.end), ['2027-01-18', '2027-01-25', '2027-02-01']);
  assert.deepEqual(r.events.map(e => e.deadline), ['2027-01-12', '2027-01-19', '2027-01-26']);
  assert.ok(r.events.every(e => e.status === 'draft' && e.capacity === 20 && e.copyOf === src.id));
  assert.deepEqual(r.events.map(e => e.title), ['Winter Cup 2', 'Winter Cup 3', 'Winter Cup 4']);
  assert.equal(new Set(r.events.map(e => e.id)).size, 3);
});
test('first date and gap can be chosen; copies are capped at 12', async () => {
  const api = mk(null), src = await seed(api);
  const r = await api.routes['POST /api/cevents/duplicate']({}, { id: src.id, copies: 50, firstStart: '2027-03-01', everyDays: 14 });
  assert.equal(r.events.length, 12); assert.equal(r.events[0].start, '2027-03-01'); assert.equal(r.events[1].start, '2027-03-15');
});
test('AI customises titles and text per copy but never the dates; AI off is said plainly', async () => {
  const ai = { enabled: () => true, complete: async () => 'x', json: () => ({ copies: [{ title: 'Winter Cup: Hills', summary: 'Climbs', details: 'Bring light gears' }, { title: 'Winter Cup: Flats', summary: 'Pan flat', details: 'Draft well' }] }) };
  const api = mk(ai), src = await seed(api);
  const r = await api.routes['POST /api/cevents/duplicate']({}, { id: src.id, copies: 2, instruction: 'Make round 1 hilly and round 2 flat' });
  assert.equal(r.ai, true); assert.deepEqual(r.events.map(e => e.title), ['Winter Cup: Hills', 'Winter Cup: Flats']); assert.equal(r.events[0].start, '2027-01-17');
  const off = await mk(null).routes['POST /api/cevents/duplicate'].call(null, {}, { id: 'nope', copies: 1 }).catch(e => e);
  assert.equal(off.status, 404);
  const api2 = mk({ enabled: () => false }), s2 = await seed(api2), r2 = await api2.routes['POST /api/cevents/duplicate']({}, { id: s2.id, copies: 1, instruction: 'Make it hilly' });
  assert.match(r2.note, /AI is off/); assert.equal(r2.events[0].title, 'Winter Cup 2');
});
