'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const create = require('../lib/racepath');
function rig(o = {}) {
  const hs = {}, facts = { raced: false, onTeam: false, cat: true, ...o.facts }, st = { rides: o.rides || 0, practice: o.practice || 0 };
  const redis = async cmds => cmds.map(([c, k, a, b]) => { const h = hs[k] = hs[k] || {}; if (c === 'HGET') return h[a] || null; if (c === 'HGETALL') return Object.entries(h).flat(); if (c === 'HSET') { h[a] = b; return 1; } return null; });
  const sent = [], posts = [], roster = o.roster || [{ zwid: '5', name: 'Pat Rider' }];
  const p = create({ redis, HttpError: class extends Error { constructor(s, m) { super(m); this.status = s; } }, requireRole: (r, ok) => { if (!ok.includes(r.role)) throw new Error('no'); }, memberFromRequest: r => r.member || null,
    rideCount: async () => st.rides, raceFacts: async () => facts, practiceDone: async () => st.practice,
    snapshot: async () => ({ rideCount: () => st.rides, raceFacts: () => facts, practiceDone: () => st.practice }), members: async () => roster,
    mentorFor: async () => o.mentor || null, notify: async (z, t) => { sent.push([z, t]); return true; }, discord: async (c, m) => { posts.push([c, m.content]); return true; }, discordEscape: x => x, now: () => Date.parse('2027-01-10T10:00:00Z') });
  return { p, st, facts, sent, posts, req: { member: { zwid: '5', name: 'Pat Rider' } } };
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

test('a Training rider is offered a mentor to ask; an Associate or a rider at another stage is not', async () => {
  const mentor = { zwid: '9', name: 'Mo Mentor', about: 'Happy to help', topics: ['Getting started'] };
  const r = rig({ rides: 1, mentor }); assert.equal((await get(r)).mentor.name, 'Mo Mentor');
  assert.equal((await r.p.routes['GET /api/racepath']({ member: { zwid: '5', name: 'Pat Rider', assoc: true } })).mentor, undefined);
  assert.equal((await get(rig({ mentor }))).mentor, undefined, 'a Social rider has not started yet');
});
test('staff counts: riders per stage, who is ready for a practice race, and only staff may look', async () => {
  const r = rig({ rides: 5, roster: [{ zwid: '5', name: 'Pat Rider' }, { zwid: '6', name: 'Quinn Quiet' }] }); await tick(r, 'kit', true);
  const v = await r.p.routes['GET /api/racepath/staff']({ role: 'mod' });
  assert.deepEqual(v.counts.map(c => c.count), [0, 2, 0, 0]); assert.equal(v.total, 2); assert.deepEqual(v.training, ['Pat Rider', 'Quinn Quiet']);
  await assert.rejects(() => r.p.routes['GET /api/racepath/staff'](r.req));
});
test('becoming a Racer: first look is a starting point, the rise is announced once, the rider thanked, staff told, and the Studio can see it', async () => {
  const r = rig({ rides: 2 }); await r.p.runSchedule();
  assert.equal(r.sent.length, 0, 'nobody is announced for where they already were');
  r.facts.onTeam = true; const ran = await r.p.runSchedule();
  assert.deepEqual(ran, ['race-path: 1 new racer']); assert.equal(r.sent.length, 1); assert.match(r.sent[0][1], /now a CRYO-GEN Racer/);
  assert.equal(r.posts.length, 1); assert.equal(r.posts[0][0], 'admin'); assert.match(r.posts[0][1], /Pat Rider \(went straight to racing\)/);
  assert.ok((await r.p.promoted()).has('5'));
  assert.deepEqual(await r.p.runSchedule(), [], 'only once'); assert.equal(r.sent.length, 1);
  const seed = rig({ facts: { raced: true } }); await seed.p.runSchedule(); assert.equal(seed.sent.length, 0, 'an existing racer is never announced');
});
