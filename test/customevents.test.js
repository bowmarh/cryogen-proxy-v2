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
    if (c === 'INCR') { h[k]._n = (Number(h[k]._n) || 0) + 1; return h[k]._n; }
    if (c === 'GET') return h[k]._n ?? null;
    if (c === 'EXPIRE') return 1;
    if (c === 'SET') { if (h[k]._v) return null; h[k]._v = f; return 'OK'; }
  });
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  let role = 'admin', me = { zwid: '1', name: 'Amy' }, posted = [], mails = [], notes = [], clock = Date.parse('2027-01-01T10:00:00Z');
  const ai = { enabled: () => aiOn, complete: async () => reply, json: t => { try { return JSON.parse(t); } catch (e) { return null; } } };
  const ce = create({ redis, HttpError, ai, roster: async () => ({ members: [{ zwift_id: '1', name: 'Amy' }, { zwift_id: '2', name: 'Bo' }, { zwift_id: '3', name: 'Cy' }] }), now: () => clock, mail: { sendDirect: async m => { mails.push(m); } }, notify: async (z, t) => { notes.push([z, t]); return true; }, readToken: t => t === 'good' ? { zwid: '7' } : null, tokenFor: z => 'tok' + z, hashIp: x => x, siteUrl: 'https://club.example',
    requireRole: (r, roles) => { if (!roles.includes(role)) throw new HttpError(403, 'no'); },
    roleFromRequest: () => role, memberFromRequest: () => me, discord: async (c, p) => { posted.push(p); return true; } });
  return { h, ce, mails, notes, tick: v => { clock = Date.parse(v); }, set: (r, m) => { role = r; if (m !== undefined) me = m; }, posted, HttpError };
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

const open = (f, b) => R(f, 'POST /api/cevents/save')({}, { status: 'open', ...b }).then(r => r.event);
test('a signed-in member answers the public link with one tap, and the page shows their answer', async () => {
  const f = fake(); const e = await open(f, { title: 'Tour' }); f.set('member');
  const v = await f.ce.publicView({}, { e: e.id }); assert.equal(v.you.name, 'Amy'); assert.equal(v.open, true);
  const r = await f.ce.publicAnswer({}, { e: e.id, status: 'in' }, '1.1.1.1'); assert.equal(r.who, 'member'); assert.equal(r.going, 1);
  assert.equal((await f.ce.publicView({}, { e: e.id })).you.status, 'in');
});
test('a link with the member\'s own token works without signing in; a bad token is a guest', async () => {
  const f = fake(); const e = await open(f, { title: 'Tour' }); f.set('none', null);
  const r = await f.ce.publicAnswer({}, { e: e.id, t: 'good', status: 'maybe' }, 'ip'); assert.equal(r.who, 'member');
  await assert.rejects(f.ce.publicAnswer({}, { e: e.id, t: 'bad', status: 'in' }, 'ip'), { status: 400 });
});
test('a guest needs only a name, an email and a tick; one email is one answer; they get a thank-you email', async () => {
  const f = fake(); const e = await open(f, { title: 'Tour' }); f.set('none', null);
  await assert.rejects(f.ce.publicAnswer({}, { e: e.id, status: 'in', name: 'Zed', email: 'zed@x.com' }, 'ip'), { status: 400 });   // no tick
  await assert.rejects(f.ce.publicAnswer({}, { e: e.id, status: 'in', name: 'Zed', email: 'nope', consent: true }, 'ip'), { status: 400 });
  const a = await f.ce.publicAnswer({}, { e: e.id, status: 'in', name: 'Zed', email: 'zed@x.com', consent: true }, 'ip'); assert.equal(a.who, 'guest');
  await f.ce.publicAnswer({}, { e: e.id, status: 'maybe', name: 'Zed', email: 'ZED@x.com', consent: true }, 'ip');
  assert.equal(f.mails.length, 1); assert.match(f.mails[0].body, /e\.html\?e=/);
  f.set('admin'); const w = await R(f, 'GET /api/cevents/who')({}, {}, { id: e.id }); assert.equal(w.signups.length, 1); assert.equal(w.signups[0].guest, true); assert.equal(w.signups[0].status, 'maybe');
});
test('the honeypot field records nothing', async () => {
  const f = fake(); const e = await open(f, { title: 'Tour' }); f.set('none', null);
  await f.ce.publicAnswer({}, { e: e.id, status: 'in', name: 'Bot', email: 'b@x.com', consent: true, website: 'spam' }, 'ip');
  f.set('admin'); assert.equal((await R(f, 'GET /api/cevents/who')({}, {}, { id: e.id })).signups.length, 0);
});
test('regular series have a link too, and drafts do not', async () => {
  const f = fake(); f.set('none', null);
  const v = await f.ce.publicView({}, { e: 'zrl' }); assert.equal(v.event.standard, true); assert.equal(v.open, true);
  await f.ce.publicAnswer({}, { e: 'ttt', status: 'in', name: 'Zed', email: 'z@x.com', consent: true }, 'ip');
  f.set('admin'); const l = await R(f, 'GET /api/cevents')({}); assert.equal(l.series.find(x => x.id === 'ttt').counts.in, 1);
  const d = await R(f, 'POST /api/cevents/save')({}, { title: 'Secret', status: 'draft' }); f.set('none', null);
  await assert.rejects(f.ce.publicView({}, { e: d.event.id }), { status: 404 });
});
test('reminders: maybes are nudged 3 and 1 days before the deadline, once each; the optional last call posts once', async () => {
  const f = fake(); const e = await open(f, { title: 'Tour', start: '2027-01-08', end: '2027-01-10', deadline: '2027-01-05', autoLastCall: true });
  f.set('member', { zwid: '1', name: 'Amy' }); await f.ce.publicAnswer({}, { e: e.id, status: 'maybe' }, 'ip');
  f.set('none', null); await f.ce.publicAnswer({}, { e: e.id, status: 'maybe', name: 'Zed', email: 'z@x.com', consent: true }, 'ip'); const base = f.mails.length, nb = f.notes.length;
  f.tick('2027-01-03T10:00:00Z'); await f.ce.runSchedule(Date.parse('2027-01-03T10:00:00Z')); await f.ce.runSchedule(Date.parse('2027-01-03T11:00:00Z'));
  assert.equal(f.notes.length - nb, 1); assert.match(f.notes[nb][1], /e\.html\?e=.*&?t=|\?t=tok1/); assert.equal(f.mails.length, base + 1);
  f.tick('2027-01-05T10:00:00Z'); await f.ce.runSchedule(Date.parse('2027-01-05T10:00:00Z')); assert.equal(f.notes.length - nb, 2);
});

