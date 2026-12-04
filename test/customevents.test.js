'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const create = require('../lib/customevents');

function fake({ aiOn = true, reply = '{}' } = {}) {
  const h = {};
  const redis = async cmds => cmds.map(([c, k, f, v]) => {
    h[k] = h[k] || {};
    if (c === 'HSET') { h[k][f] = v; return 1; }
    if (c === 'HGET') return h[k][f] ?? null;
    if (c === 'HDEL') { delete h[k][f]; return 1; }
    if (c === 'DEL') { delete h[k]; return 1; }
    if (c === 'HGETALL') return Object.entries(h[k]).flat();
  });
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  let role = 'admin', me = { zwid: '1', name: 'Amy' }, posted = [];
  const ai = { enabled: () => aiOn, complete: async () => reply, json: t => { try { return JSON.parse(t); } catch (e) { return null; } } };
  const ce = create({ redis, HttpError, ai, now: () => Date.parse('2027-01-01T10:00:00Z'),
    requireRole: (r, roles) => { if (!roles.includes(role)) throw new HttpError(403, 'no'); },
    roleFromRequest: () => role, memberFromRequest: () => me, discord: async (c, p) => { posted.push(p); return true; } });
  return { ce, set: (r, m) => { role = r; if (m !== undefined) me = m; }, posted, HttpError };
}
const R = (f, n) => f.ce.routes[n];

test('staff save, members answer, counts follow', async () => {
  const f = fake();
  const { event } = await R(f, 'POST /api/cevents/save')({}, { title: 'Tour de Boudicca', start: '2027-01-08', end: '2027-01-10', deadline: '2027-01-05', status: 'open', links: [{ label: 'Race Bible', url: 'https://docs.google.com/x' }, { label: 'bad', url: 'javascript:alert(1)' }] });
  assert.equal(event.links.length, 1);
  f.set('member');
  await R(f, 'POST /api/cevents/signup')({}, { id: event.id, status: 'in', note: 'Keen' });
  const l = await R(f, 'GET /api/cevents')({});
  assert.equal(l.events[0].counts.in, 1); assert.equal(l.events[0].mine.status, 'in'); assert.equal(l.canManage, false);
  await assert.rejects(R(f, 'POST /api/cevents/save')({}, { title: 'x' }), { status: 403 });
});
test('drafts are hidden from members, sign-ups close after the deadline, capacity holds', async () => {
  const f = fake();
  const mk = b => R(f, 'POST /api/cevents/save')({}, b).then(r => r.event);
  const d = await mk({ title: 'Draft one', status: 'draft' }), late = await mk({ title: 'Late', status: 'open', deadline: '2026-12-31' }), cap = await mk({ title: 'Cap', status: 'open', capacity: 1 });
  f.set('member', { zwid: '1', name: 'Amy' });
  assert.deepEqual((await R(f, 'GET /api/cevents')({})).events.map(e => e.title).sort(), ['Cap', 'Late']);
  await assert.rejects(R(f, 'POST /api/cevents/signup')({}, { id: d.id, status: 'in' }), { status: 404 });
  await assert.rejects(R(f, 'POST /api/cevents/signup')({}, { id: late.id, status: 'in' }), { status: 409 });
  await R(f, 'POST /api/cevents/signup')({}, { id: cap.id, status: 'in' });
  f.set('member', { zwid: '2', name: 'Bea' });
  await assert.rejects(R(f, 'POST /api/cevents/signup')({}, { id: cap.id, status: 'in' }), { status: 409 });
  await R(f, 'POST /api/cevents/signup')({}, { id: cap.id, status: 'maybe' });
});
test('AI draft keeps only links that were in the pasted text', async () => {
  const f = fake({ reply: JSON.stringify({ title: 'Tour de Boudicca', start: '2027-01-08', end: '2027-01-10', audience: 'Women', links: [{ label: 'Race Bible', url: 'https://docs.google.com/real' }, { label: 'Made up', url: 'https://evil.example/x' }] }) });
  const r = await R(f, 'POST /api/cevents/ai-draft')({}, { text: 'LAST CALL ladies! Race Bible: https://docs.google.com/real  Form: [INSERT GOOGLE FORM LINK]' });
  assert.equal(r.ai, true); assert.deepEqual(r.draft.links.map(l => l.url), ['https://docs.google.com/real']); assert.equal(r.draft.status, 'draft');
});
test('without AI the draft only picks up links', async () => {
  const f = fake({ aiOn: false });
  const r = await R(f, 'POST /api/cevents/ai-draft')({}, { text: 'Big ride soon https://example.com/a for everyone' });
  assert.equal(r.ai, false); assert.equal(r.draft.links.length, 1);
});
test('message drafts and post never ping', async () => {
  const f = fake({ reply: 'Hiya! **LAST CALL**' });
  const { event } = await R(f, 'POST /api/cevents/save')({}, { title: 'T', status: 'open' });
  assert.equal((await R(f, 'POST /api/cevents/ai-message')({}, { id: event.id, kind: 'last_call' })).text, 'Hiya! **LAST CALL**');
  await R(f, 'POST /api/cevents/post')({}, { id: event.id, text: 'Hi @everyone come' });
  assert.deepEqual(f.posted[0].allowed_mentions, { parse: [] }); assert.ok(!/@everyone/.test(f.posted[0].content));
});
test('delete removes the answers too', async () => {
  const f = fake();
  const { event } = await R(f, 'POST /api/cevents/save')({}, { title: 'T', status: 'open' });
  await R(f, 'POST /api/cevents/delete')({}, { id: event.id });
  assert.equal((await R(f, 'GET /api/cevents')({})).events.length, 0);
});
