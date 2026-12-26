'use strict';
// The club calendar: what is on over the next four weeks, for everyone who is signed in. TTT week, ZRL races, weekly rides (with who is leading and
// sweeping), and RSVP rides. It holds nothing of its own and reads only the club data the app already keeps; each source is read on its own, so
// one failing never hides the rest. Times are sent as exact moments; the screen shows them in the rider's own time zone.
module.exports = function createClubCal({ memberFromRequest, isStaff = () => false, HttpError, loadTtt, loadState, zrl, cover }) {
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
    if (!isStaff(req) && !memberFromRequest(req)) throw new HttpError(401, 'Sign in with your cryogen.team account.');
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
        const st = await loadState();
        for (const ride of st.rides || []) add(dayMs(ride.date, ride.time), !!ride.time, 'Ride', ride.title || 'Social ride', ride.pace || '', { go: 'rides' });
      }),
      safe('Weekly rides', async () => {
        const v = cover.view(await cover.load(), req, now);
        for (const s of v.series || []) for (const o of s.occurrences || []) {
          const who = role => { const c = (o.cover || {})[role]; return c && c.name ? c.name : ''; };
          const lead = who('leader'), sweep = who('sweeper');
          add(o.startMs, true, 'Weekly ride', s.title, [s.pace, lead && `Lead: ${lead}`, sweep && `Sweep: ${sweep}`].filter(Boolean).join(' · '), { cancelled: !!o.cancelled, gaps: !o.cancelled && !!(o.gaps && o.gaps.length), go: 'rides' });
        }
      }),
    ]);
    items.sort((a, b) => a.atMs - b.atMs);
    return { now, days, items, problems };
  }

  return { build, slotMoment, routes: { 'GET /api/club-calendar': async req => build(req) } };
};
