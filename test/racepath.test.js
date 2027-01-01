'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const create = require('../lib/racepath');
function rig(o = {}) {
  const hs = {}, facts = { raced: false, onTeam: false, cat: true, ...o.facts }, st = { rides: o.rides || 0, practice: o.practice || 0 };
  const redis = async cmds => cmds.map(([c, k, a, b]) => { const h = hs[k] = hs[k] || {}; if (c === 'HGET') return h[a] || null; if (c === 'HSET') { h[a] = b; return 1; } return null; });
  const p = create({ redis, HttpError: class extends Error { constructor(s, m) { super(m); this.status = s; } }, memberFromRequest: r => r.member || null,
    rideCount: async () => st.rides, raceFacts: async () => facts, practiceDone: async () => st.practice });
  return { p, st, facts, req: { member: { zwid: '5', name: 'Pat Rider' } } };
}
const get = r => r.p.routes['GET /api/racepath'](r.req), tick = (r, id, done) => r.p.routes['POST /api/racepath/tick'](r.req, { id, done });
test('a brand-new rider is a Social rider; a first ride or a tick makes them a Training rider', async () => {
  const r = rig(); assert.equal((await get(r)).stage, 1);
  r.st.rides = 1; assert.equal((await get(r)).stage, 2);
  const r2 = rig(); assert.equal((await tick(r2, 'kit', true)).stage, 2);
});
test('5 rides, a category and the four ticks make a Practice racer; a practice race is counted', async () => {
  const r = rig({ rides: 5 }); for (const id of ['kit', 'weight', 'zp']) await tick(r, id, true);
  assert.equal((await get(r)).stage, 2); const v = await tick(r, 'rules', true);
  assert.deepEqual([v.stage, v.ready, v.practice.done, v.skipped], [3, true, 0, false]); assert.match(v.next, /Practice race/);
  r.st.practice = 1; assert.match((await get(r)).next, /ready/i);
  assert.equal((await tick(r, 'rules', false)).stage, 2, 'unticking moves back');
});
test('no category keeps a rider at Training even with everything else done', async () => {
  const r = rig({ rides: 9, facts: { cat: false } }); for (const id of ['kit', 'weight', 'zp', 'rules']) await tick(r, id, true);
  const v = await get(r); assert.equal(v.stage, 2); assert.equal(v.items.find(i => i.id === 'category').done, false);
});
test('skipping straight to racing: signed up or raced makes a Racer, flagged as skipped, path never blocks', async () => {
  const a = rig({ facts: { onTeam: true } }), v = await get(a); assert.deepEqual([v.stage, v.skipped], [4, true]);
  const b = rig({ facts: { raced: true }, rides: 5, practice: 1 }); for (const id of ['kit', 'weight', 'zp', 'rules']) await tick(b, id, true);
  assert.deepEqual([(await get(b)).stage, (await get(b)).skipped], [4, false]);
});
test('only real tick items can be ticked, and only when signed in', async () => {
  const r = rig(); await assert.rejects(() => tick(r, 'rides', true), /cannot be ticked/);
  await assert.rejects(() => r.p.routes['GET /api/racepath']({}), /Sign in/);
});
