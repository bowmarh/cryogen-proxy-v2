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
    if (c === 'GET') return h[k]._n ?? h[k]._v ?? null;
    if (c === 'EXPIRE') return 1;
    if (c === 'SET') { if (v === 'NX' && h[k]._v) return null; h[k]._v = f; return 'OK'; }
  });
  class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
  let role = 'admin', me = { zwid: '1', name: 'Amy' }, posted = [], mails = [], notes = [], clock = Date.parse('2027-01-01T10:00:00Z');
  const ai = { enabled: () => aiOn, complete: async () => reply, json: t => { try { return JSON.parse(t); } catch (e) { return null; } } };
  const hubState = { zrl: { open: true, signedUp: false, note: 'Sign-ups are open.', regions: [{ id: 'eu', name: 'Europe' }] }, ttt: { open: false, signedUp: false, note: 'No TTT week is open yet.' }, ladder: { open: true, signedUp: false, note: '' }, dirt: { open: true, signedUp: false, note: '' } }, hubCalls = [];
  const hub = { handles: id => !!hubState[id], stateOf: async (m, id) => ({ id, ...hubState[id] }), actAs: async (m, id, b, assoc) => { if (assoc) throw new HttpError(403, 'Race series are for full members.'); if (id === 'zrl' && !b.out && !(b.regions && b.regions.length)) throw new HttpError(400, 'Pick the time zone(s) you can race in (or set your time zone in My Profile).'); hubCalls.push([m.zwid, id, !!b.out]); hubState[id] = { ...hubState[id], signedUp: !b.out }; } };
  const ce = create({ redis, HttpError, ai, hub, memberByEmail: async e => (e === 'amy@x.org' ? { zwid: '1', name: 'Amy' } : null), sessionFor: async z => ({ zwid: z, name: 'Amy', assoc: z === '9', token: 'tok-' + z }), signLink: p => 'L' + Buffer.from(JSON.stringify(p)).toString('base64url'), readLink: t => (String(t).startsWith('L') ? JSON.parse(Buffer.from(t.slice(1), 'base64url')) : null), roster: async () => ({ members: [{ zwift_id: '1', name: 'Amy' }, { zwift_id: '2', name: 'Bo' }, { zwift_id: '3', name: 'Cy' }] }), now: () => clock, mail: { sendDirect: async m => { mails.push(m); } }, notify: async (z, t) => { notes.push([z, t]); return true; }, readToken: t => t === 'good' ? { zwid: '7' } : t === 'assoc' ? { zwid: '9' } : null, tokenFor: z => 'tok' + z, hashIp: x => x, siteUrl: 'https://club.example',
    requireRole: (r, roles) => { if (!roles.includes(role)) throw new HttpError(403, 'no'); },
    roleFromRequest: () => role, memberFromRequest: () => me, discord: async (c, p) => { posted.push(p); return true; } });
  return { h, hubCalls, hubState, ce, mails, notes, tick: v => { clock = Date.parse(v); }, set: (r, m) => { role = r; if (m !== undefined) me = m; }, posted, HttpError };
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
  assert.equal((await R(f, 'POST /api/cevents/signup')({}, { id: cap.id, status: 'in' })).mine.status, 'wait');   // full: waiting list, not an error
  await R(f, 'POST /api/cevents/signup')({}, { id: cap.id, status: 'maybe' });
});

