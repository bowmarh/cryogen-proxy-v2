'use strict';
// Monthly ride goal (the Apple rings / Duolingo goal idea): a rider sets how many club rides they want this month and sees a progress ring.
// Counts rides this month they signed up for (cg:rsvps, matched by Zwift ID via cg:rsvp:zwid or by name). Goal kept in hash cg:ridegoal (zwid -> number).
const RIDES = 'cg:rides', RSVPS = 'cg:rsvps', RSVPZ = 'cg:rsvp:zwid', GOAL = 'cg:ridegoal';
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
module.exports = function createRideGoal({ redis, HttpError, memberFromRequest, now = () => Date.now() }) {
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  return {
    'GET /api/me/ridegoal': async req => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const today = new Date(now()).toISOString().slice(0, 10), month = today.slice(0, 7);
      const [rides, rsvps, zs, goal] = await redis([['HGETALL', RIDES], ['HGETALL', RSVPS], ['HGETALL', RSVPZ], ['HGET', GOAL, m.zwid]]);
      const zmap = new Map(pairs(zs)), mine = new Set(pairs(rsvps).filter(([f, v]) => zmap.get(f) === m.zwid || (parse(v) || {}).name && String(parse(v).name).toLowerCase() === String(m.name || '').toLowerCase()).map(([f]) => f.slice(0, f.indexOf('|'))));
      const inMonth = pairs(rides).map(([, v]) => parse(v)).filter(r => r && r.date && r.date.startsWith(month) && mine.has(r.id));
      return { month, goal: Number(goal) || 0, done: inMonth.filter(r => r.date <= today).length, upcoming: inMonth.filter(r => r.date > today).length };
    },
    'POST /api/me/ridegoal': async (req, body) => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const n = Number(body.goal); if (!Number.isInteger(n) || n < 0 || n > 31) throw new HttpError(400, 'Choose a goal from 1 to 31 rides, or 0 to switch it off.');
      await redis([n ? ['HSET', GOAL, m.zwid, String(n)] : ['HDEL', GOAL, m.zwid]]); return { ok: true, goal: n };
    },
  };
};
