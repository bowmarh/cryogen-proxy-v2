'use strict';
// Member mentoring (the Bumble BFF / ADPList / Lunchclub idea): experienced members volunteer as mentors, a newer rider asks for one (or picks a mentor),
// the mentor accepts or passes, and an accepted match becomes a normal buddy pair on the community desk, so the existing first-rides checklist,
// the rider's card and the staff view all just work. The mentor is messaged when asked (and reminded once after 3 days); the rider is told when matched. A pass is never announced: it just goes back to the pool.
// Hash cg:mentors (zwid -> volunteer), hash cg:mentorreq (zwid -> request).
const MENTORS = 'cg:mentors', REQS = 'cg:mentorreq', BUDDIES = 'cg:community:buddies';
const TOPICS = ['Getting started', 'Racing (ZRL / TTT)', 'Training and fitness', 'Group rides', 'Bike and Zwift set-up'];
const STEPS = ['hello', 'ride1', 'ride2', 'ride3'];
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const line = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
module.exports = function createMentoring({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, notify = async () => false, siteUrl = '', now = () => Date.now() }) {
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  const staffOf = req => ['admin', 'mod'].includes(roleFromRequest(req));
  const who = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  const topicsOf = v => [...new Set((Array.isArray(v) ? v : []).map(String).filter(t => TOPICS.includes(t)))];
  async function load() {
    const [m, r, b] = await redis([['HGETALL', MENTORS], ['HGETALL', REQS], ['HGETALL', BUDDIES]]);
    const mentors = pairs(m).map(([, v]) => parse(v)).filter(Boolean), reqs = pairs(r).map(([, v]) => parse(v)).filter(Boolean);
    const every = pairs(b).map(([, v]) => parse(v)).filter(x => x && x.newcomer && x.buddy), finished = x => STEPS.every(s => x.steps && x.steps[s]);
    const active = every.filter(x => !finished(x)), done = every.filter(finished);
    const load = z => active.filter(p => p.buddy.zwid === z).length;
    return { mentors, reqs, active, done, load };
  }
  const room = (mentor, st) => Math.max(0, mentor.max - st.load(mentor.zwid));
  async function pair(mentee, mentor, st) {
    if (st.active.some(p => p.newcomer.zwid === mentee.zwid)) throw new HttpError(409, `${mentee.name} already has a buddy.`);
    if (room(mentor, st) < 1) throw new HttpError(409, `${mentor.name} is looking after as many riders as they offered to.`);
    const id = `${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    await redis([['HSET', BUDDIES, id, JSON.stringify({ id, newcomer: { zwid: mentee.zwid, name: mentee.name }, buddy: { zwid: mentor.zwid, name: mentor.name }, note: 'Matched through mentoring', steps: {}, at: new Date(now()).toISOString().slice(0, 10), by: 'self' })], ['HDEL', REQS, mentee.zwid]]);
  }
  const overlap = (a, b) => a.topics.filter(t => b.topics.includes(t)).length;
  const tell = (zwid, text, key) => Promise.resolve().then(() => notify(zwid, text, { kind: 'mentoring', key })).catch(() => false);
  // Once a day: a request sent to one mentor that has sat for 3 days gets a single gentle reminder to that mentor (deduped by key).
  async function runSchedule(t = now()) {
    const st = await load();
    for (const r of st.reqs) if (r.to && t - Date.parse(r.at) > 3 * 86400000 && !st.active.some(p => p.newcomer.zwid === r.zwid)) await tell(r.to, `⏰ Reminder: ${line(r.name, 40)} asked you to mentor them a few days ago. Home → Mentoring has a yes or pass button. ${siteUrl}`, `mrem:${r.zwid}:${r.to}`);
    return [];
  }
  const routes = {
    'GET /api/mentoring': async req => {
      const m = memberFromRequest(req), staff = staffOf(req); if (!m && !staff) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const st = await load(), z = m && m.zwid;
      const mentors = st.mentors.filter(x => !x.paused).map(x => ({ zwid: x.zwid, name: x.name, about: x.about, topics: x.topics, room: room(x, st) }));
      const out = { topics: TOPICS, mentors: mentors.filter(x => x.room > 0).sort((a, b) => b.room - a.room || a.name.localeCompare(b.name)) };
      if (z) {
        const mine = st.mentors.find(x => x.zwid === z), req1 = st.reqs.find(x => x.zwid === z);
        out.me = {
          mentor: mine ? { about: mine.about, topics: mine.topics, max: mine.max, paused: !!mine.paused, room: room(mine, st) } : null,
          request: req1 ? { wants: req1.wants, topics: req1.topics, to: req1.to ? (st.mentors.find(x => x.zwid === req1.to) || {}).name || '' : '', at: req1.at } : null,
          buddy: (st.active.find(p => p.newcomer.zwid === z) || {}).buddy || null,
          helped: st.done.filter(p => p.buddy.zwid === z).length,
          mentees: st.active.filter(p => p.buddy.zwid === z).map(p => p.newcomer),
          incoming: st.reqs.filter(x => x.to === z).map(x => ({ zwid: x.zwid, name: x.name, wants: x.wants, topics: x.topics })),
        };
      }
      if (staff) out.staff = { open: st.reqs.map(x => ({ ...x, suggest: st.mentors.filter(y => !y.paused && room(y, st) > 0 && y.zwid !== x.zwid).sort((a, b) => overlap(b, x) - overlap(a, x)).slice(0, 3).map(y => ({ zwid: y.zwid, name: y.name, shared: overlap(y, x) })) })), mentors: st.mentors.map(x => ({ zwid: x.zwid, name: x.name, topics: x.topics, max: x.max, load: st.load(x.zwid), paused: !!x.paused })) };
      return out;
    },
    'POST /api/mentoring/volunteer': async (req, body) => {
      const m = who(req), about = line(body.about, 200), topics = topicsOf(body.topics), max = Math.max(1, Math.min(3, Math.round(Number(body.max) || 1)));
      if (about.length < 10) throw new HttpError(400, 'Tell newer riders a little about yourself and how you can help (a sentence or two).');
      if (!topics.length) throw new HttpError(400, 'Choose at least one thing you can help with.');
      const [old] = await redis([['HGET', MENTORS, m.zwid]]), prev = parse(old) || {};
      await redis([['HSET', MENTORS, m.zwid, JSON.stringify({ zwid: m.zwid, name: line(m.name, 40), about, topics, max, paused: body.paused === true, at: prev.at || new Date(now()).toISOString() })]]); return { ok: true };
    },
    'POST /api/mentoring/withdraw': async req => { const m = who(req); await redis([['HDEL', MENTORS, m.zwid]]); return { ok: true }; },
    'POST /api/mentoring/request': async (req, body) => {
      const m = who(req), wants = line(body.wants, 200), topics = topicsOf(body.topics), st = await load(), to = String(body.to || '');
      if (st.active.some(p => p.newcomer.zwid === m.zwid)) throw new HttpError(409, 'You already have a club buddy.');
      if (wants.length < 5 && !topics.length) throw new HttpError(400, 'Say what you would like help with, or pick a topic.');
      if (to) { const t = st.mentors.find(x => x.zwid === to && !x.paused); if (!t || room(t, st) < 1) throw new HttpError(409, 'That mentor is not available right now. Pick another, or leave it open and staff will match you.'); if (to === m.zwid) throw new HttpError(400, 'You cannot be your own mentor.'); }
      await redis([['HSET', REQS, m.zwid, JSON.stringify({ zwid: m.zwid, name: line(m.name, 40), wants, topics, to, at: new Date(now()).toISOString() })]]);
      if (to) tell(to, `🧭 ${line(m.name, 40)} would like you as a mentor${wants ? `: "${wants}"` : ''}. One tap on Home → Mentoring to say yes or pass. ${siteUrl}`, `mreq:${m.zwid}:${to}`);
      return { ok: true };
    },
    'POST /api/mentoring/request/cancel': async req => { const m = who(req); await redis([['HDEL', REQS, m.zwid]]); return { ok: true }; },
    // A mentor takes a request addressed to them (or any open one); staff can match any two people with `mentor`.
    'POST /api/mentoring/accept': async (req, body) => {
      const staff = staffOf(req), st = await load(), mentee = st.reqs.find(x => x.zwid === String(body.mentee || ''));
      if (!mentee) throw new HttpError(404, 'That request is not there any more.');
      let mentor;
      if (staff && body.mentor) { mentor = st.mentors.find(x => x.zwid === String(body.mentor)); if (!mentor) throw new HttpError(404, 'That person is not a volunteer mentor.'); }
      else { const m = who(req); mentor = st.mentors.find(x => x.zwid === m.zwid); if (!mentor) throw new HttpError(403, 'Volunteer as a mentor first.'); if (mentee.to && mentee.to !== m.zwid) throw new HttpError(403, 'That request was sent to another mentor.'); }
      if (mentor.zwid === mentee.zwid) throw new HttpError(400, 'A rider cannot mentor themselves.');
      await pair(mentee, mentor, st);
      tell(mentee.zwid, `🎉 ${line(mentor.name, 40)} is your club mentor! Say hello on Home → Mentoring. ${siteUrl}`, `mok:${mentee.zwid}:${mentor.zwid}`);
      if (staff && body.mentor) tell(mentor.zwid, `🧭 You have been matched with ${line(mentee.name, 40)} as their mentor. See Home → Mentoring. ${siteUrl}`, `mmatch:${mentee.zwid}:${mentor.zwid}`);
      return { ok: true };
    },
    // A mentor passes: the request goes back to the open pool for someone else.
    'POST /api/mentoring/decline': async (req, body) => {
      const m = who(req), [raw] = await redis([['HGET', REQS, String(body.mentee || '')]]), r = parse(raw);
      if (!r || r.to !== m.zwid) throw new HttpError(404, 'There is no request to you from that rider.');
      await redis([['HSET', REQS, r.zwid, JSON.stringify({ ...r, to: '' })]]); return { ok: true };
    },
  };
  // The mentor to suggest to a rider who has no buddy and has not asked yet: one with room, preferring those who help new riders get started or into racing.
  async function suggest(zwid) {
    const st = await load(), z = String(zwid);
    if (st.active.some(p => p.newcomer.zwid === z) || st.reqs.some(x => x.zwid === z)) return null;
    const fit = x => (x.topics.includes('Getting started') ? 2 : 0) + (x.topics.includes('Racing (ZRL / TTT)') ? 2 : 0) + (x.topics.includes('Group rides') ? 1 : 0);
    const m = st.mentors.filter(x => !x.paused && x.zwid !== z && room(x, st) > 0).sort((a, b) => fit(b) - fit(a) || room(b, st) - room(a, st) || a.name.localeCompare(b.name))[0];
    return m ? { zwid: m.zwid, name: m.name, about: m.about, topics: m.topics } : null;
  }
  Object.defineProperty(routes, 'suggest', { value: suggest });
  Object.defineProperty(routes, 'runSchedule', { value: runSchedule });   // not enumerable: it is not a route
  return routes;
};
