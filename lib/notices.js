'use strict';
// Club notices (the Slack / Teams pinned-announcement idea): staff post a short notice on Home (optionally urgent, with a link and an end date);
// each member taps "Got it" to clear it from their own Home, and staff see how many have. Hash cg:notices (id -> notice), hash cg:noticeacks ("<id>|<zwid>" -> time).
const NOTICES = 'cg:notices', ACKS = 'cg:noticeacks';
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const day = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
const line = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

module.exports = function createNotices({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, now = () => Date.now() }) {
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  const staffOf = req => ['admin', 'mod'].includes(roleFromRequest(req));
  const safeLink = u => /^https:\/\/[^\s<>"']+$/.test(String(u || '')) ? String(u) : '';
  return {
    'GET /api/notices': async req => {
      const m = memberFromRequest(req), staff = staffOf(req); if (!m && !staff) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const today = day(now()), [notices, acks] = await redis([['HGETALL', NOTICES], ['HGETALL', ACKS]]);
      const ackList = pairs(acks).map(([f]) => f), count = id => ackList.filter(f => f.startsWith(id + '|')).length, mine = id => !!m && ackList.includes(`${id}|${m.zwid}`);
      const list = pairs(notices).map(([, v]) => parse(v)).filter(n => n && (!n.until || n.until >= today)).sort((a, b) => (b.urgent - a.urgent) || b.at.localeCompare(a.at));
      return { notices: list.filter(n => staff || !mine(n.id)).map(n => ({ id: n.id, title: n.title, text: n.text, link: n.link, urgent: !!n.urgent, until: n.until, at: n.at, ...(staff ? { acks: count(n.id) } : {}) })) };
    },
    'POST /api/notices': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      const title = line(body.title, 80), text = line(body.text, 600); if (title.length < 3) throw new HttpError(400, 'Please give the notice a title.');
      const until = /^\d{4}-\d{2}-\d{2}$/.test(String(body.until || '')) ? String(body.until) : '';
      if (until && until < day(now())) throw new HttpError(400, 'The end date is in the past.');
      if (body.link && !safeLink(body.link)) throw new HttpError(400, 'A link must start with https://');
      const id = 'n' + now().toString(36) + Math.random().toString(36).slice(2, 6);
      await redis([['HSET', NOTICES, id, JSON.stringify({ id, title, text, link: safeLink(body.link), urgent: body.urgent === true, until, at: new Date(now()).toISOString() })]]);
      return { ok: true, id };
    },
    'POST /api/notices/ack': async (req, body) => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const id = String(body.id || ''), [raw] = await redis([['HGET', NOTICES, id]]); if (!parse(raw)) throw new HttpError(404, 'That notice is not there.');
      await redis([['HSET', ACKS, `${id}|${m.zwid}`, new Date(now()).toISOString()]]); return { ok: true };
    },
    'POST /api/notices/remove': async (req, body) => {
      requireRole(req, ['admin', 'mod']); const id = String(body.id || '');
      const [flat] = await redis([['HKEYS', ACKS]]); const mine = (flat || []).filter(f => f.startsWith(id + '|'));
      await redis([['HDEL', NOTICES, id], ...(mine.length ? [['HDEL', ACKS, ...mine]] : [])]); return { ok: true };
    },
  };
};
