'use strict';
// The club calendar: what is on over the next four weeks, for everyone who is signed in. TTT week, ZRL races, weekly rides (with who is leading and
// sweeping), and RSVP rides. It holds nothing of its own and reads only the club data the app already keeps; each source is read on its own, so
// one failing never hides the rest. Times are sent as exact moments; the screen shows them in the rider's own time zone.
const ridecap = require('./ridecap');
module.exports = function createClubCal({ memberFromRequest, isStaff = () => false, HttpError, redis = async () => [], loadTtt, loadState, zrl, cover }) {
  const GOING = 'cg:cal:going';   // "seriesId|date|zwid" -> { name, at }: who has said they are riding a weekly ride
  const DAY = 86400000, DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayMs = (date, time) => Date.parse(`${date}T${/^\d{2}:\d{2}$/.test(time || '') ? time : '12:00'}:00Z`);

  // A ZRL slot reads "Sat 17:00 UTC": the race is on that weekday within the round week starting on `date`.
  function slotMoment(date, slot) {
    const m = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s+(\d\d):(\d\d)\s+UTC/i.exec(slot || '');
    if (!m) return null;
    const base = Date.parse(`${date}T00:00:00Z`), want = DOW.indexOf(m[1][0].toUpperCase() + m[1].slice(1).toLowerCase());
    if (Number.isNaN(base) || want < 0) return null;
    const add = (want - new Date(base).getUTCDay() + 7) % 7;
    return base + add * DAY + (Number(m[2]) * 60 + Number(m[3])) * 60000;
  }

  async function build(req, now = Date.now(), days = 28) {
    const member = memberFromRequest(req);
    if (!isStaff(req) && !member) throw new HttpError(401, 'Sign in with your cryogen.team account.');
    const from = now - 3 * 3600000, until = now + days * DAY, items = [], problems = [];
    const inWindow = ms => Number.isFinite(ms) && ms >= from && ms <= until;
    const add = (atMs, timed, kind, title, note, extra) => { if (inWindow(atMs)) items.push({ atMs, date: new Date(atMs).toISOString().slice(0, 10), timed: !!timed, kind, title, note: note || '', ...extra }); };
    const safe = async (label, fn) => { try { await fn(); } catch (e) { problems.push(label); } };
    await Promise.all([
      safe('TTT', async () => {
        const d = await loadTtt();
        if (d && d.week && d.week.date) add(dayMs(d.week.date), false, 'TTT', d.week.title || 'Weekly TTT', d.week.open ? 'Sign-ups are open' : '');
      }),
      safe('ZRL', async () => {
        const d = await zrl.load(), r = d && d.round;
        if (!r || !r.start || !(r.weeks > 0)) return;
        for (let i = 0; i < r.weeks; i++) {
          const date = new Date(Date.parse(`${r.start}T00:00:00Z`) + 7 * i * DAY).toISOString().slice(0, 10), bySlot = new Map();
          for (const t of r.teams || []) { const at = slotMoment(date, t.slot); if (at) bySlot.set(at, (bySlot.get(at) || 0) + 1); }
          for (const [at, n] of bySlot) add(at, true, 'ZRL', `ZRL race ${i + 1}`, `${n} CRYO-GEN team${n === 1 ? '' : 's'}`);
        }
      }),
      safe('Rides', async () => {
        const st = await loadState(), me = String((member && member.name) || '').toLowerCase();
        for (const ride of st.rides || []) {
          const list = (st.rsvps || {})[ride.id] || [], max = ridecap.maxOf(ride), place = me ? ridecap.waitlistPlace(list, me, max) : 0;
          const mine = !me ? '' : place ? 'wait' : list.some(x => String(x.name || '').toLowerCase() === me) ? 'in' : '';
          add(dayMs(ride.date, ride.time), !!ride.time, 'Ride', ride.title || 'Social ride', ride.pace || '', { go: 'rides', rideId: ride.id, going: Math.min(list.length, max), max, full: list.length >= max, mine, place: place || undefined });
        }
      }),
      safe('Weekly rides', async () => {
        const v = cover.view(await cover.load(), req, now), ok = v.me && v.me.approved;
        const [all] = await redis([['HGETALL', GOING]]), going = new Map();
        for (let i = 0; i + 1 < (all || []).length; i += 2) { const [sid, date, zw] = String(all[i]).split('|'); let rec = {}; try { rec = JSON.parse(all[i + 1]); } catch (e) { /* skip */ } const k = `${sid}|${date}`; if (!going.has(k)) going.set(k, []); going.get(k).push({ zwid: zw, name: rec.name || '' }); }
        for (const s of v.series || []) for (const o of s.occurrences || []) {
          const who = role => { const c = (o.cover || {})[role]; return c && c.name ? c.name : ''; };
          const lead = who('leader'), sweep = who('sweeper'), gaps = o.gaps || [], list = going.get(`${s.id}|${o.date}`) || [];
          const volunteer = o.cancelled || !ok ? [] : [['leader', 'lead', 'Lead'], ['sweeper', 'sweep', 'Sweep']].filter(([base, kind]) => ok[kind] && gaps.some(g => g.replace('2', '') === base)).map(([base, , label]) => ({ role: base, label }));
          add(o.startMs, true, 'Weekly ride', s.title, [s.pace, lead && `Lead: ${lead}`, sweep && `Sweep: ${sweep}`].filter(Boolean).join(' · '), {
            cancelled: !!o.cancelled, gaps: !o.cancelled && !!gaps.length, go: 'rides', seriesId: s.id, rideDate: o.date,
            going: list.length, mine: !!(member && list.some(x => x.zwid === member.zwid)), volunteer,
            ...(s.canManage ? { names: list.map(x => x.name).filter(Boolean) } : {}),
          });
        }
      }),
    ]);
    items.sort((a, b) => a.atMs - b.atMs);
    return { now, days, canAct: !!member, items, problems };
  }

  // "I'm in" / "Not now" on a weekly ride. Signed-in members only (Associates too); the ride and date must exist and not be cancelled.
  async function setGoing(req, body, now = Date.now()) {
    const m = memberFromRequest(req);
    if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
    const v = cover.view(await cover.load(), req, now), sid = String(body && body.series || ''), date = String(body && body.date || '');
    const s = (v.series || []).find(x => x.id === sid), o = s && (s.occurrences || []).find(x => x.date === date);
    if (!o) throw new HttpError(404, 'That ride is not on the calendar.');
    if (o.cancelled) throw new HttpError(409, 'That ride is cancelled.');
    const field = `${sid}|${date}|${m.zwid}`;
    if (body && body.out === true) await redis([['HDEL', GOING, field]]);
    else await redis([['HSET', GOING, field, JSON.stringify({ name: m.name, at: new Date(now).toISOString() })]]);
    return { ok: true };
  }

  return { build, slotMoment, setGoing, routes: { 'GET /api/club-calendar': async req => build(req), 'POST /api/club-calendar/going': async (req, body) => setGoing(req, body) } };
};
