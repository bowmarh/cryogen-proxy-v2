'use strict';
// After a ride: riders give a one-tap rating (and an optional note); staff see the averages and the notes WITHOUT names, so people can be honest.
// On the day: a short checklist for the ride leader (kept per ride). Nothing here messages anyone.
module.exports = function createRideDay({ redis, HttpError, requireRole, memberFromRequest, ridesKey, now = () => Date.now() }) {
  const FB = id => `cg:ridefb:${id}`, CL = 'cg:ridechecklist';
  const ITEMS = ['Route and start time posted', 'Leader and sweeper confirmed', 'Pace and category announced', 'Discord voice channel ready', 'Results or thanks posted afterwards'];
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const day = ms => new Date(ms).toISOString().slice(0, 10);
  const text = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  async function rides() {
    const [raw] = await redis([['HGETALL', ridesKey]]), out = [];
    for (let i = 0; i < (raw || []).length; i += 2) { const r = parse(raw[i + 1]); if (r && r.id && /^\d{4}-\d{2}-\d{2}/.test(String(r.date))) out.push({ id: String(r.id), title: text(r.title, 80) || 'Club ride', date: String(r.date).slice(0, 10) }); }
    return out;
  }
  const member = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  const recent = list => { const t = day(now()), from = day(now() - 7 * 864e5); return list.filter(r => r.date <= t && r.date >= from); };

  const routes = {
    'GET /api/me/ride-feedback': async req => {
      const m = member(req), list = recent(await rides()).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
      const mine = await redis(list.map(r => ['HGET', FB(r.id), m.zwid]));
      return { rides: list.filter((r, i) => !mine[i]) };
    },
    'POST /api/me/ride-feedback': async (req, body) => {
      const m = member(req), score = Number(body.score);
      if (![1, 2, 3].includes(score)) throw new HttpError(400, 'Pick one of the three faces.');
      const ride = recent(await rides()).find(r => r.id === String(body.rideId || ''));
      if (!ride) throw new HttpError(404, 'That ride is not open for feedback.');
      await redis([['HSET', FB(ride.id), m.zwid, JSON.stringify({ score, note: text(body.note, 200), at: day(now()) })], ['EXPIRE', FB(ride.id), 90 * 86400]]);
      return { ok: true };
    },
    'GET /api/community/ridefeedback': async req => {
      requireRole(req, ['admin', 'mod']);
      const list = (await rides()).filter(r => r.date <= day(now())).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12), out = [];
      const raws = await redis(list.map(r => ['HGETALL', FB(r.id)]));
      list.forEach((r, i) => {
        const vals = []; for (let k = 0; k < (raws[i] || []).length; k += 2) { const v = parse(raws[i][k + 1]); if (v) vals.push(v); }
        if (vals.length) out.push({ ...r, count: vals.length, avg: Math.round(vals.reduce((a, v) => a + v.score, 0) / vals.length * 10) / 10, notes: vals.map(v => v.note).filter(Boolean) });   // no names
      });
      return { rides: out };
    },
    'GET /api/community/checklist': async req => {
      requireRole(req, ['admin', 'mod']);
      const t = day(now()), upcoming = (await rides()).filter(r => r.date >= t).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5);
      const done = await redis(upcoming.map(r => ['HGET', CL, r.id]));
      return { items: ITEMS, rides: upcoming.map((r, i) => ({ ...r, done: (parse(done[i]) || []).filter(n => n >= 0 && n < ITEMS.length) })) };
    },
    'POST /api/community/checklist': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      const item = Number(body.item), id = String(body.rideId || '');
      if (!Number.isInteger(item) || item < 0 || item >= ITEMS.length) throw new HttpError(400, 'That is not a checklist item.');
      if (!(await rides()).some(r => r.id === id)) throw new HttpError(404, 'That ride was not found.');
      const cur = new Set(parse((await redis([['HGET', CL, id]]))[0]) || []);
      if (body.done === false) cur.delete(item); else cur.add(item);
      await redis([['HSET', CL, id, JSON.stringify([...cur].sort())]]);
      return { done: [...cur].sort() };
    },
  };
  return { routes, ITEMS };
};
