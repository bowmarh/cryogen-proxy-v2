'use strict';
// Ride pace match (the Peloton / Strava "right level for you" idea): tells a rider their own steady power per kilo (about 95% of their best 20 minutes)
// so a ride card that lists a pace like "2.5-3.2 w/kg" can say whether it suits them. Only the rider's own figure is returned, never weight or anyone else's.
module.exports = function createPaceMatch({ HttpError, memberFromRequest, fetchRoster }) {
  return {
    'GET /api/me/pace': async req => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      try { const r = ((await fetchRoster()).riders || []).find(x => String(x.riderId) === String(m.zwid)), w = r && r.power && Number(r.power.wkg1200);
        return { wkg: w > 0 ? Math.round(w * 0.95 * 100) / 100 : null }; } catch (e) { return { wkg: null }; }
    },
  };
};
