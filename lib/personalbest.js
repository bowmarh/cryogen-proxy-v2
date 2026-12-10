'use strict';
// Personal records (the Strava / Garmin "personal bests" idea): a rider's own
// best 5-min and 20-min power, vELO peak and fastest TTT time, worked out live
// from the data the app already holds — nothing is stored, so a record can never
// go stale. Power comes from the roster (ZwiftPower's power curve), the vELO
// peak from the rider's own trend history (cg:rider:velo, 60 days, one point a
// day), and the fastest TTT from this season's team results. Only the
// signed-in rider's own records are ever returned.
const VELO_KEY = 'cg:rider:velo';
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round2 = v => Math.round(v * 100) / 100;

// TTT times are stored per team as "24:31" or "1:02:05" (see parseResults in
// api/server.js). Seconds (fractions included), or null when the text is not
// a time. A zero time is not a record.
function parseTttTime(s){
  const m = /^(\d{1,2}:)?(\d{1,2}):(\d{2})(\.\d{1,3})?$/.exec(String(s || '').trim());
  if (!m) return null;
  const secs = (m[1] ? parseInt(m[1], 10) * 3600 : 0) + parseInt(m[2], 10) * 60 + parseInt(m[3], 10) + (m[4] ? parseFloat(`0${m[4]}`) : 0);
  return secs > 0 ? secs : null;
}

function createPersonalBest({ redis, HttpError, memberFromRequest, fetchRoster, tttBest }){
  async function recordsFor(member){
    // Roster power and current vELO. A roster failure leaves power at null
    // rather than failing the whole answer (like factsFor in lib/challenges.js).
    let rider = null;
    if (fetchRoster){
      try { rider = ((await fetchRoster()).riders || []).find(r => String(r.riderId) === String(member.zwid)) || null; }
      catch (e) { rider = null; }
    }
    const p5 = rider && rider.power ? num(rider.power.wkg300) : 0;
    const p20 = rider && rider.power ? num(rider.power.wkg1200) : 0;
    const currentVelo = rider && rider.race && rider.race.current ? Math.round(num(rider.race.current.rating)) : 0;

    // vELO peak: the best of the rider's own daily history, falling back to
    // today's rating when there is no history yet.
    let peak = currentVelo > 0 ? { value: currentVelo, date: null } : null;
    if (redis){
      try {
        const [raw] = await redis([['HGET', VELO_KEY, member.zwid]]);
        const list = JSON.parse(raw || '[]');
        for (const e of Array.isArray(list) ? list : []){
          if (!Array.isArray(e)) continue;
          const n = Math.round(num(e[1]));
          if (n > 0 && (!peak || n > peak.value)) peak = { value: n, date: e[0] || null };
        }
      } catch (e) { /* history is a bonus: a bad entry never fails the answer */ }
    }

    // Fastest TTT time this season, from the team results. The function is
    // injected (like `season` in lib/challenges.js) so this lib never has to
    // know how TTT snapshots are stored.
    let ttt = null;
    if (tttBest){
      try { ttt = await tttBest(member); } catch (e) { ttt = null; }
    }

    return [
      { id: 'power5', label: 'Best 5-min power', value: p5 > 0 ? round2(p5) : null, unit: 'w/kg', date: null, detail: 'ZwiftPower' },
      { id: 'power20', label: 'Best 20-min power', value: p20 > 0 ? round2(p20) : null, unit: 'w/kg', date: null, detail: 'ZwiftPower' },
      { id: 'velo', label: 'vELO peak', value: peak ? peak.value : null, unit: 'vELO', date: peak ? peak.date : null, detail: null },
      { id: 'ttt', label: 'Fastest TTT', value: ttt ? ttt.time : null, seconds: ttt ? ttt.seconds : null, unit: 'time', date: ttt ? ttt.date : null, detail: ttt ? ttt.title : null },
    ];
  }

  return {
    parseTttTime,
    routes: {
      'GET /api/me/records': async req => {
        const m = memberFromRequest(req);
        if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account to see your records.');
        return { records: await recordsFor(m) };
      },
    },
    recordsFor,
  };
}
module.exports = createPersonalBest;
createPersonalBest.parseTttTime = parseTttTime;
