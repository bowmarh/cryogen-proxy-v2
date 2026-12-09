'use strict';
// Club polls (the Doodle / Slack poll idea): staff ask a short question with 2 to 6 answers (ride time, route, kit colour...), members vote once
// (or tick several if the poll allows), and everyone sees the totals. Votes are private: members see counts, staff see counts only too.
// A poll closes on its date or when staff close it. Hash cg:polls (id -> poll), hash cg:pollvotes ("<poll id>|<zwid>" -> [option numbers]).
const POLLS = 'cg:polls', VOTES = 'cg:pollvotes', DAY = 86400000;
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const day = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
const line = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

module.exports = function createPolls({ redis, HttpError, requireRole, memberFromRequest, now = () => Date.now() }) {
  const signedIn = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  const isOpen = (p, today) => p.status === 'open' && !(p.closes && p.closes < today);
  const load = async () => { const [polls, votes] = await redis([['HGETALL', POLLS], ['HGETALL', VOTES]]); return { polls: pairs(polls).map(([, v]) => parse(v)).filter(Boolean), votes: pairs(votes).map(([f, v]) => ({ f, v: parse(v) || [] })) }; };
  const tally = (p, votes) => { const t = p.options.map(() => 0); let voters = 0; for (const x of votes) if (x.f.startsWith(p.id + '|')) { voters++; for (const i of x.v) if (t[i] !== undefined) t[i]++; } return { t, voters }; };
  return {
    'GET /api/polls': async req => {
      let m = memberFromRequest(req); if (!m) { requireRole(req, ['admin', 'mod']); m = { zwid: '-' }; }   // staff look without a vote of their own
      const today = day(now()), { polls, votes } = await load();
      const mine = Object.fromEntries(votes.filter(x => x.f.endsWith('|' + m.zwid)).map(x => [x.f.split('|')[0], x.v]));
      const out = polls.filter(p => isOpen(p, today) || Date.parse(p.at) > now() - 14 * DAY).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 12).map(p => {
        const { t, voters } = tally(p, votes);
        return { id: p.id, question: p.question, options: p.options.map((label, i) => ({ label, votes: t[i] })), multi: !!p.multi, closes: p.closes || '', open: isOpen(p, today), voters, you: mine[p.id] || null };
      });
      return { polls: out };
    },
    'POST /api/polls': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      const question = line(body.question, 140); if (question.length < 3) throw new HttpError(400, 'Please type the question.');
      const options = [...new Set((Array.isArray(body.options) ? body.options : []).map(o => line(o, 60)).filter(Boolean))];
      if (options.length < 2 || options.length > 6) throw new HttpError(400, 'Give between 2 and 6 different answers.');
      const closes = /^\d{4}-\d{2}-\d{2}$/.test(String(body.closes || '')) ? String(body.closes) : '';
      if (closes && closes < day(now())) throw new HttpError(400, 'The closing date is in the past.');
      const id = 'p' + now().toString(36) + Math.random().toString(36).slice(2, 6);
      await redis([['HSET', POLLS, id, JSON.stringify({ id, question, options, multi: body.multi === true, closes, status: 'open', at: new Date(now()).toISOString() })]]);
      return { ok: true, id };
    },
    'POST /api/polls/vote': async (req, body) => {
      const m = signedIn(req), id = String(body.id || ''), [raw] = await redis([['HGET', POLLS, id]]), p = parse(raw);
      if (!p) throw new HttpError(404, 'That poll is not there.');
      if (!isOpen(p, day(now()))) throw new HttpError(409, 'That poll has closed.');
      const picks = [...new Set((Array.isArray(body.choices) ? body.choices : []).map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < p.options.length))];
      if (!picks.length) { await redis([['HDEL', VOTES, `${id}|${m.zwid}`]]); return { ok: true, you: null }; }   // no choice = take the vote back
      if (picks.length > 1 && !p.multi) throw new HttpError(400, 'Pick one answer.');
      await redis([['HSET', VOTES, `${id}|${m.zwid}`, JSON.stringify(picks)]]);
      return { ok: true, you: picks };
    },
    'POST /api/polls/close': async (req, body) => {
      requireRole(req, ['admin', 'mod']); const id = String(body.id || ''), [raw] = await redis([['HGET', POLLS, id]]), p = parse(raw);
      if (!p) throw new HttpError(404, 'That poll is not there.');
      await redis([['HSET', POLLS, id, JSON.stringify({ ...p, status: body.reopen === true ? 'open' : 'closed' })]]); return { ok: true };
    },
    'POST /api/polls/remove': async (req, body) => {
      requireRole(req, ['admin', 'mod']); const id = String(body.id || '');
      const [flat] = await redis([['HKEYS', VOTES]]); const mine = (flat || []).filter(f => f.startsWith(id + '|'));
      await redis([['HDEL', POLLS, id], ...(mine.length ? [['HDEL', VOTES, ...mine]] : [])]); return { ok: true };
    },
  };
};