test('waiting list: the longest-waiting person is moved in when a place opens', async () => {
  const f = fake();
  const ev = (await R(f, 'POST /api/cevents/save')({}, { title: 'Small', status: 'open', capacity: 1 })).event;
  const say = async (z, status) => { f.set('member', { zwid: z, name: 'M' + z }); return R(f, 'POST /api/cevents/signup')({}, { id: ev.id, status }); };
  assert.equal((await say('1', 'in')).mine.status, 'in');
  assert.equal((await say('2', 'in')).mine.status, 'wait');
  assert.equal((await say('3', 'in')).mine.status, 'wait');
  assert.equal((await say('1', 'out')).counts.in, 1);   // first in line is moved in
  f.set('admin');
  const who = await R(f, 'GET /api/cevents/who')({}, {}, { id: ev.id });
  assert.equal(who.signups.find(x => x.zwid === '2').status, 'in');
  assert.equal(who.signups.find(x => x.zwid === '3').status, 'wait');
  assert.equal(who.counts.wait, 1);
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

test('a member\'s In on a series link signs them up in the real list; ZRL asks only for the time zones; closed or associate sign-ups say so', async () => {
  const f = fake(); f.set('member', { zwid: '1', name: 'Amy' });
  let r = await f.ce.publicAnswer({}, { e: 'zrl', status: 'in' }, '1.1.1.1');
  assert.equal(r.hub.needs, 'regions'); assert.equal(r.hub.regions[0].id, 'eu'); assert.equal(f.hubCalls.length, 0);
  r = await f.ce.publicAnswer({}, { e: 'zrl', status: 'in', regions: ['eu'] }, '1.1.1.1');
  assert.equal(r.hub.signedUp, true); assert.deepEqual(f.hubCalls[0], ['1', 'zrl', false]);
  r = await f.ce.publicAnswer({}, { e: 'zrl', status: 'out' }, '1.1.1.1'); assert.equal(r.hub.signedUp, false);
  r = await f.ce.publicAnswer({}, { e: 'ttt', status: 'in' }, '1.1.1.1');   // TTT not open: interest only, with the reason
  assert.match(r.hub.note, /No TTT week/); assert.equal(f.hubCalls.filter(c => c[1] === 'ttt').length, 0);
  f.set('admin'); const g = (await R(f, 'GET /api/cevents/who')({}, {}, { id: 'ttt' })).signups; assert.equal(g[0].status, 'in');
  f.set('guest', null);   // an associate arriving by a personal link
  r = await f.ce.publicAnswer({}, { e: 'ladder', status: 'in', t: 'assoc' }, '1.1.1.1');
  assert.match(r.hub.note, /full members/); assert.equal(f.hubCalls.filter(c => c[1] === 'ladder').length, 0);
});
test('email sign-in link: sent only to a member address, the same reply either way, one use, 20 minutes, rate-limited', async () => {
  const f = fake(); f.set('guest', null);
  assert.deepEqual(await f.ce.signIn({ e: 'zrl', email: 'nobody@x.org' }, '2.2.2.2'), { ok: true }); assert.equal(f.mails.length, 0);
  assert.deepEqual(await f.ce.signIn({ e: 'zrl', email: 'amy@x.org' }, '2.2.2.2'), { ok: true }); assert.equal(f.mails.length, 1);
  const k = decodeURIComponent(/k=([^)\s&]+)/.exec(f.mails[0].body)[1]);
  const c = await f.ce.claim({ k }); assert.equal(c.token, 'tok-1');
  await assert.rejects(f.ce.claim({ k }), { status: 400 });   // used already
  await assert.rejects(f.ce.claim({ k: 'junk' }), { status: 400 });
  f.tick('2027-01-01T10:30:00Z'); await f.ce.signIn({ e: 'zrl', email: 'amy@x.org' }, '3.3.3.3'); const k2 = decodeURIComponent(/k=([^)\s&]+)/.exec(f.mails[1].body)[1]);
  f.tick('2027-01-01T10:55:00Z'); await assert.rejects(f.ce.claim({ k: k2 }), { status: 400 });   // older than 20 minutes
  for (let i = 0; i < 3; i++) await f.ce.signIn({ e: 'zrl', email: 'rate@x.org' }, '4.4.4.4');
  await assert.rejects(f.ce.signIn({ e: 'zrl', email: 'rate@x.org' }, '4.4.4.4'), { status: 429 });
});
test('a guest who types a member\'s address gets the same reply, plus a link that finishes the real sign-up', async () => {
  const f = fake(); f.set('guest', null);
  const r = await f.ce.publicAnswer({}, { e: 'zrl', status: 'in', name: 'Amy L', email: 'amy@x.org', consent: true }, '5.5.5.5');
  assert.equal(r.who, 'guest'); assert.ok(f.mails.some(m => /one-tap link/.test(m.subject)));
});
test('"sign-ups are open": tells members who said In on the series link but are not on the real list yet, once', async () => {
  const f = fake(); f.set('member', { zwid: '1', name: 'Amy' });
  await R(f, 'POST /api/cevents/signup')({}, { id: 'ttt', status: 'in' });
  f.hubState.ttt.open = true; f.set('admin');
  assert.equal((await R(f, 'POST /api/cevents/nudge')({}, { id: 'ttt', preview: true, audience: 'interested' })).waiting, 1);
  const r = await R(f, 'POST /api/cevents/nudge')({}, { id: 'ttt', audience: 'interested' });
  assert.equal(r.sent, 1); assert.match(f.notes[0][1], /sign-ups are open/);
  await assert.rejects(R(f, 'POST /api/cevents/nudge')({}, { id: 'zzz', audience: 'interested' }), { status: 404 });
});

