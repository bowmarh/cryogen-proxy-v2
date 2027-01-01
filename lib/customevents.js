'use strict';
const crypto = require('crypto');
// Special events: anything the club runs that is not a weekly series (a stage race entry such as the Tour de Boudicca, a charity ride, a club away day).
// Staff set one up (or paste the announcement and let the AI fill the form in), members answer In / Maybe / Not this time, staff see who and send a reminder
// that the AI drafts for them to read, change and post. Nothing is posted or sent by itself.
//
// Events:   cg:cev:events        hash  id -> event
// Answers:  cg:cev:in:<id>       hash  zwid -> { zwid, name, status: in|maybe|out, note, team, at }
module.exports = function createCustomEvents({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, ai, discord = async () => false, siteUrl = '', now = () => Date.now(), mail = null, roster = async () => ({}), hub = null, memberByEmail = async () => null, sessionFor = async () => null, signLink = () => '', readLink = () => null, notify = async () => false, readToken = () => null, tokenFor = () => '', hashIp = s => s }) {
  const EV = 'cg:cev:events', ANS = id => `cg:cev:in:${id}`;
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  const isStaff = req => ['admin', 'mod'].includes(roleFromRequest(req));
  const text = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, '').replace(/[ \t]+$/gm, '').trim().slice(0, n);
  const line = (v, n) => text(v, n).replace(/\s*\n\s*/g, ' ');
  const ymd = v => { const s = String(v || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) ? s : ''; };
  const url = v => { const s = String(v || '').trim(); try { const u = new URL(s); return u.protocol === 'https:' && s.length <= 400 ? u.href : ''; } catch (e) { return ''; } };
  const STATUS = ['draft', 'open', 'closed'], MODES = ['interest', 'team'];
  // The regular series have a link too: one tap says "I'm interested", and staff see who. They are not stored events, so they never clutter the page.
  const STANDARD = {
    zrl: { title: 'Zwift Racing League (ZRL)', summary: 'Team racing in the Zwift Racing League. Tell us you are interested and a captain will be in touch.', tab: 'zrl' },
    ttt: { title: 'Team Time Trial (TTT)', summary: 'Weekly team time trials. Say you are interested and we will keep you in the loop.', tab: 'ttt' },
    dirt: { title: 'DIRT series', summary: 'The club DIRT series. Say you are interested and we will keep you in the loop.', tab: 'drs' },
    ladder: { title: 'The Ladder', summary: 'The club Ladder: friendly head-to-head racing. Say you are interested and we will add you.', tab: 'ladder' },
    wtrl: { title: 'WTRL racing', summary: 'WTRL team racing. Say you are interested and a captain will be in touch.', tab: 'zrl' },
  };
  const standard = id => STANDARD[id] ? { id, title: STANDARD[id].title, summary: STANDARD[id].summary, details: '', audience: '', start: '', end: '', deadline: '', links: [], mode: 'interest', extraQuestion: '', capacity: 0, status: 'open', standard: true, tab: STANDARD[id].tab } : null;
  // Where a link was shared, so staff can see which channel brings people in. ?s= on the link; anything else counts as "other".
  const SRC = ['discord', 'facebook', 'whatsapp', 'email', 'qr', 'site', 'other'], src = v => (SRC.includes(String(v || '')) ? String(v) : 'other');
  const VIEW = (id, s) => `cg:cev:v:${id}:${s}`;
  const INTEREST = { ladder: 'cg:interest:ladder', dirt: 'cg:interest:drs' };   // the same lists the Ladder and DIRT captains already read
  const shareUrl = (id, s) => `${siteUrl}/e.html?e=${encodeURIComponent(id)}${s ? '&s=' + s : ''}`;

  // One cleaned event from anything staff (or the AI) hands in. Unknown or unsafe parts are dropped, never repaired by guessing.
  function clean(b, old = {}) {
    const links = (Array.isArray(b.links) ? b.links : []).map(l => ({ label: line(l && l.label, 60), url: url(l && l.url) })).filter(l => l.url).slice(0, 6).map(l => ({ label: l.label || 'Link', url: l.url }));
    const start = ymd(b.start), end = ymd(b.end) || start;
    return {
      id: old.id, title: line(b.title, 120), summary: line(b.summary, 400), details: text(b.details, 4000), audience: line(b.audience, 60),
      start, end: end && start && end < start ? start : end, deadline: ymd(b.deadline), links,
      mode: MODES.includes(b.mode) ? b.mode : 'interest', extraQuestion: line(b.extraQuestion, 120),
      capacity: Math.max(0, Math.min(500, Math.round(Number(b.capacity) || 0))), autoLastCall: b.autoLastCall === true || b.autoLastCall === 'true', practice: b.practice === true || b.practice === 'true', status: STATUS.includes(b.status) ? b.status : (old.status || 'draft'),
    };
  }
  async function all() { const [raw] = await redis([['HGETALL', EV]]); return pairs(raw).map(([, v]) => parse(v)).filter(Boolean); }
  async function one(id) { const [raw] = await redis([['HGET', EV, String(id || '')]]); const e = parse(raw) || standard(String(id || '')); if (!e) throw new HttpError(404, 'That event is not there.'); return e; }
  async function answers(id) { const [raw] = await redis([['HGETALL', ANS(id)]]); return pairs(raw).map(([, v]) => parse(v)).filter(Boolean); }
  const counts = list => ({ in: list.filter(a => a.status === 'in').length, maybe: list.filter(a => a.status === 'maybe').length, wait: list.filter(a => a.status === 'wait').length, guests: list.filter(a => a.guest && a.status !== 'out').length });
  // Sign-ups close with the deadline (whole of that day, UTC), or when the event is over, or when staff close them.
  const isOpen = (e, t = now()) => e.status === 'open' && !(e.deadline && t > Date.parse(e.deadline + 'T23:59:59Z')) && !(e.end && t > Date.parse(e.end + 'T23:59:59Z'));
  const upcomingFirst = (a, b) => (a.start || '9999').localeCompare(b.start || '9999') || a.title.localeCompare(b.title);

  async function list(req) {
    const staff = isStaff(req), me = memberFromRequest(req);
    if (!staff && !me) throw new HttpError(401, 'Sign in to see the club\'s special events.');
    const events = (await all()).filter(e => staff || e.status !== 'draft').sort(upcomingFirst);
    const out = [];
    for (const e of events) {
      const a = await answers(e.id), mine = me && a.find(x => x.zwid === me.zwid);
      out.push({ ...e, share: shareUrl(e.id), open: isOpen(e), counts: counts(a), mine: mine ? { status: mine.status, note: mine.note, team: mine.team } : null });
    }
    const series = [];
    if (staff) for (const k of Object.keys(STANDARD)) series.push({ id: k, title: STANDARD[k].title, share: shareUrl(k), counts: counts(await answers(k)) });
    return { events: out, series, canManage: staff, ai: !!(ai && ai.enabled && ai.enabled()) };
  }
  async function save(req, body) {
    requireRole(req, ['admin', 'mod']);
    const old = body.id ? await one(body.id) : {}, e = clean(body, old);
    if (!e.title) throw new HttpError(400, 'Give the event a name.');
    if (e.start && e.end && e.end < e.start) throw new HttpError(400, 'The event cannot end before it starts.');
    e.id = old.id || 'e' + now().toString(36) + Math.random().toString(36).slice(2, 5);
    e.createdAt = old.createdAt || new Date(now()).toISOString(); e.updatedAt = new Date(now()).toISOString();
    await redis([['HSET', EV, e.id, JSON.stringify(e)]]);
    return { event: e };
  }
  async function remove(req, body) {
    requireRole(req, ['admin', 'mod']); const e = await one(body.id);
    await redis([['HDEL', EV, e.id], ['DEL', ANS(e.id)]]); return { ok: true };
  }
  // The one place an answer is written, for a member (keyed by Zwift ID) or a guest (keyed by a hash of their email).
  async function record(e, who, b) {
    if (e.status === 'draft') throw new HttpError(404, 'That event is not there.');
    if (!isOpen(e)) throw new HttpError(409, 'Sign-ups for this event are closed. Ask the staff if you still want in.');
    const status = ['in', 'maybe', 'out'].includes(b.status) ? b.status : '';
    if (!status) throw new HttpError(400, 'Choose In, Maybe or Not this time.');
    const key = who.guest ? 'g:' + crypto.createHash('sha256').update(who.email).digest('hex').slice(0, 16) : who.zwid;
    const a = await answers(e.id), had = a.find(x => (x.key || x.zwid) === key);
    let status2 = status;
    if (status === 'in' && e.capacity > 0 && a.filter(x => x.status === 'in').length >= e.capacity && !(had && had.status === 'in')) status2 = 'wait';   // full: join the waiting list, first come first served
    const rec = { key, zwid: who.guest ? '' : who.zwid, guest: !!who.guest, email: who.guest ? who.email : undefined, name: who.name, src: src(b.s), status: status2, note: line(b.note, 200), team: e.extraQuestion ? line(b.team, 80) : '', at: new Date(now()).toISOString() };
    await redis([['HSET', ANS(e.id), key, JSON.stringify(rec)]]);
    if (e.standard && INTEREST[e.id] && !who.guest) await redis([status === 'in' ? ['HSET', INTEREST[e.id], who.zwid, JSON.stringify({ name: who.name, at: rec.at, cat: '', discord: false, via: 'link' })] : ['HDEL', INTEREST[e.id], who.zwid]]);   // a member's "I'm in" is also their name put forward
    if (had && had.status === 'in' && status2 !== 'in') await promote(e);   // a place opened up
    return { rec, first: !had, counts: counts(await answers(e.id)) };
  }
  // When a place opens, the longest-waiting person is moved in and told. Runs after any answer that frees a place, or a removal.
  async function promote(e) {
    if (!(e.capacity > 0)) return;
    const a = await answers(e.id); let free = e.capacity - a.filter(x => x.status === 'in').length;
    for (const w of a.filter(x => x.status === 'wait').sort((x, y) => x.at.localeCompare(y.at))) {
      if (free-- <= 0) break;
      await redis([['HSET', ANS(e.id), w.key || w.zwid, JSON.stringify({ ...w, status: 'in' })]]);
      const text = `A place opened up: you are in for ${e.title}!`;
      try { if (w.guest) { if (mail && w.email) await mail.sendDirect({ to: w.email, name: w.name, subject: `${e.title}: you are in`, body: `Hi {first},\n\n${text}\n\n[${e.title}](${shareUrl(e.id)})\n\nTeam CRYO-GEN` }); } else await notify(w.zwid, `${text} ${shareUrl(e.id)}`, { kind: 'race', key: `cev:promo:${e.id}:${w.zwid}` }); } catch (x) { /* never blocks */ }
    }
  }
  // A member says In, Maybe or Not this time (and can change their mind until sign-ups close). Nobody answers for anyone else.
  async function signup(req, body) {
    const me = memberFromRequest(req); if (!me) throw new HttpError(401, 'Sign in with your cryogen.team account to answer.');
    const r = await record(await one(body.id), me, { ...body, s: 'site' });
    return { mine: { status: r.rec.status, note: r.rec.note, team: r.rec.team }, counts: r.counts };
  }
  async function who(req, _b, query = {}) {
    requireRole(req, ['admin', 'mod']); const e = await one(query.id), a = await answers(e.id);
    const rank = { in: 0, wait: 1, maybe: 2, out: 3 };
    return { event: { id: e.id, title: e.title, extraQuestion: e.extraQuestion }, counts: counts(a), signups: a.sort((x, y) => rank[x.status] - rank[y.status] || x.at.localeCompare(y.at)) };
  }
  async function removeAnswer(req, body) { requireRole(req, ['admin', 'mod']); const e = await one(body.id); await redis([['HDEL', ANS(e.id), String(body.key || body.zwid || '')]]); await promote(e); return { ok: true }; }

  // ── AI: fill the form from a pasted announcement; and draft the reminder. Both are drafts for a person to read. ──
  const SYSTEM = 'You help the volunteers who run a Zwift cycling club. You write drafts for a person to read, change and use. Use only what the text gives you: never make up dates, links, prices or rules.';
  async function draft(req, body) {
    requireRole(req, ['admin', 'mod']);
    const source = text(body.text, 6000); if (source.length < 20) throw new HttpError(400, 'Paste the announcement or the details first.');
    const urls = [...new Set((source.match(/https?:\/\/[^\s)\]>]+/g) || []).map(u => u.replace(/[.,;!?]+$/, '')))];
    if (!(ai && ai.enabled && ai.enabled())) {   // no AI: fill what can be read plainly, and say so
      const first = source.split('\n').map(s => s.replace(/[*_#⏰📖📝👋]+/g, '').trim()).find(s => s.length > 3) || '';
      return { ai: false, note: 'The AI is off, so only the web links were picked out. Fill in the rest by hand.', draft: clean({ title: first.slice(0, 100), details: source, links: urls.map(u => ({ label: 'Link', url: u })), status: 'draft' }) };
    }
    const reply = await ai.complete({
      kind: 'event-draft', cap: 40, supporter: true, maxTokens: 1500,
      system: `${SYSTEM} Turn the pasted club announcement into an event for a sign-up page. Reply with JSON only: {"title":"short name of the event","summary":"one or two plain sentences","details":"the useful rest, plain text, keep line breaks and emoji but drop pings and mentions","start":"YYYY-MM-DD or empty","end":"YYYY-MM-DD or empty","deadline":"YYYY-MM-DD or empty","audience":"who it is for, e.g. Women, or empty","links":[{"label":"what it is","url":"https://..."}],"mode":"interest","extraQuestion":"one thing to ask each person, e.g. their team name, or empty"}. Only real https links that appear in the text; a placeholder such as [INSERT LINK] is not a link. If a date is not stated, leave it empty.`,
      user: JSON.stringify({ today: new Date(now()).toISOString().slice(0, 10), announcement: source }),
    });
    const j = ai.json(reply); if (!j) throw new HttpError(502, 'The AI\'s answer could not be read. Try again, or fill the form in by hand.');
    const links = (Array.isArray(j.links) ? j.links : []).filter(l => l && urls.includes(String(l.url || '').trim().replace(/[.,;!?]+$/, '')));   // only links that were really in the text
    return { ai: true, draft: clean({ ...j, links, status: 'draft' }) };
  }
  // ── Duplicate an event, or make a whole series from it (copies a week apart by default). Copies are always DRAFTS with no answers, so nothing goes public until staff open them. ──
  const addDays = (d, n) => d ? new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10) : '';
  const daysBetween = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);
  async function duplicate(req, body) {
    requireRole(req, ['admin', 'mod']);
    const src = await one(body.id), n = Math.max(1, Math.min(12, Math.round(Number(body.copies) || 1))), every = Math.max(1, Math.min(365, Math.round(Number(body.everyDays) || 7)));
    const first = ymd(body.firstStart), base = src.start || '';
    // Copy 1 starts on `firstStart` (or one step after the original); every copy after that is `every` days later. Ends and deadlines keep their distance from the start.
    const startOf = i => first ? addDays(first, i * every) : (base ? addDays(base, (i + 1) * every) : '');
    const span = src.start && src.end ? daysBetween(src.start, src.end) : 0, lead = src.start && src.deadline ? daysBetween(src.deadline, src.start) : null;
    const words = (body.instruction ? line(body.instruction, 300) : ''), useAi = !!words && !!(ai && ai.enabled && ai.enabled());
    let custom = null, note = words && !useAi ? 'The AI is off, so the copies were numbered but not rewritten.' : '';
    if (useAi) {
      try {
        const reply = await ai.complete({
          kind: 'event-series', cap: 40, supporter: true, maxTokens: 2500,
          system: `${SYSTEM} You are given one club event and an instruction. Write ${n} variants of it, one per date, following the instruction. Reply with JSON only: {"copies":[{"title":"...","summary":"...","details":"..."}]} with exactly ${n} items in date order. Keep every fact that is true for all copies (links, places, rules); change only what the instruction asks for.`,
          user: JSON.stringify({ instruction: words, event: { title: src.title, summary: src.summary, details: src.details, audience: src.audience }, dates: Array.from({ length: n }, (_, i) => startOf(i)) }),
        });
        const j = ai.json(reply); if (j && Array.isArray(j.copies) && j.copies.length >= n) custom = j.copies; else note = 'The AI\'s answer could not be read, so the copies were numbered but not rewritten.';
      } catch (e) { note = 'The AI could not be reached, so the copies were numbered but not rewritten.'; }
    }
    const made = [], stamp = new Date(now()).toISOString();
    for (let i = 0; i < n; i++) {
      const st = startOf(i), c = custom && custom[i] || {};
      const e = clean({ ...src, links: src.links, title: c.title || (body.numbering === false ? src.title : `${src.title} ${i + 2}`), summary: c.summary != null ? c.summary : src.summary, details: c.details != null ? c.details : src.details,
        start: st, end: st ? addDays(st, span) : '', deadline: st && lead != null ? addDays(st, -lead) : '', status: 'draft' });
      e.id = 'e' + (now() + i).toString(36) + Math.random().toString(36).slice(2, 5); e.createdAt = stamp; e.updatedAt = stamp; e.copyOf = src.id;
      await redis([['HSET', EV, e.id, JSON.stringify(e)]]); made.push(e);
    }
    return { events: made, ai: useAi && !!custom, note };
  }
  const KINDS = { announce: 'a friendly announcement that the event is open and how to say In or Maybe', last_call: 'a short LAST CALL reminder: time is running out, say who it is for, give the key dates and links, and ask people to answer as soon as they can', thanks: 'a warm thank-you to everyone who signed up, with what happens next' };
  async function message(req, body) {
    requireRole(req, ['admin', 'mod']);
    const e = await one(body.id), kind = KINDS[body.kind] ? body.kind : 'announce', a = await answers(e.id), c = counts(a);
    if (!(ai && ai.enabled && ai.enabled())) throw new HttpError(503, 'The AI is off. Write the message by hand.');
    const left = e.deadline ? Math.ceil((Date.parse(e.deadline + 'T23:59:59Z') - now()) / 864e5) : null;
    const reply = await ai.complete({
      kind: 'event-message', cap: 40, supporter: true, maxTokens: 900,
      system: `${SYSTEM} Write ${KINDS[kind]} for the club's Discord. UK English, warm and brief, a few fitting emoji, Discord bold with **double stars**, at most 1500 characters. Include the dates, the audience and every link given, and tell people to tap the sign-up link (given as signUpLink) to say In, Maybe or Not this time; it takes one tap and works without an account. Include that link exactly once. Do not ping anyone (no @). Do not state numbers or facts that are not given. Reply with the message text only.`,
      user: JSON.stringify({ signUpLink: shareUrl(e.id), event: { title: e.title, summary: e.summary, details: e.details, audience: e.audience, start: e.start, end: e.end, deadline: e.deadline, links: e.links, extraQuestion: e.extraQuestion }, signedUpSoFar: c.in, maybe: c.maybe, daysLeftToSignUp: left, note: line(body.note, 300) }),
    });
    return { text: text(reply, 1900) };
  }
  // Posting is its own step so a person always reads the draft first. No pings, ever.
  async function post(req, body) {
    requireRole(req, ['admin', 'mod']); await one(body.id);
    const t = text(body.text, 1900).replace(/@(everyone|here)/gi, '@​$1'); if (t.length < 5) throw new HttpError(400, 'There is nothing to post.');
    const ok = await discord('public', { content: t, allowed_mentions: { parse: [] } });
    return { posted: ok !== false };
  }


  // ── The public link: https://<club app>/e.html?e=<id>. A signed-in member answers with one tap; a link with the member's own token does the same
  // from an email or message; anyone else gives a name and an email and nothing more. Answers are only written when a button is pressed (a POST). ──
  // The personal links in our own messages: good for 14 days (signed, tied to the member, usable only to answer). Older links from earlier messages still work.
  const evToken = z => signLink({ zwid: String(z), k: 'ans', ts: now() }, 14 * 864e5) || tokenFor(String(z), '');
  const answerToken = t => { const x = readLink(String(t || '')); return x && x.k === 'ans' && /^\d{1,12}$/.test(String(x.zwid)) && now() - Number(x.ts) < 14 * 864e5 ? { zwid: String(x.zwid) } : null; };
  const emailOk = v => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(v) && v.length <= 160;
  async function viewer(req, token) {
    const me = memberFromRequest(req); if (me) return { zwid: me.zwid, name: me.name, assoc: me.assoc === true };
    const t = token ? (answerToken(token) || readToken(String(token))) : null; if (!t || !/^\d{1,12}$/.test(String(t.zwid))) return null;
    for (const e of await all()) { const m = (await answers(e.id)).find(x => x.zwid === String(t.zwid)); if (m) return { zwid: String(t.zwid), name: m.name }; }
    return { zwid: String(t.zwid), name: 'Club member' };
  }
  // "Add to my calendar": a standard .ics the viewer's phone or Google/Outlook calendar opens. Dates only (all-day) or date-and-time, as staff typed them.
  async function ics(query = {}) {
    const e = await one(query.e || query.id); if (e.status === 'draft' || !e.start) throw new HttpError(404, 'That event has no date yet.');
    const esc = t => String(t || '').replace(/[\\;,]/g, m => '\\' + m).replace(/\r?\n/g, '\\n'), clean = t => String(t).replace(/[-:]/g, '').replace(/\.\d+Z?$/, '').replace(/Z$/, '');
    const timed = /T\d/.test(e.start), fmt = t => timed ? clean(t).slice(0, 15) : clean(t).slice(0, 8);
    let end = e.end || e.start; if (!timed) { const d = new Date(end + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); end = d.toISOString().slice(0, 10); } else if (!e.end) { const d = new Date(e.start + 'Z'); d.setUTCHours(d.getUTCHours() + 1); end = d.toISOString().slice(0, 19); }
    const dt = timed ? 'DTSTART:' + fmt(e.start) + '\r\nDTEND:' + fmt(end) : 'DTSTART;VALUE=DATE:' + fmt(e.start) + '\r\nDTEND;VALUE=DATE:' + fmt(end);
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRYO-GEN//Events//EN', 'BEGIN:VEVENT', 'UID:' + e.id + '@cryogen.team', 'DTSTAMP:' + new Date(now()).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z', dt, 'SUMMARY:' + esc(e.title), 'DESCRIPTION:' + esc([e.summary, shareUrl(e.id)].filter(Boolean).join('\n')), 'URL:' + shareUrl(e.id), 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  }
  async function publicView(req, query = {}) {
    const e = await one(query.e); if (e.status === 'draft') throw new HttpError(404, 'That event is not there.');
    const me = await viewer(req, query.t), a = await answers(e.id), mine = me && a.find(x => x.zwid === me.zwid);
    if (!isStaff(req)) await redis([['INCR', VIEW(e.id, src(query.s))]]).catch(() => {});
    return { event: { id: e.id, title: e.title, summary: e.summary, details: e.details, audience: e.audience, start: e.start, end: e.end, deadline: e.deadline, links: e.links, extraQuestion: e.extraQuestion, standard: !!e.standard, tab: e.tab || '', full: e.capacity > 0 && counts(a).in >= e.capacity },
      open: isOpen(e), going: counts(a).in, hub: me && hub && hub.handles(e.id) ? await hub.stateOf(me, e.id).catch(() => null) : null, you: me ? { name: me.name, status: mine ? mine.status : '', note: mine ? mine.note : '', team: mine ? mine.team : '' } : null };
  }
  async function publicAnswer(req, body, ip) {
    if (line(body.website, 50)) return { ok: true, status: 'in', who: 'guest' };   // the hidden field: a bot; answer as if it worked
    const e = await one(body.e), me = await viewer(req, body.t);
    if (me) {
      const r = await record(e, me, body); await confirm(e, { ...me, member: true }, r);
      const out = { ok: true, who: 'member', name: me.name, status: r.rec.status, going: r.counts.in };
      if (hub && hub.handles(e.id)) Object.assign(out, await seriesStep(e, me, r.rec.status, body));
      return out;
    }
    const name = line(body.name, 80), email = line(body.email, 160).toLowerCase();
    if (name.length < 2) throw new HttpError(400, 'Please tell us your name.');
    if (!emailOk(email)) throw new HttpError(400, 'Please enter a valid email address.');
    if (body.consent !== true) throw new HttpError(400, 'Please tick the box so we may email you about this event.');
    const rk = `cg:cev:rate:${hashIp(ip)}:${new Date(now()).toISOString().slice(0, 13)}`, [n] = await redis([['INCR', rk]]); await redis([['EXPIRE', rk, 7200]]);
    if (n > 20) throw new HttpError(429, 'Too many answers from this connection. Please try again later.');
    const r = await record(e, { guest: true, name, email }, body); await confirm(e, { name, email }, r);
    if (r.first && hub && hub.handles(e.id) && r.rec.status === 'in') await sendSignIn(e, email, 'To finish signing up for the series, open this link on any device. ').catch(() => {});
    return { ok: true, who: 'guest', name, status: r.rec.status, going: r.counts.in };
  }
  // A member's answer on a series link goes further than a note of interest: "In" signs them up in the real ZRL / TTT / Ladder / DIRT list (with the details the app
  // already holds), "Not this time" takes them off it. A sign-up that is not open yet, or one that needs one more detail (the time zones for ZRL), says so plainly;
  // their interest is already recorded, and staff can tell everyone who is waiting when it opens.
  async function seriesStep(e, m, status, body) {
    let note = '', needs = '', regions = null;
    if (m.assoc === undefined) { const ss = await sessionFor(m.zwid).catch(() => null); m = { ...m, assoc: ss ? ss.assoc : true }; }   // a link carries no membership type: look it up, and treat "unknown" as not a full member
    try {
      if (status === 'in' || status === 'out') {
        const st0 = await hub.stateOf(m, e.id);
        if (status === 'in' && st0 && st0.open === false) note = st0.note;
        else await hub.actAs(m, e.id, { out: status === 'out', regions: Array.isArray(body.regions) ? body.regions : undefined }, m.assoc === true);
      }
    } catch (x) {
      note = x.message || 'Your interest is noted.';
      if (/time zone/i.test(note)) { needs = 'regions'; const st = await hub.stateOf(m, e.id).catch(() => null); regions = st && st.regions || null; }
    }
    const st = await hub.stateOf(m, e.id).catch(() => null);
    return { hub: { signedUp: !!(st && st.signedUp), open: !!(st && st.open), note: note || (st && st.note) || '', needs, regions } };
  }
  // A one-time sign-in for members who open a link on a device that does not know them: a link to the address on their membership record, good for 20 minutes
  // and one use. The reply never says whether the address was a member's, so it cannot be used to find out who belongs to the club.
  async function signIn(body, ip) {
    if (line(body.website, 50)) return { ok: true };
    const e = await one(body.e), email = line(body.email, 160).toLowerCase();
    if (!emailOk(email)) throw new HttpError(400, 'Please enter a valid email address.');
    const hr = new Date(now()).toISOString().slice(0, 13), ek = `cg:cev:sin:${crypto.createHash('sha256').update(email).digest('hex').slice(0, 12)}:${hr}`, ik = `cg:cev:sinip:${hashIp(ip)}:${hr}`;
    const [ne, ni] = await redis([['INCR', ek], ['INCR', ik]]); await redis([['EXPIRE', ek, 7200], ['EXPIRE', ik, 7200]]);
    if (ne > 3 || ni > 10) throw new HttpError(429, 'Too many tries. Please wait a while and try again.');
    const via = ['email', 'discord', 'code'].includes(body.via) ? body.via : 'email';
    if (via === 'email') await sendSignIn(e, email); else if (via === 'discord') await sendSignIn(e, email, '', 'discord'); else await sendCode(e, email);
    return { ok: true };
  }
  // Option: a six-digit code by email, typed on the same page (no link to open, so it works even where mail apps pre-open links). Ten minutes, five tries, one use.
  const codeKey = email => `cg:cev:code:${crypto.createHash('sha256').update(email).digest('hex').slice(0, 20)}`, codeHash = (c, z) => crypto.createHash('sha256').update(`${c}|${z}`).digest('hex');
  async function sendCode(e, email) {
    const m = await memberByEmail(email).catch(() => null); if (!m || !mail) return false;
    const code = String(crypto.randomInt(100000, 1000000));
    await redis([['SET', codeKey(email), JSON.stringify({ z: m.zwid, h: codeHash(code, m.zwid), ts: now(), tries: 0 }), 'EX', 600]]);
    await mail.sendDirect({ to: email, name: m.name, subject: `${e.title}: your code is ${code}`, body: `Hi {first},\n\nYour code is **${code}**. Type it on the event page. It works once, for 10 minutes.\n\nIf you did not ask for this, ignore it: nothing happens without the code.\n\nTeam CRYO-GEN` }).catch(() => {});
    return true;
  }
  async function verifyCode(body, ip) {
    const email = line(body.email, 160).toLowerCase(), code = String(body.code || '').replace(/\D/g, '').slice(0, 6);
    const hr = new Date(now()).toISOString().slice(0, 13), ik = `cg:cev:codeip:${hashIp(ip)}:${hr}`, [ni] = await redis([['INCR', ik]]); await redis([['EXPIRE', ik, 7200]]);
    if (ni > 30) throw new HttpError(429, 'Too many tries. Please wait a while and try again.');
    const bad = () => new HttpError(400, 'That code is not right, or it has run out. Ask for a new one.');
    const [raw] = await redis([['GET', codeKey(email)]]), r = parse(raw);
    if (!emailOk(email) || code.length !== 6 || !r || now() - r.ts > 600000) throw bad();
    if (r.tries >= 5) { await redis([['DEL', codeKey(email)]]); throw bad(); }
    if (codeHash(code, r.z) !== r.h) { await redis([['SET', codeKey(email), JSON.stringify({ ...r, tries: r.tries + 1 }), 'EX', 600]]); throw bad(); }
    await redis([['DEL', codeKey(email)]]);
    const s = await sessionFor(String(r.z)); if (!s) throw new HttpError(403, 'We could not sign you in. Ask a club volunteer.');
    return { ok: true, token: s.token, name: s.name };
  }
  async function sendSignIn(e, email, extra = '', via = 'email') {
    const m = await memberByEmail(email).catch(() => null); if (!m || !mail) return false;
    const link = `${siteUrl}/e.html?e=${encodeURIComponent(e.id)}&s=email&k=${encodeURIComponent(signLink({ zwid: m.zwid, e: e.id, ts: now(), n: crypto.randomBytes(8).toString('hex') }))}`;
    if (via === 'discord') { await notify(m.zwid, `${e.title}: your one-tap link (works once, for 20 minutes): ${link}`, { kind: 'race' }).catch(() => false); return true; }   // to their linked Discord, not an inbox
    await mail.sendDirect({ to: email, name: m.name, subject: `${e.title}: your one-tap link`, body: `Hi {first},\n\nHere is your one-tap link for **${e.title}**. It works once and for the next 20 minutes.\n\n[Open ${e.title}](${link})\n\n${extra}If you did not ask for this, you can ignore it: nothing happens until the link is opened.\n\nTeam CRYO-GEN` }).catch(() => {});
    return true;
  }
  async function claim(body) {
    const t = readLink(String(body.k || '')), ok = t && !t.k && t.n && /^\d{1,12}$/.test(String(t.zwid)) && Number(t.ts) > 0 && now() - Number(t.ts) < 20 * 60 * 1000 && now() >= Number(t.ts) - 60000;
    if (!ok) throw new HttpError(400, 'That link has expired or was already used. Ask for a new one.');
    const [first] = await redis([['SET', `cg:cev:link:${String(t.n).replace(/[^a-f0-9]/g, '').slice(0, 20)}`, '1', 'NX', 'EX', 1800]]);
    if (first !== 'OK') throw new HttpError(400, 'That link has expired or was already used. Ask for a new one.');
    const s = await sessionFor(String(t.zwid)); if (!s) throw new HttpError(403, 'We could not sign you in. Ask a club volunteer.');
    return { ok: true, token: s.token, name: s.name };
  }
  // The first answer gets a short thank-you with the link back and what happens next. A guest gets it by email (they ticked the box); a member by their usual message.
  async function confirm(e, who, r) {
    if (!r.first || r.rec.status === 'out') return;
    const word = r.rec.status === 'in' ? 'you are in' : r.rec.status === 'wait' ? 'you are on the waiting list (we will tell you if a place opens)' : 'we have you down as a maybe';
    const when = e.start ? ` It is on ${e.start}${e.end && e.end !== e.start ? ' to ' + e.end : ''}.` : '', by = e.deadline && r.rec.status === 'maybe' ? ` Please let us know for sure by ${e.deadline}.` : '';
    try {
      if (who.email && mail) await mail.sendDirect({ to: who.email, name: who.name, subject: `${e.title}: ${word}`, body: `Hi {first},\n\nThanks, ${word} for **${e.title}**.${when}${by}\n\nYou can change your answer any time: [${e.title}](${shareUrl(e.id)})\n\nIf you would like to ride with us all year, the club is friendly and free to look around: [Join Team CRYO-GEN](${siteUrl}/join.html)\n\nTeam CRYO-GEN` });
      else if (who.zwid) await notify(who.zwid, `Thanks, ${word} for ${e.title}.${when}${by} Change it any time: ${shareUrl(e.id)}`, { kind: 'race', key: `cev:conf:${e.id}:${who.zwid}` });
    } catch (x) { /* a failed thank-you never blocks the answer */ }
  }

  // ── Staff: the share kit (a link per channel, words ready to paste, a QR code), and how each channel is doing. ──
  async function kit(req, _b, query = {}) {
    requireRole(req, ['admin', 'mod']); const e = await one(query.id);
    const when = e.start ? (e.end && e.end !== e.start ? `${e.start} to ${e.end}` : e.start) : '';
    const body = ch => [`**${e.title}**${e.audience ? ' (' + e.audience + ')' : ''}`, e.summary, when ? `📅 ${when}` : '', e.deadline ? `⏰ Answer by ${e.deadline}` : '', `👉 One tap to say you are in: ${shareUrl(e.id, ch)}`].filter(Boolean).join('\n');
    const plain = s => s.replace(/\*\*/g, '');
    return { id: e.id, title: e.title, links: Object.fromEntries(['discord', 'facebook', 'whatsapp', 'email', 'qr'].map(c => [c, shareUrl(e.id, c)])),
      texts: { discord: body('discord'), whatsapp: plain(body('whatsapp')), facebook: plain(body('facebook')), email: plain(body('email')) },
      qr: require('./qr').svg(shareUrl(e.id, 'qr'), { size: 240 }) };
  }
  async function stats(req, _b, query = {}) {
    requireRole(req, ['admin', 'mod']); const e = await one(query.id), a = await answers(e.id), rows = [];
    const views = await redis(SRC.map(s => ['GET', VIEW(e.id, s)]));
    SRC.forEach((s, i) => { const v = Number(views[i]) || 0, n = a.filter(x => (x.src || 'other') === s && x.status !== 'out').length; if (v || n) rows.push({ src: s, views: v, answers: n }); });
    return { rows, counts: counts(a), total: a.length };
  }
  // A personal nudge (with their own one-tap link) to members who have not answered yet. Sent through the usual message path, so daily limits and opt-outs apply;
  // each member is nudged once per event, at most 60 at a time, and only when staff press the button.
  async function nudge(req, body) {
    requireRole(req, ['admin', 'mod']); const e = await one(body.id);
    if (!isOpen(e)) throw new HttpError(409, 'Sign-ups are not open, so there is nothing to nudge about.');
    if (body.audience === 'interested') {
      if (!(hub && hub.handles(e.id))) throw new HttpError(400, 'This is only for the regular series.');
      const waitingFor = [];
      for (const a of (await answers(e.id)).filter(x => !x.guest && x.zwid && x.status !== 'out')) { const st = await hub.stateOf({ zwid: a.zwid, name: a.name }, e.id).catch(() => null); if (st && st.open && !st.signedUp) waitingFor.push(a); }
      if (body.preview) return { waiting: waitingFor.length };
      let n = 0; const period = Math.floor(now() / (14 * 864e5));
      for (const a of waitingFor.slice(0, 60)) if (await notify(String(a.zwid), `${e.title}: sign-ups are open! One tap to confirm your place. ${shareUrl(e.id, 'discord')}&t=${evToken(a.zwid)}`, { kind: 'race', key: `cev:open:${e.id}:${period}:${a.zwid}` })) n++;
      return { sent: n, waiting: Math.max(0, waitingFor.length - 60) };
    }
    const { members } = await roster().catch(() => ({})), answered = new Set((await answers(e.id)).map(a => String(a.zwid)));
    const todo = (Array.isArray(members) ? members : []).filter(m => m && m.zwift_id && !answered.has(String(m.zwift_id)));
    if (body.preview) return { waiting: todo.length };
    let sent = 0;
    for (const m of todo.slice(0, 60)) {
      const z = String(m.zwift_id), when = e.start ? ` (${e.start})` : '', by = e.deadline ? ` Answers close ${e.deadline}.` : '';
      if (await notify(z, `${e.title}${when}: are you in? One tap to say.${by} ${shareUrl(e.id, 'discord')}&t=${evToken(z)}`, { kind: 'race', key: `cev:nudge:${e.id}:${z}` })) sent++;
    }
    return { sent, waiting: Math.max(0, todo.length - 60) };
  }
  // Staff: every link in one place, ready to copy.
  async function share(req) {
    requireRole(req, ['admin', 'mod']);
    return { links: [...(await all()).filter(e => e.status !== 'draft').sort(upcomingFirst).map(e => ({ id: e.id, title: e.title, url: shareUrl(e.id) })), ...Object.keys(STANDARD).map(k => ({ id: k, title: STANDARD[k].title, url: shareUrl(k) }))] };
  }

  // ── Comms that keep it in front of people. Once an hour or so (the club's regular tick): a nudge to Maybe answers 3 days and 1 day before the deadline,
  // a "see you tomorrow" to everyone who is in, and, only where staff ticked it, one public LAST CALL 2 days before the deadline. Each goes out once. ──
  async function once(key) { const [ok] = await redis([['SET', `cg:cev:sent:${key}`, '1', 'NX', 'EX', 60 * 86400]]); return !!ok; }
  async function runSchedule(t = now()) {
    const ran = [], day = 864e5;
    for (const e of (await all()).filter(x => x.status === 'open')) {
      const a = await answers(e.id), left = e.deadline ? Math.ceil((Date.parse(e.deadline + 'T23:59:59Z') - t) / day) : null, toStart = e.start ? Math.ceil((Date.parse(e.start + 'T00:00:00Z') - t) / day) : null;
      const send = async (who, subject, text) => {
        try { if (who.guest) { if (mail && who.email) await mail.sendDirect({ to: who.email, name: who.name, subject, body: `Hi {first},\n\n${text}\n\n[${e.title}](${shareUrl(e.id)})\n\nTeam CRYO-GEN` }); } else await notify(who.zwid, `${text} ${shareUrl(e.id)}?t=${evToken(who.zwid)}`, { kind: 'race' }); } catch (x) { /* try again next time */ }
      };
      for (const d of [3, 1]) if (left === d && isOpen(e, t)) for (const m of a.filter(x => x.status === 'maybe')) if (await once(`${e.id}:maybe:${d}:${m.key || m.zwid}`)) { await send(m, `${e.title}: are you in?`, `${e.title} closes for answers in ${d} day${d > 1 ? 's' : ''}. Are you in? One tap to say.`); ran.push(`${e.title}: nudged ${m.name}`); }
      if (toStart === 1) for (const m of a.filter(x => x.status === 'in')) if (await once(`${e.id}:tomorrow:${m.key || m.zwid}`)) { await send(m, `${e.title}: see you tomorrow`, `${e.title} starts tomorrow. See you there!`); ran.push(`${e.title}: reminded ${m.name}`); }
      const over = e.end ? t - Date.parse(e.end + 'T23:59:59Z') : -1;
      if (over > 0 && over < 2 * day) for (const m of a.filter(x => x.status === 'in')) if (await once(`${e.id}:thanks:${m.key || m.zwid}`)) { await send(m, `${e.title}: thank you`, `Thank you for taking part in ${e.title}.${m.guest ? ' If you would like to ride with us regularly, you are always welcome to join the club.' : ' See you on the next one!'}`); ran.push(`${e.title}: thanked ${m.name}`); }
      if (e.autoLastCall && left === 2 && await once(`${e.id}:lastcall`)) {
        const lines = [`⏰ **LAST CALL** ⏰`, `**${e.title}**${e.audience ? ' (' + e.audience + ')' : ''}${e.start ? ` – ${e.start}${e.end && e.end !== e.start ? ' to ' + e.end : ''}` : ''}`, e.summary, `Say you are in (one tap): ${shareUrl(e.id)}`, e.deadline ? `Answers close on ${e.deadline}.` : ''].filter(Boolean);
        await discord('public', { content: lines.join('\n').slice(0, 1900), allowed_mentions: { parse: [] } }).catch(() => {}); ran.push(`${e.title}: last call posted`);
      }
    }
    return ran;
  }

  const routes = {
    'GET /api/cevents': req => list(req),
    'GET /api/cevents/who': who,
    'POST /api/cevents/save': save,
    'POST /api/cevents/delete': remove,
    'POST /api/cevents/signup': signup,
    'POST /api/cevents/remove-answer': removeAnswer,
    'POST /api/cevents/ai-draft': draft,
    'POST /api/cevents/duplicate': duplicate,
    'POST /api/cevents/ai-message': message,
    'POST /api/cevents/post': post,
    'GET /api/cevents/share': share,
    'GET /api/cevents/kit': kit,
    'GET /api/cevents/stats': stats,
    'POST /api/cevents/nudge': nudge,
  };
  // How many practice races (events staff marked "practice") this rider said In to that are now over. Feeds the Race Ready path.
  async function practiceCounts() {
    const today = new Date(now()).toISOString().slice(0, 10), out = new Map();
    for (const e of await all()) if (e.practice && e.status !== 'draft' && (e.end || e.start) && (e.end || e.start) < today) for (const a of await answers(e.id)) if (a.status === 'in' && a.zwid) out.set(a.zwid, (out.get(a.zwid) || 0) + 1);
    return out;
  }
  const practiceDone = async zwid => (await practiceCounts()).get(String(zwid)) || 0;
  return { routes, practiceDone, practiceCounts, clean, isOpen, list, ics, publicView, publicAnswer, signIn, claim, verifyCode, runSchedule };
};
