'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const create = require('../lib/mentoring');
// Tiny hash-only Redis so the factory can be driven directly.
function fake() { const h = {}; return async cmds => cmds.map(([c, k, f, v]) => { h[k] = h[k] || {}; if (c === 'HSET') { h[k][f] = v; return 1; } if (c === 'HGET') return h[k][f] || null; if (c === 'HDEL') { delete h[k][f]; return 1; } if (c === 'HGETALL') return Object.entries(h[k]).flat(); return null; }); }
class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
function setup(clock) {
  const sent = [], redis = fake(), who = { zwid: 'M1', name: 'Mia Mentor' };
  const api = create({ redis, HttpError, requireRole: () => {}, memberFromRequest: r => r.m, roleFromRequest: () => null, siteUrl: 'https://x.test', now: () => clock.t, notify: async (z, text, o) => { sent.push({ z, text, key: o.key }); return true; } });
  return { api, sent, mentor: { m: who }, rider: { m: { zwid: 'R1', name: 'Rob Rider' } } };
}
test('mentor is told when asked, rider when matched; reminder after 3 days; pass is silent', async () => {
  const clock = { t: Date.parse('2026-12-01T10:00:00Z') }, { api, sent, mentor, rider } = setup(clock);
  await api['POST /api/mentoring/volunteer'](mentor, { about: 'Happy to help new riders', topics: ['Getting started'], max: 2 });
  await api['POST /api/mentoring/request'](rider, { wants: 'Help with my first race', to: 'M1' });
  assert.equal(sent.length, 1); assert.equal(sent[0].z, 'M1'); assert.match(sent[0].text, /Rob Rider/);
  clock.t += 4 * 86400000; await api.runSchedule(clock.t);
  assert.equal(sent.length, 2); assert.match(sent[1].text, /Reminder/); assert.equal(sent[1].key, 'mrem:R1:M1');
  await api['POST /api/mentoring/accept'](mentor, { mentee: 'R1' });
  assert.equal(sent.at(-1).z, 'R1'); assert.match(sent.at(-1).text, /Mia Mentor is your club mentor/);
  const before = sent.length; await api.runSchedule(clock.t + 9 * 86400000); assert.equal(sent.length, before, 'no reminder once matched');
});
test('declining tells the rider nothing', async () => {
  const clock = { t: Date.now() }, { api, sent, mentor, rider } = setup(clock);
  await api['POST /api/mentoring/volunteer'](mentor, { about: 'Happy to help new riders', topics: ['Getting started'], max: 2 });
  await api['POST /api/mentoring/request'](rider, { wants: 'Help with my first race', to: 'M1' });
  const n = sent.length; await api['POST /api/mentoring/decline'](mentor, { mentee: 'R1' }); assert.equal(sent.length, n);
});
