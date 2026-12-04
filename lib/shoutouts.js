'use strict';
// Shout-outs (the Strava "kudos" / Slack "thanks" idea): a rider thanks a clubmate in a line or two. Everyone signed in sees the recent ones, and the person thanked sees theirs.
// Limits keep it kind and quiet: 5 a day each, one to the same person per day, no thanking yourself. Staff can remove any. Nothing is messaged out.
module.exports = function createShoutouts({ redis, HttpError, requireRole, memberFromRequest, roster, now = () => Date.now() }) {
  const KEY = 'cg:shoutouts', MAX = 300;
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const text = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const day = () => new Date(now()).toISOString().slice(0, 10);
  const me = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  async function all() { const [raw] = await redis([['HGETALL', KEY]]), out = []; for (let i = 0; i < (raw || []).length; i += 2) { const v = parse(raw[i + 1]); if (v) out.push(v); } return out.sort((a, b) => b.at.localeCompare(a.at)); }
  const pub = ({ id, fromName, toName, msg, at }) => ({ id, fromName, toName, msg, at });

  const routes = {
    'GET /api/me/shoutouts': async req => {
      const m = me(req), list = await all();
      return { recent: list.slice(0, 15).map(pub), mine: list.filter(s => s.to === m.zwid).slice(0, 5).map(pub), leftToday: Math.max(0, 5 - list.filter(s => s.from === m.zwid && s.at.slice(0, 10) === day()).length) };
    },
    'GET /api/me/shoutouts/find': async (req, _b, q = {}) => {
      const m = me(req), term = norm(q.q); if (term.length < 2) return { riders: [] };
      const { members, riders = [] } = await roster().catch(() => ({ riders: [] })), seen = new Map();
      for (const r of riders) seen.set(String(r.riderId), r.name);
      for (const x of Array.isArray(members) ? members : []) if (/^\d+$/.test(String(x.zwift_id)) && String(x.status || '').toLowerCase() !== 'left') seen.set(String(x.zwift_id), x.name || seen.get(String(x.zwift_id)));
      return { riders: [...seen].filter(([z, n]) => z !== m.zwid && norm(n).includes(term)).slice(0, 8).map(([zwid, name]) => ({ zwid, name })) };
    },
    'POST /api/me/shoutouts': async (req, body) => {
      const m = me(req), to = String(body.to || '').replace(/\D/g, ''), msg = text(body.msg, 140);
      if (!to || to === m.zwid) throw new HttpError(400, 'Choose a clubmate to thank (not yourself).');
      if (msg.length < 3) throw new HttpError(400, 'Write a few words of thanks.');
      const { members, riders = [] } = await roster().catch(() => ({ riders: [] })), r = riders.find(x => String(x.riderId) === to), w = (Array.isArray(members) ? members : []).find(x => String(x.zwift_id) === to);
      const toName = text((w && w.name) || (r && r.name), 60); if (!toName) throw new HttpError(404, 'That rider is not in the club.');
      const list = await all(), today = list.filter(s => s.from === m.zwid && s.at.slice(0, 10) === day());
      if (today.length >= 5) throw new HttpError(429, 'That is your five thank-yous for today. Come back tomorrow.');
      if (today.some(s => s.to === to)) throw new HttpError(409, `You have already thanked ${toName} today.`);
      if (list.length >= MAX) { for (const s of list.slice(MAX - 50)) await redis([['HDEL', KEY, s.id]]); }
      const s = { id: `${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, from: m.zwid, fromName: text(m.name, 60), to, toName, msg, at: new Date(now()).toISOString() };
      await redis([['HSET', KEY, s.id, JSON.stringify(s)]]);
      return pub(s);
    },
    'POST /api/community/shoutout/delete': async (req, body) => { requireRole(req, ['admin', 'mod']); await redis([['HDEL', KEY, String(body.id || '')]]); return { ok: true }; },
  };
  return { routes };
};
