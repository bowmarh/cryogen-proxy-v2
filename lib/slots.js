'use strict';
// Book a session (the Calendly / Peloton-class idea): staff publish one-to-one slots ("New-rider chat", "Bike-fit call", "Race-tactics talk");
// a member books one with a tap. One booker per slot (claimed atomically with HSETNX), two upcoming bookings per member, cancel any time.
// Hash cg:slots (id -> slot), hash cg:slotbook (id -> {zwid, name, at}). Members never see who else booked; staff do.
const SLOTS = 'cg:slots', BOOK = 'cg:slotbook', MAX_OPEN = 2, DAY = 86400000;
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const line = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
module.exports = function createSlots({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, now = () => Date.now() }) {
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  const staffOf = req => ['admin', 'mod'].includes(roleFromRequest(req));
  const load = async () => { const [s, b] = await redis([['HGETALL', SLOTS], ['HGETALL', BOOK]]); const book = Object.fromEntries(pairs(b).map(([k, v]) => [k, parse(v)])); return { slots: pairs(s).map(([, v]) => parse(v)).filter(Boolean), book }; };
  const upcoming = (s, t) => Date.parse(s.at) > t;
  return {
    'GET /api/slots': async req => {
      const m = memberFromRequest(req), staff = staffOf(req); if (!m && !staff) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const { slots, book } = await load(), t = now();
      return { slots: slots.filter(s => upcoming(s, t - 30 * 60000)).sort((a, b) => a.at.localeCompare(b.at)).map(s => {
        const b = book[s.id];
        return { id: s.id, title: s.title, at: s.at, mins: s.mins, note: s.note, host: s.host, taken: !!b, mine: !!(m && b && b.zwid === m.zwid), ...(staff && b ? { bookedBy: b.name, bookedZwid: b.zwid } : {}) };
      }) };
    },
    'POST /api/slots': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      const title = line(body.title, 60), at = new Date(body.at), mins = Math.round(Number(body.mins) || 20);
      if (title.length < 3) throw new HttpError(400, 'Give the session a title.');
      if (isNaN(at) || at.getTime() < now()) throw new HttpError(400, 'Pick a date and time in the future.');
      if (at.getTime() > now() + 120 * DAY) throw new HttpError(400, 'Slots can be set up to four months ahead.');
      if (mins < 5 || mins > 240) throw new HttpError(400, 'A session lasts between 5 and 240 minutes.');
      const id = 's' + now().toString(36) + Math.random().toString(36).slice(2, 5);
      await redis([['HSET', SLOTS, id, JSON.stringify({ id, title, at: at.toISOString(), mins, note: line(body.note, 200), host: line(body.host, 40) })]]);
      return { id };
    },
    'POST /api/slots/book': async (req, body) => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const { slots, book } = await load(), s = slots.find(x => x.id === String(body.id || '')), t = now();
      if (!s || !upcoming(s, t)) throw new HttpError(404, 'That session is not available any more.');
      const mine = slots.filter(x => upcoming(x, t) && book[x.id] && book[x.id].zwid === m.zwid);
      if (mine.some(x => x.id === s.id)) return { ok: true, already: true };
      if (mine.length >= MAX_OPEN) throw new HttpError(409, `You already have ${MAX_OPEN} sessions booked. Cancel one to book another.`);
      const [won] = await redis([['HSETNX', BOOK, s.id, JSON.stringify({ zwid: m.zwid, name: line(m.name, 40), at: new Date(t).toISOString() })]]);
      if (!won) throw new HttpError(409, 'Someone just booked that slot. Pick another.');
      return { ok: true };
    },
    'POST /api/slots/cancel': async (req, body) => {
      const m = memberFromRequest(req), id = String(body.id || ''), [raw] = await redis([['HGET', BOOK, id]]), b = parse(raw);
      if (!b) return { ok: true };
      if (!staffOf(req) && !(m && m.zwid === b.zwid)) throw new HttpError(401, 'Only the person who booked, or staff, can cancel.');
      await redis([['HDEL', BOOK, id]]); return { ok: true };
    },
    'POST /api/slots/remove': async (req, body) => {
      requireRole(req, ['admin', 'mod']); const id = String(body.id || '');
      await redis([['HDEL', SLOTS, id], ['HDEL', BOOK, id]]); return { ok: true };
    },
  };
};