test('sign-in options: a six-digit code (once, five tries), the Discord link, and 14-day personal links that cannot be used as a sign-in', async () => {
  const f = fake(); f.set('guest', null);
  await f.ce.signIn({ e: 'zrl', email: 'amy@x.org', via: 'code' }, '7.7.7.7');
  const code = /\*\*(\d{6})\*\*/.exec(f.mails[0].body)[1];
  await assert.rejects(f.ce.verifyCode({ email: 'amy@x.org', code: code === '000000' ? '111111' : '000000' }, '7.7.7.7'), { status: 400 });
  const ok = await f.ce.verifyCode({ email: 'amy@x.org', code }, '7.7.7.7'); assert.equal(ok.token, 'tok-1');
  await assert.rejects(f.ce.verifyCode({ email: 'amy@x.org', code }, '7.7.7.7'), { status: 400 });   // used
  await f.ce.signIn({ e: 'zrl', email: 'amy@x.org', via: 'code' }, '7.7.7.8'); const c2 = /\*\*(\d{6})\*\*/.exec(f.mails[1].body)[1];
  for (let i = 0; i < 5; i++) await f.ce.verifyCode({ email: 'amy@x.org', code: '12345' + (i % 9) }, '7.7.7.9').catch(() => {});
  await assert.rejects(f.ce.verifyCode({ email: 'amy@x.org', code: c2 }, '7.7.7.9'), { status: 400 });   // locked after five wrong tries
  const mails = f.mails.length; await f.ce.signIn({ e: 'zrl', email: 'amy@x.org', via: 'discord' }, '8.8.8.8');
  assert.equal(f.mails.length, mails); assert.match(f.notes.at(-1)[1], /one-tap link.*k=/);   // a message, not an email
  f.set('admin'); const ev = (await R(f, 'POST /api/cevents/save')({}, { title: 'Ride', status: 'open' })).event; await R(f, 'POST /api/cevents/nudge')({}, { id: ev.id });
  const t = /&t=(\S+)/.exec(f.notes.at(-1)[1])[1]; f.set('guest', null);
  assert.equal((await f.ce.publicView({}, { e: ev.id, t })).you.name, 'Club member');   // a personal link works for answering…
  await assert.rejects(f.ce.claim({ k: t }), { status: 400 });                          // …but is never a sign-in
});

test('add-to-calendar gives a valid all-day .ics; drafts and undated events are not found', async () => {
  const f = fake(), save = b => R(f, 'POST /api/cevents/save')({}, b).then(r => r.event);
  const ev = await save({ title: 'Tour; Boudicca', status: 'open', start: '2026-12-12', end: '2026-12-13' });
  const out = await f.ce.ics({ e: ev.id });
  assert.match(out, /^BEGIN:VCALENDAR\r\n/); assert.match(out, /DTSTART;VALUE=DATE:20261212\r\nDTEND;VALUE=DATE:20261214\r\n/);   // all-day end is exclusive
  assert.match(out, /SUMMARY:Tour\\; Boudicca/);
  await assert.rejects(f.ce.ics({ e: (await save({ title: 'No date', status: 'open' })).id }), { status: 404 });
  await assert.rejects(f.ce.ics({ e: (await save({ title: 'Draft', status: 'draft', start: '2026-12-12' })).id }), { status: 404 });
});