test('share kit: one link per channel, a QR code, and channel stats; the series answers also put a member forward', async () => {
  const f = fake();
  const { event } = await R(f, 'POST /api/cevents/save')({}, { title: 'Tour de Boudicca', summary: 'Stage race', start: '2027-01-08', deadline: '2027-01-05', status: 'open' });
  const k = await R(f, 'GET /api/cevents/kit')({}, {}, { id: event.id });
  assert.match(k.links.discord, /e=.*&s=discord/); assert.match(k.texts.whatsapp, /s=whatsapp/); assert.ok(!k.texts.whatsapp.includes('**')); assert.match(k.qr, /<svg/);
  f.set('member', null);
  await f.ce.publicView({}, { e: event.id, s: 'discord' });
  await f.ce.publicView({}, { e: event.id, s: 'discord' });
  await f.ce.publicAnswer({}, { e: event.id, s: 'discord', status: 'in', name: 'Guest One', email: 'g@x.org', consent: true }, '1.2.3.4');
  f.set('admin', { zwid: '1', name: 'Amy' });
  const st = await R(f, 'GET /api/cevents/stats')({}, {}, { id: event.id });
  assert.deepEqual(st.rows.find(r => r.src === 'discord'), { src: 'discord', views: 2, answers: 1 });
});
test('nudge: only members who have not answered, once each, preview first', async () => {
  const f = fake();
  const { event } = await R(f, 'POST /api/cevents/save')({}, { title: 'Ride', deadline: '2027-01-05', status: 'open' });
  f.set('member', { zwid: '1', name: 'Amy' });
  await R(f, 'POST /api/cevents/signup')({}, { id: event.id, status: 'in' });
  f.set('admin');
  assert.equal((await R(f, 'POST /api/cevents/nudge')({}, { id: event.id, preview: true })).waiting, 2);
  const r = await R(f, 'POST /api/cevents/nudge')({}, { id: event.id });
  assert.equal(r.sent, 2); assert.ok(f.notes.every(n => /e\.html\?e=.*&t=/.test(n[1])) && f.notes.length === 2);
  f.set('member'); await assert.rejects(R(f, 'POST /api/cevents/nudge')({}, { id: event.id }), { status: 403 });
});
test('after the event, everyone who was in is thanked once', async () => {
  const f = fake();
  const { event } = await R(f, 'POST /api/cevents/save')({}, { title: 'Ride', start: '2027-01-08', end: '2027-01-08', status: 'open' });
  f.set('member', { zwid: '1', name: 'Amy' }); f.tick('2027-01-07T10:00:00Z'); await R(f, 'POST /api/cevents/signup')({}, { id: event.id, status: 'in' });
  f.tick('2027-01-09T09:00:00Z'); await f.ce.runSchedule(Date.parse('2027-01-09T09:00:00Z')); await f.ce.runSchedule(Date.parse('2027-01-09T10:00:00Z'));
  assert.equal(f.notes.filter(n => /Thank you/.test(n[1])).length, 1);
});

test('a member saying In on the Ladder or DIRT link is also on the captains\' list; Not this time takes them off', async () => {
  const f = fake(); f.set('member', { zwid: '5', name: 'Eve' });
  await R(f, 'POST /api/cevents/signup')({}, { id: 'ladder', status: 'in' });
  assert.ok(JSON.parse(f.h['cg:interest:ladder']['5']).name === 'Eve');
  await R(f, 'POST /api/cevents/signup')({}, { id: 'dirt', status: 'in' });
  assert.ok(f.h['cg:interest:drs']['5']);
  await R(f, 'POST /api/cevents/signup')({}, { id: 'ladder', status: 'out' });
  assert.equal(f.h['cg:interest:ladder']['5'], undefined);
});
