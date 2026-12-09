'use strict';
// Ride ideas board (the Canny / Reddit upvote idea): members suggest a ride ("Sunday hills loop") and upvote others; staff mark ideas Planned or remove them.
// Hash cg:rideideas (id -> idea), hash cg:rideideavotes ("<id>|<zwid>" -> time). One idea per member per day, 5 open ideas each at most.
const IDEAS = 'cg:rideideas', VOTES = 'cg:rideideavotes';
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const line = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
module.exports = function createRideIdeas({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, now = () => Date.now() }) {
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  const staffOf = req => ['admin', 'mod'].includes(roleFromRequest(req));
  return {
    'GET /api/rideideas': async req => {
      const m = memberFromRequest(req); if (!m && !staffOf(req)) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const [ideas, votes] = await redis([['HGETALL', IDEAS], ['HGETALL', VOTES]]); const v = pairs(votes).map(([f]) => f);
      const list = pairs(ideas).map(([, x]) => parse(x)).filter(Boolean).map(i => ({ id: i.id, text: i.text, by: i.by, planned: !!i.planned, votes: v.filter(f => f.startsWith(i.id + '|')).length, mine: !!m && v.includes(`${i.id}|${m.zwid}`), own: !!m && i.zwid === m.zwid, at: i.at }));
      return { ideas: list.sort((a, b) => (a.planned - b.planned) || b.votes - a.votes || b.at.localeCompare(a.at)).slice(0, 30) };
    },
    'POST /api/rideideas': async (req, body) => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const text = line(body.text, 120); if (text.length < 5) throw new HttpError(400, 'Describe the ride idea in a few words.');
      const [ideas] = await redis([['HGETALL', IDEAS]]), all = pairs(ideas).map(([, x]) => parse(x)).filter(Boolean);
      if (all.filter(i => i.zwid === m.zwid && !i.planned).length >= 5) throw new HttpError(400, 'You already have 5 ideas waiting. Let the club vote on those first.');
      if (all.some(i => i.text.toLowerCase() === text.toLowerCase())) throw new HttpError(400, 'Someone has already suggested that one: give it a vote instead.');
      const id = 'i' + now().toString(36) + Math.random().toString(36).slice(2, 5);
      await redis([['HSET', IDEAS, id, JSON.stringify({ id, text, by: line(m.name, 40), zwid: m.zwid, at: new Date(now()).toISOString() })], ['HSET', VOTES, `${id}|${m.zwid}`, new Date(now()).toISOString()]]); return { ok: true, id };
    },
    'POST /api/rideideas/vote': async (req, body) => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const id = String(body.id || ''), [raw] = await redis([['HGET', IDEAS, id]]); if (!parse(raw)) throw new HttpError(404, 'That idea is not there.');
      const f = `${id}|${m.zwid}`, [had] = await redis([['HGET', VOTES, f]]);
      await redis([had ? ['HDEL', VOTES, f] : ['HSET', VOTES, f, new Date(now()).toISOString()]]); return { ok: true, voted: !had };
    },
    'POST /api/rideideas/plan': async (req, body) => {
      requireRole(req, ['admin', 'mod']); const id = String(body.id || ''), [raw] = await redis([['HGET', IDEAS, id]]), i = parse(raw); if (!i) throw new HttpError(404, 'That idea is not there.');
      i.planned = body.planned !== false; await redis([['HSET', IDEAS, id, JSON.stringify(i)]]); return { ok: true };
    },
    'POST /api/rideideas/remove': async (req, body) => {
      const m = memberFromRequest(req), id = String(body.id || ''), [raw] = await redis([['HGET', IDEAS, id]]), i = parse(raw); if (!i) throw new HttpError(404, 'That idea is not there.');
      if (!staffOf(req) && !(m && m.zwid === i.zwid)) throw new HttpError(401, 'Only the person who suggested it, or staff, can remove it.');
      const [flat] = await redis([['HKEYS', VOTES]]), mine = (flat || []).filter(f => f.startsWith(id + '|'));
      await redis([['HDEL', IDEAS, id], ...(mine.length ? [['HDEL', VOTES, ...mine]] : [])]); return { ok: true };
    },
  };
};
