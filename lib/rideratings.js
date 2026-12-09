'use strict';
// Ride ratings (the Uber / Airbnb "how was it?" idea): after a ride, each rider who signed up taps 1-5 stars and may add a line; staff see the average per ride.
// Reads rides (cg:rides) and sign-ups (cg:rsvps, with cg:rsvp:zwid for who signed up). Ratings live in hash cg:rideratings ("<rideId>|<zwid>" -> {stars, note, at}).
const RIDES = 'cg:rides', RSVPS = 'cg:rsvps', RSVPZ = 'cg:rsvp:zwid', RATINGS = 'cg:rideratings';
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const day = ms => new Date(ms).toISOString().slice(0, 10);
module.exports = function createRideRatings({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, now = () => Date.now() }) {
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  const staffOf = req => ['admin', 'mod'].includes(roleFromRequest(req));
  const ridesOf = async () => pairs((await redis([['HGETALL', RIDES]]))[0]).map(([, v]) => parse(v)).filter(Boolean);
  const joined = (r, m, rsvps, zmap) => pairs(rsvps).some(([f, v]) => f.startsWith(r.id + '|') && (zmap.get(f) === m.zwid || (parse(v) || {}).name && String(parse(v).name).toLowerCase() === String(m.name || '').toLowerCase()));
  return {
    'GET /api/rides/ratings': async req => {
      const m = memberFromRequest(req), staff = staffOf(req); if (!m && !staff) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const today = day(now()), from = day(now() - 14 * 864e5);
      const [rsvps, zs, ratings] = await redis([['HGETALL', RSVPS], ['HGETALL', RSVPZ], ['HGETALL', RATINGS]]);
      const zmap = new Map(pairs(zs)), all = pairs(ratings).map(([f, v]) => ({ f, ...parse(v) })).filter(x => x.stars);
      const past = (await ridesOf()).filter(r => r.date <= today && r.date >= (staff ? day(now() - 60 * 864e5) : from)).sort((a, b) => b.date.localeCompare(a.date));
      const of = r => all.filter(x => x.f.startsWith(r.id + '|'));
      const avg = list => list.length ? Math.round(list.reduce((n, x) => n + x.stars, 0) / list.length * 10) / 10 : null;
      if (staff) return { rides: past.map(r => { const l = of(r); return { id: r.id, title: r.title, date: r.date, count: l.length, avg: avg(l), notes: l.filter(x => x.note).map(x => x.note).slice(0, 5) }; }).filter(r => r.count) };
      return { rides: past.filter(r => joined(r, m, rsvps, zmap)).map(r => { const mine = all.find(x => x.f === `${r.id}|${m.zwid}`); return { id: r.id, title: r.title, date: r.date, stars: mine ? mine.stars : 0, note: mine ? mine.note : '' }; }) };
    },
    'POST /api/rides/ratings': async (req, body) => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const stars = Number(body.stars); if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new HttpError(400, 'Choose 1 to 5 stars.');
      const ride = (await ridesOf()).find(r => r.id === String(body.rideId || '')); if (!ride) throw new HttpError(404, 'That ride is not there.');
      if (ride.date > day(now())) throw new HttpError(400, 'You can rate a ride once it has happened.');
      const [rsvps, zs] = await redis([['HGETALL', RSVPS], ['HGETALL', RSVPZ]]);
      if (!joined(ride, m, rsvps, new Map(pairs(zs)))) throw new HttpError(403, 'Only riders who signed up can rate this ride.');
      const note = String(body.note || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      await redis([['HSET', RATINGS, `${ride.id}|${m.zwid}`, JSON.stringify({ stars, note, at: new Date(now()).toISOString() })]]); return { ok: true };
    },
  };
};
