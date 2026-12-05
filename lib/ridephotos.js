'use strict';
// Ride photos: after a social ride, a rider who was going can add ONE photo and a short caption to it (replace it any time), from the ride's day until
// 30 days after. Any signed-in member can see them. The browser shrinks the picture first; the server only accepts a small JPEG/PNG/WebP data address.
// Staff can remove any. Stored in one hash, field "<ride id>|<zwid>". Nothing is messaged out.
const ridecap = require('./ridecap');
const KEY = 'cg:ridephotos', WINDOW_DAYS = 30, MAX_IMG = 220000, DAY = 86400000;
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
const day = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
const age = (date, today) => Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / DAY);

module.exports = function createRidePhotos({ redis, HttpError, requireRole, memberFromRequest, loadState, now = () => Date.now() }) {
  const signedIn = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  const all = async () => { const [flat] = await redis([['HGETALL', KEY]]); const out = []; for (let i = 0; i < (flat || []).length; i += 2) { const v = parse(flat[i + 1]); if (v) out.push({ field: flat[i], ...v }); } return out; };
  const rideOf = async id => { const r = ((await loadState()).rides || []).find(x => x.id === String(id || '')); if (!r) throw new HttpError(404, 'That ride was not found.'); return r; };
  return {
    // Photos of rides from the last 30 days (newest first), plus which rides the member can add one to. The photo itself is included, so a page needs one call.
    'GET /api/rides/photos': async req => {
      const m = signedIn(req), today = day(now()), state = await loadState(), rides = (state.rides || []).filter(r => r.date <= today && age(r.date, today) <= WINDOW_DAYS);
      const byId = Object.fromEntries(rides.map(r => [r.id, r])), mine = String(m.zwid);
      const photos = (await all()).filter(p => byId[p.field.split('|')[0]]).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 40)
        .map(p => { const id = p.field.split('|')[0]; return { id: p.field, ride: id, title: byId[id].title, date: byId[id].date, name: p.name, caption: p.caption, img: p.img, mine: p.field.endsWith('|' + mine) }; });
      const canAdd = rides.filter(r => ridecap.split(state.rsvps[r.id], ridecap.maxOf(r)).going.some(x => norm(x.name) === norm(m.name))).map(r => ({ id: r.id, title: r.title, date: r.date }));
      return { photos, canAdd };
    },
    'POST /api/rides/photos': async (req, body) => {
      const m = signedIn(req), today = day(now()), ride = await rideOf(body.rideId), state = await loadState();
      if (ride.date > today) throw new HttpError(400, 'Photos open once the ride has started.');
      if (age(ride.date, today) > WINDOW_DAYS) throw new HttpError(400, `Photos close ${WINDOW_DAYS} days after the ride.`);
      if (!ridecap.split(state.rsvps[ride.id], ridecap.maxOf(ride)).going.some(x => norm(x.name) === norm(m.name))) throw new HttpError(403, 'You can only add a photo to a ride you were going on.');
      const img = String(body.img || '');
      if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(img)) throw new HttpError(400, 'Please choose a photo (JPEG, PNG or WebP).');
      if (img.length > MAX_IMG) throw new HttpError(413, 'That photo is too big. Try a smaller one.');
      const caption = String(body.caption || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      await redis([['HSET', KEY, `${ride.id}|${m.zwid}`, JSON.stringify({ name: m.name, caption, img, at: new Date(now()).toISOString() })]]);
      return { ok: true };
    },
    // A rider removes their own; staff can remove any (field "<ride id>|<zwid>").
    'POST /api/rides/photos/remove': async (req, body) => {
      const field = String(body.id || '');
      if (!/^[\w-]{1,40}\|\d{1,12}$/.test(field)) throw new HttpError(400, 'Which photo?');
      const m = memberFromRequest(req);
      if (!(m && field.endsWith('|' + String(m.zwid)))) requireRole(req, ['admin', 'mod']);
      await redis([['HDEL', KEY, field]]); return { ok: true };
    },
  };
};
