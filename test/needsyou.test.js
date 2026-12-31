'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const createNeedsYou = require('../lib/needsyou');

function rig(sources, t0 = Date.parse('2026-12-31T08:00:00Z')) {
  const db = {}, hs = {}, sent = [], clock = { t: t0 };
  const redis = async cmds => cmds.map(([c, k, a, b]) => {
    if (c === 'GET') return db[k] === undefined ? null : db[k];
    if (c === 'SET') { db[k] = a; return 'OK'; }
    if (c === 'HGETALL') return Object.entries(hs[k] || {}).flat();
    if (c === 'HSET') { (hs[k] = hs[k] || {})[a] = b; return 1; }
    if (c === 'HDEL') { if (hs[k]) delete hs[k][a]; return 1; }
    return null;
  });
  const n = createNeedsYou({ redis, HttpError: Error, requireRole(req, r) { if (!r.includes(req.role)) throw new Error('no'); }, roleFromRequest: r => r.role, sources,
    discord: async (ch, m) => { sent.push(['discord', ch, m.content]); return true; }, pushStaff: async p => { sent.push(['push', p.title]); return 1; }, now: () => clock.t, timeoutMs: 200 });
  return { n, sent, clock, admin: { role: 'admin' }, mod: { role: 'mod' } };
}
const src = (id, items, extra = {}) => ({ id, label: id.toUpperCase(), tab: 'control', list: async () => items, ...extra });

test('the list groups items, survives a failing or slow source, and is staff only', async () => {
  const r = rig([src('a', [{ id: '1', text: 'one' }, { id: '2', text: 'two' }]), { id: 'b', label: 'B', list: async () => { throw new Error('boom'); } }, { id: 'c', label: 'C', list: () => new Promise(() => {}) }]);
  const d = await r.n['GET /api/needs-you'](r.mod);
  assert.equal(d.count, 2); assert.deepEqual(d.groups.map(g => [g.id, g.count, !!g.error]), [['a', 2, false], ['b', 0, true], ['c', 0, true]]);
  await assert.rejects(() => r.n['GET /api/needs-you']({ role: 'member' }));
});
test('snooze hides an item for a day; only listed sources can be snoozed', async () => {
  const r = rig([src('a', [{ id: '1', text: 'one' }, { id: '2', text: 'two' }])]);
  await r.n['POST /api/needs-you/snooze'](r.mod, { key: 'a:1', days: 1 });
  assert.equal((await r.n['GET /api/needs-you'](r.mod)).count, 1);
  r.clock.t += 25 * 3600000; assert.equal((await r.n['GET /api/needs-you'](r.mod)).count, 2, 'back after a day');
  await assert.rejects(() => r.n['POST /api/needs-you/snooze'](r.mod, { key: 'zzz:1' }));
});
test('urgent items alert once; the daily summary goes out once a day and only when something waits; both can be switched off', async () => {
  const r = rig([src('u', [{ id: 'x', text: 'sync failed' }], { urgent: true }), src('n', [{ id: 'y', text: 'a question' }])]);
  await r.n.runSchedule(); assert.equal(r.sent.length, 0, 'both are off until an admin switches them on');
  await r.n['POST /api/needs-you/settings'](r.admin, { daily: true, instant: true });
  await r.n.runSchedule();
  assert.equal(r.sent.filter(s => s[0] === 'discord').length, 2, 'one instant alert and one daily summary');
  assert.ok(r.sent.some(s => /sync failed/.test(s[2])) && r.sent.some(s => /Waiting on you today: 2/.test(s[2])));
  await r.n.runSchedule(); assert.equal(r.sent.filter(s => s[0] === 'discord').length, 2, 'no repeats the same day');
  r.clock.t += 24 * 3600000; await r.n.runSchedule();
  assert.equal(r.sent.filter(s => s[0] === 'discord').length, 3, 'next day: only the summary (the urgent item was already announced)');
  await r.n['POST /api/needs-you/settings'](r.admin, { daily: false, instant: false });
  r.clock.t += 24 * 3600000; await r.n.runSchedule(); assert.equal(r.sent.filter(s => s[0] === 'discord').length, 3);
  await assert.rejects(() => r.n['POST /api/needs-you/settings'](r.mod, { daily: true }));
});
test('a quiet day sends nothing', async () => {
  const r = rig([src('a', [])]); await r.n.runSchedule(); assert.equal(r.sent.length, 0);
});
