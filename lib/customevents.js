'use strict';
// Special events: anything the club runs that is not a weekly series (a stage race entry such as the Tour de Boudicca, a charity ride, a club away day).
// Staff set one up (or paste the announcement and let the AI fill the form in), members answer In / Maybe / Not this time, staff see who and send a reminder
// that the AI drafts for them to read, change and post. Nothing is posted or sent by itself.
//
// Events:   cg:cev:events        hash  id -> event
// Answers:  cg:cev:in:<id>       hash  zwid -> { zwid, name, status: in|maybe|out, note, team, at }
module.exports = function createCustomEvents({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, ai, discord = async () => false, siteUrl = '', now = () => Date.now() }) {
  const EV = 'cg:cev:events', ANS = id => `cg:cev:in:${id}`;
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  const isStaff = req => ['admin', 'mod'].includes(roleFromRequest(req));
  const text = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, '').replace(/[ \t]+$/gm, '').trim().slice(0, n);
  const line = (v, n) => text(v, n).replace(/\s*\n\s*/g, ' ');
  const ymd = v => { const s = String(v || '').slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) ? s : ''; };
  const url = v => { const s = String(v || '').trim(); try { const u = new URL(s); return u.protocol === 'https:' && s.length <= 400 ? u.href : ''; } catch (e) { return ''; } };
  const STATUS = ['draft', 'open', 'closed'], MODES = ['interest', 'team'];

  // One cleaned event from anything staff (or the AI) hands in. Unknown or unsafe parts are dropped, never repaired by guessing.
  function clean(b, old = {}) {
    const links = (Array.isArray(b.links) ? b.links : []).map(l => ({ label: line(l && l.label, 60), url: url(l && l.url) })).filter(l => l.url).slice(0, 6).map(l => ({ label: l.label || 'Link', url: l.url }));
    const start = ymd(b.start), end = ymd(b.end) || start;
    return {
      id: old.id, title: line(b.title, 120), summary: line(b.summary, 400), details: text(b.details, 4000), audience: line(b.audience, 60),
      start, end: end && start && end < start ? start : end, deadline: ymd(b.deadline), links,
      mode: MODES.includes(b.mode) ? b.mode : 'interest', extraQuestion: line(b.extraQuestion, 120),
      capacity: Math.max(0, Math.min(500, Math.round(Number(b.capacity) || 0))), status: STATUS.includes(b.status) ? b.status : (old.status || 'draft'),
    };
  }
  async function all() { const [raw] = await redis([['HGETALL', EV]]); return pairs(raw).map(([, v]) => parse(v)).filter(Boolean); }
  async function one(id) { const [raw] = await redis([['HGET', EV, String(id || '')]]); const e = parse(raw); if (!e) throw new HttpError(404, 'That event is not there.'); return e; }
  async function answers(id) { const [raw] = await redis([['HGETALL', ANS(id)]]); return pairs(raw).map(([, v]) => parse(v)).filter(Boolean); }
  const counts = list => ({ in: list.filter(a => a.status === 'in').length, maybe: list.filter(a => a.status === 'maybe').length });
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
      out.push({ ...e, open: isOpen(e), counts: counts(a), mine: mine ? { status: mine.status, note: mine.note, team: mine.team } : null });
    }
    return { events: out, canManage: staff, ai: !!(ai && ai.enabled && ai.enabled()) };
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
  // A member says In, Maybe or Not this time (and can change their mind until sign-ups close). Nobody answers for anyone else.
  async function signup(req, body) {
    const me = memberFromRequest(req); if (!me) throw new HttpError(401, 'Sign in with your cryogen.team account to answer.');
    const e = await one(body.id); if (e.status === 'draft') throw new HttpError(404, 'That event is not there.');
    if (!isOpen(e)) throw new HttpError(409, 'Sign-ups for this event are closed. Ask the staff if you still want in.');
    const status = ['in', 'maybe', 'out'].includes(body.status) ? body.status : '';
    if (!status) throw new HttpError(400, 'Choose In, Maybe or Not this time.');
    const a = await answers(e.id), had = a.find(x => x.zwid === me.zwid);
    if (status === 'in' && e.capacity > 0 && a.filter(x => x.status === 'in').length >= e.capacity && !(had && had.status === 'in')) throw new HttpError(409, `All ${e.capacity} places are taken. You can say Maybe and the staff will tell you if one opens up.`);
    const rec = { zwid: me.zwid, name: me.name, status, note: line(body.note, 200), team: e.extraQuestion ? line(body.team, 80) : '', at: new Date(now()).toISOString() };
    await redis([['HSET', ANS(e.id), me.zwid, JSON.stringify(rec)]]);
    return { mine: { status: rec.status, note: rec.note, team: rec.team }, counts: counts(await answers(e.id)) };
  }
  async function who(req, _b, query = {}) {
    requireRole(req, ['admin', 'mod']); const e = await one(query.id), a = await answers(e.id);
    const rank = { in: 0, maybe: 1, out: 2 };
    return { event: { id: e.id, title: e.title, extraQuestion: e.extraQuestion }, counts: counts(a), signups: a.sort((x, y) => rank[x.status] - rank[y.status] || x.at.localeCompare(y.at)) };
  }
  async function removeAnswer(req, body) { requireRole(req, ['admin', 'mod']); const e = await one(body.id); await redis([['HDEL', ANS(e.id), String(body.zwid || '')]]); return { ok: true }; }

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
  const KINDS = { announce: 'a friendly announcement that the event is open and how to say In or Maybe', last_call: 'a short LAST CALL reminder: time is running out, say who it is for, give the key dates and links, and ask people to answer as soon as they can', thanks: 'a warm thank-you to everyone who signed up, with what happens next' };
  async function message(req, body) {
    requireRole(req, ['admin', 'mod']);
    const e = await one(body.id), kind = KINDS[body.kind] ? body.kind : 'announce', a = await answers(e.id), c = counts(a);
    if (!(ai && ai.enabled && ai.enabled())) throw new HttpError(503, 'The AI is off. Write the message by hand.');
    const left = e.deadline ? Math.ceil((Date.parse(e.deadline + 'T23:59:59Z') - now()) / 864e5) : null;
    const reply = await ai.complete({
      kind: 'event-message', cap: 40, supporter: true, maxTokens: 900,
      system: `${SYSTEM} Write ${KINDS[kind]} for the club's Discord. UK English, warm and brief, a few fitting emoji, Discord bold with **double stars**, at most 1500 characters. Include the dates, the audience and every link given, and tell people they can answer In, Maybe or Not this time in the club app at ${siteUrl || 'the club app'} (Events & Sign-Up). Do not ping anyone (no @). Do not state numbers or facts that are not given. Reply with the message text only.`,
      user: JSON.stringify({ event: { title: e.title, summary: e.summary, details: e.details, audience: e.audience, start: e.start, end: e.end, deadline: e.deadline, links: e.links, extraQuestion: e.extraQuestion }, signedUpSoFar: c.in, maybe: c.maybe, daysLeftToSignUp: left, note: line(body.note, 300) }),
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

  const routes = {
    'GET /api/cevents': req => list(req),
    'GET /api/cevents/who': who,
    'POST /api/cevents/save': save,
    'POST /api/cevents/delete': remove,
    'POST /api/cevents/signup': signup,
    'POST /api/cevents/remove-answer': removeAnswer,
    'POST /api/cevents/ai-draft': draft,
    'POST /api/cevents/ai-message': message,
    'POST /api/cevents/post': post,
  };
  return { routes, clean, isOpen, list };
};
