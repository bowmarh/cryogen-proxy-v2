'use strict';
// Ride check-in (the Meetup / Eventbrite "I'm here" idea): from 30 minutes before a social ride until 3 hours after it starts, a rider who signed up taps "I'm here".
// Staff see who turned up against who signed up. Hash cg:ridecheckins ("<rideId>|<zwid>" -> {name, at}). Ride time is UTC "HH:MM" on the ride's date.
const RIDES = 'cg:rides', RSVPS = 'cg:rsvps', RSVPZ = 'cg:rsvp:zwid', CHK = 'cg:ridecheckins', PULSE = 'cg:ridepulse';   // PULSE: "<rideId>|<zwid>" -> {score 1-3, note}
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
module.exports = function createRideCheckin({ redis, HttpError, requireRole, memberFromRequest, now = () => Date.now() }) {
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  const startMs = r => Date.parse(`${r.date}T${/^\d{2}:\d{2}$/.test(r.time || '') ? r.time : '12:00'}:00Z`);
  const open = r => { const t = now(), s = startMs(r); return t >= s - 30 * 60000 && t <= s + 3 * 3600000; };
  const joined = (r, m, rsvps, zmap) => pairs(rsvps).some(([f, v]) => f.startsWith(r.id + '|') && (zmap.get(f) === m.zwid || (parse(v) || {}).name && String(parse(v).name).toLowerCase() === String(m.name || '').toLowerCase()));
  const load = async () => { const [rides, rsvps, zs, chk, pul] = await redis([['HGETALL', RIDES], ['HGETALL', RSVPS], ['HGETALL', RSVPZ], ['HGETALL', CHK], ['HGETALL', PULSE]]); return { rides: pairs(rides).map(([, v]) => parse(v)).filter(r => r && r.id && r.date), rsvps, zmap: new Map(pairs(zs)), chk: pairs(chk), pul: pairs(pul) }; };
  return {
    'GET /api/me/checkin': async req => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const d = await load();
      return { rides: d.rides.filter(r => open(r) && joined(r, m, d.rsvps, d.zmap)).map(r => ({ id: r.id, title: r.title, date: r.date, time: r.time, here: d.chk.some(([f]) => f === `${r.id}|${m.zwid}`) })),
        // "How was it?": one tap, only for rides you checked in to, from 3 hours after the start until 2 days later.
        rate: d.rides.filter(r => now() > startMs(r) + 3 * 3600000 && now() < startMs(r) + 2 * 864e5 && d.chk.some(([f]) => f === `${r.id}|${m.zwid}`) && !d.pul.some(([f]) => f === `${r.id}|${m.zwid}`)).map(r => ({ id: r.id, title: r.title, date: r.date })) };
    },
    'POST /api/me/checkin': async (req, body) => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const d = await load(), ride = d.rides.find(r => r.id === String(body.rideId || '')); if (!ride) throw new HttpError(404, 'That ride is not there.');
      if (!open(ride)) throw new HttpError(400, 'Check-in opens 30 minutes before the ride and closes 3 hours after it starts.');
      if (!joined(ride, m, d.rsvps, d.zmap)) throw new HttpError(403, 'Sign up for the ride first, then check in.');
      await redis([['HSETNX', CHK, `${ride.id}|${m.zwid}`, JSON.stringify({ name: String(m.name || '').slice(0, 40), at: new Date(now()).toISOString() })]]); return { ok: true };
    },
    'POST /api/me/ridepulse': async (req, body) => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const score = Number(body.score); if (![1, 2, 3].includes(score)) throw new HttpError(400, 'Pick one of the three faces.');
      const d = await load(), ride = d.rides.find(r => r.id === String(body.rideId || '')); if (!ride) throw new HttpError(404, 'That ride is not there.');
      if (!d.chk.some(([f]) => f === `${ride.id}|${m.zwid}`)) throw new HttpError(403, 'Only riders who checked in can say how it went.');
      const note = String(body.note || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, 200);
      await redis([['HSETNX', PULSE, `${ride.id}|${m.zwid}`, JSON.stringify({ score, note, at: new Date(now()).toISOString() })]]); return { ok: true };
    },
    'GET /api/rides/checkins': async req => {
      requireRole(req, ['admin', 'mod']); const d = await load(), until = new Date(now() + 30 * 60000).toISOString().slice(0, 10), from = new Date(now() - 14 * 864e5).toISOString().slice(0, 10);
      // Check-in opens 30 minutes before a ride starts, so a ride starting just after midnight is already open to members before midnight; the staff list must reach that far ahead too.
      return { rides: d.rides.filter(r => r.date <= until && r.date >= from).sort((a, b) => b.date.localeCompare(a.date)).map(r => {
        const here = d.chk.filter(([f]) => f.startsWith(r.id + '|')).map(([, v]) => (parse(v) || {}).name).filter(Boolean), signed = pairs(d.rsvps).filter(([f]) => f.startsWith(r.id + '|')).length;
        const pu = d.pul.filter(([f]) => f.startsWith(r.id + '|')).map(([, v]) => parse(v)).filter(Boolean);
        return { id: r.id, title: r.title, date: r.date, signed, here, pulse: pu.length ? { n: pu.length, avg: Math.round(pu.reduce((a, x) => a + x.score, 0) / pu.length * 10) / 10, notes: pu.filter(x => x.note && x.score < 3).map(x => x.note).slice(0, 5) } : null };
      }).filter(r => r.signed || r.here.length) };
    },
  };
};
