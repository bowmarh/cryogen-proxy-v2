'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const create = require('../lib/spotlight');
function rig(t0 = Date.parse('2026-12-05T10:00:00Z')) {
  const hs = {}, posts = [], clock = { t: t0 };
  const redis = async cmds => cmds.map(([c, k, a, b]) => { const h = hs[k] = hs[k] || {}; if (c === 'HGETALL') return Object.entries(h).flat(); if (c === 'HSET') { h[a] = b; return 1; } if (c === 'HDEL') { delete h[a]; return 1; } return null; });
  const facts = ym => new Map(ym === '2026-11' ? [['ann able', { name: 'Ann Able', rides: 6, kudos: 4, streak: 6 }], ['bob baker', { name: 'Bob Baker', rides: 9, kudos: 1, streak: 1 }]] : []);
  const duty = ym => new Map(ym === '2026-11' ? [['cy clark', { name: 'Cy Clark', led: 3, swept: 2 }], ['ann able', { name: 'Ann Able', led: 1, swept: 0 }]] : []);
  const s = create({ redis, HttpError: class extends Error { constructor(st, m) { super(m); this.status = st; } }, requireRole: (r, ok) => { if (!ok.includes(r.role)) throw new Error('no'); }, memberFromRequest: r => r.member || null, monthFacts: async ym => facts(ym), dutiesIn: async ym => duty(ym),
    discord: async (ch, m) => { posts.push([ch, m.content]); return true; }, discordEscape: x => x, siteUrl: 'https://x', now: () => clock.t });
  return { s, posts, clock, staff: { role: 'mod' }, rider: { role: 'member', member: { zwid: '1' } } };
}
test('suggestions mix rides, Ride Ons, streak and volunteering; riders see only the pick, staff see the list', async () => {
  const r = rig(), v = await r.s.routes['GET /api/spotlight'](r.staff);
  const names = v.staff.suggestions['2026-11'].map(c => c.name); assert.deepEqual(names, ['Ann Able', 'Cy Clark', 'Bob Baker']);
  assert.match(v.staff.suggestions['2026-11'][0].why, /6 social rides.*led 1.*4 Ride Ons.*6-week streak/);
  const rv = await r.s.routes['GET /api/spotlight'](r.rider); assert.equal(rv.pick, null); assert.equal(rv.staff, undefined);
  await assert.rejects(() => r.s.routes['GET /api/spotlight']({ role: 'member' }), /Sign in/);
});
test('picking posts once to Discord, shows on Home from the 1st, can be changed and cleared; riders cannot pick', async () => {
  const r = rig();
  await assert.rejects(() => r.s.routes['POST /api/spotlight/pick'](r.rider, { month: '2026-11', name: 'Ann Able' }));
  await assert.rejects(() => r.s.routes['POST /api/spotlight/pick'](r.staff, { month: '2026-09', name: 'Ann Able' }), /this month or last/);
  await assert.rejects(() => r.s.routes['POST /api/spotlight/pick'](r.staff, { month: '2026-11', name: '' }), /Choose a rider/);
  let o = await r.s.routes['POST /api/spotlight/pick'](r.staff, { month: '2026-11', name: 'Ann Able', why: '6 social rides' });
  assert.equal(o.pick.name, 'Ann Able'); assert.equal(o.pick.title, 'November 2026'); assert.equal(r.posts.length, 1); assert.match(r.posts[0][1], /Rider of the month, November 2026: Ann Able/);
  await r.s.routes['POST /api/spotlight/pick'](r.staff, { month: '2026-11', name: 'Ann Able', why: 'again' }); assert.equal(r.posts.length, 1, 'same rider is not announced twice');
  await r.s.routes['POST /api/spotlight/pick'](r.staff, { month: '2026-11', name: 'Cy Clark' }); assert.equal(r.posts.length, 2, 'a different rider is');
  assert.equal((await r.s.routes['GET /api/spotlight'](r.rider)).pick.name, 'Cy Clark');
  r.clock.t = Date.parse('2027-01-20T10:00:00Z'); assert.equal((await r.s.routes['GET /api/spotlight'](r.rider)).pick, null, 'a stale pick goes away by itself');
  r.clock.t = Date.parse('2026-12-20T10:00:00Z'); o = await r.s.routes['POST /api/spotlight/clear'](r.staff, { month: '2026-11' }); assert.equal(o.pick, null);
});
