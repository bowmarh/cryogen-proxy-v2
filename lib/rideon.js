'use strict';
// "Ride On" for social rides: after a ride, a member who rode it can cheer the other riders who were on it (the same idea as the 👏 kudos
// on race results, and Strava's kudos). Rules:
//   - you must be signed in with your cryogen.team account, and have been GOING on that ride (a waitlist place does not count),
//   - you can only cheer riders who were going too, never yourself,
//   - from the day of the ride until 30 days after it, at most 10 per ride,
//   - one per rider per ride, and a second tap takes it back.
// Storage: one Redis hash, cg:rideon, field "<ride id>|<lower-case rider name>" -> JSON list of the Zwift IDs who cheered (so counts and "mine" are
// worked out without ever sending anyone's Zwift ID to the browser). Lives outside api/ on purpose (every file in api/ becomes a public function).
const ridecap = require('./ridecap');

const KEY = 'cg:rideon', WINDOW_DAYS = 30, PER_RIDE = 10, KEEP = 200, DAY = 86400000;
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const pairs = flat => { const out = []; for (let i = 0; i < (flat || []).length; i += 2) out.push([flat[i], flat[i + 1]]); return out; };
// Names are compared ignoring case and spacing, the same way RSVPs are keyed.
const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
const day = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
// A ride is in the Ride On window from its day until WINDOW_DAYS after it.
const inWindow = (date, today) => !!date && date <= today && daysBetween(date, today) <= WINDOW_DAYS;

// Whether `giverName` may cheer `toName` on this ride. Returns null when allowed, else { status, message }.
// `list` is the ride's RSVPs oldest first; `given` is how many riders this member has already cheered on the ride.
function check({ ride, list, giverName, toName, today, given }) {
  const { going } = ridecap.split(list, ridecap.maxOf(ride));
  const on = n => going.some(x => norm(x.name) === norm(n));
  const no = (status, message) => ({ status, message });
  if (!on(giverName)) return no(403, 'You can only give a Ride On on a ride you joined.');
  if (norm(giverName) === norm(toName)) return no(400, 'Ride On is for your fellow riders.');
  if (!on(toName)) return no(400, 'That rider was not on this ride.');
  if (ride.date > today) return no(400, 'Ride Ons open once the ride has started.');
  if (daysBetween(ride.date, today) > WINDOW_DAYS) return no(400, `Ride Ons close ${WINDOW_DAYS} days after the ride.`);
  if (given >= PER_RIDE) return no(429, `You have used all ${PER_RIDE} Ride Ons for this ride.`);
  return null;
}

module.exports = function createRideOn({ redis, HttpError, memberFromRequest, loadState, notify = async () => false, rsvpZwidKey = 'cg:rsvp:zwid' }) {
  const signedIn = req => {
    const m = memberFromRequest(req);
    if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account to give Ride Ons.');
    return m;
  };
  const loadKudos = async () => {
    const [raw] = await redis([['HGETALL', KEY]]);
    return Object.fromEntries(pairs(raw).map(([f, v]) => [f, parse(v) || []]));
  };

  // Everything a rider has done and has coming on social rides: the rides they can give Ride Ons on, Ride Ons received, the weekly streak and
  // the next rides they hold a place (or a waitlist spot) on. Shared by the Home card and the signed summary the website asks for.
  async function overview(m) {
    const me = String(m.zwid), mine = norm(m.name), today = day();
    const [state, kud] = await Promise.all([loadState(), loadKudos()]);
    const rides = {}, ridden = [], upcoming = [], yr = today.slice(0, 4), yearRides = new Set(); let received = 0, yearKudos = 0;
    for (const ride of state.rides || []) {
      const { going } = ridecap.split(state.rsvps[ride.id], ridecap.maxOf(ride));
      const onIt = going.some(x => norm(x.name) === mine);
      if (onIt && ride.date <= today) { ridden.push(ride.date); if (ride.date.startsWith(yr)) { yearRides.add(ride.id); yearKudos += (kud[`${ride.id}|${mine}`] || []).length; } }   // for the streak: only rides they were really going on (not a waitlist place), and only ones that have happened
      if (ride.date > today && daysBetween(today, ride.date) <= 21 && (state.rsvps[ride.id] || []).some(x => norm(x.name) === mine)) {
        const place = ridecap.waitlistPlace(state.rsvps[ride.id], m.name, ridecap.maxOf(ride));
        upcoming.push({ title: ride.title, date: ride.date, time: ride.time || '', status: place ? `waitlist #${place}` : 'going' });
      }
      if (!inWindow(ride.date, today)) continue;
      received += (kud[`${ride.id}|${mine}`] || []).length;
      if (!onIt) continue;
      rides[ride.id] = {
        title: ride.title, date: ride.date, time: ride.time || '',
        riders: going.filter(x => norm(x.name) !== mine).map(x => { const g = kud[`${ride.id}|${norm(x.name)}`] || []; return { name: x.name, n: g.length, mine: g.includes(me) }; }),
      };
    }
    upcoming.sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
    const weeks = new Set(ridden.filter(d => d.startsWith(yr)).map(ridecap.weekOrdinal));
    const lastRide = ridden.length ? [...ridden].sort().pop() : '';
    return { rides, received, lastRide, weeksAway: lastRide ? ridecap.weekOrdinal(today) - ridecap.weekOrdinal(lastRide) : null, streak: ridecap.weeklyStreak(ridden, today), upcoming: upcoming.slice(0, 5), year: { year: Number(yr), rides: yearRides.size, weeks: weeks.size, rideOns: yearKudos } };
  }

  const routes = {
    // The rides from the last 30 days the signed-in member was going on: who they can cheer, how many each rider has, and which they have given.
    // `received` is every Ride On the member got on rides in that window.
    'GET /api/rides/rideon': async req => overview(signedIn(req)),

    // The club's shared weekly streak: consecutive weeks in which the club as a whole took at least CLUB_GOAL social-ride places. Counts only, no names.
    'GET /api/rides/club-streak': async req => { signedIn(req); return clubStreakFrom(await loadState(), day()); },

    // Give a Ride On to a rider on a ride, or take it back. Returns that rider's new count.
    'POST /api/rides/rideon': async (req, body) => {
      const m = signedIn(req), me = String(m.zwid), today = day();
      const rideId = String(body.rideId || ''), to = String(body.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if (!/^[\w-]{1,40}$/.test(rideId) || !to) throw new HttpError(400, 'Pick a rider to cheer.');
      const state = await loadState(), ride = (state.rides || []).find(r => r.id === rideId);
      if (!ride) throw new HttpError(404, 'That ride was not found.');
      const kud = await loadKudos(), field = `${ride.id}|${norm(to)}`, had = (kud[field] || []).includes(me);
      // Taking one back is always allowed; giving one has to pass the rules.
      if (!had) {
        const given = Object.entries(kud).filter(([f, g]) => f.startsWith(`${ride.id}|`) && g.includes(me)).length;
        const bad = check({ ride, list: state.rsvps[ride.id], giverName: m.name, toName: to, today, given });
        if (bad) throw new HttpError(bad.status, bad.message);
      }
      const g = had ? kud[field].filter(x => x !== me) : [...(kud[field] || []), me].slice(-KEEP);
      await redis([g.length ? ['HSET', KEY, field, JSON.stringify(g)] : ['HDEL', KEY, field]]);
      // Tell the rider who was cheered, once per ride however many clubmates cheer them, and without saying who (the app never shows who gave one).
      if (!had) {
        try {
          const [zw] = await redis([['HGET', rsvpZwidKey, `${ride.id}|${norm(to)}`]]);
          if (zw && String(zw) !== me) await notify(zw, `💪 A clubmate gave you a Ride On after "${ride.title}". Open the app → Social Rides to see how many you got.`, { kind: 'rides', key: `rideon:${ride.id}:${zw}` });
        } catch (e) { console.error('Ride On message:', e.message); }
      }
      return { n: g.length, mine: !had };
    },
  };

  // The last seven days of Ride Ons for the weekly club news: how many were given on rides in that window and who got the most.
  async function week(now = Date.now()) {
    const today = day(now), from = day(now - 7 * DAY);
    const [state, kud] = await Promise.all([loadState(), loadKudos()]);
    const recent = new Set((state.rides || []).filter(r => r.date >= from && r.date <= today).map(r => r.id));
    const by = new Map(); let total = 0;
    for (const [field, givers] of Object.entries(kud)) {
      const cut = field.indexOf('|');
      if (cut < 0 || !recent.has(field.slice(0, cut))) continue;
      total += givers.length; by.set(field.slice(cut + 1), (by.get(field.slice(cut + 1)) || 0) + givers.length);
    }
    const shown = {};
    for (const id of recent) for (const e of state.rsvps[id] || []) shown[norm(e.name)] = shown[norm(e.name)] || e.name;
    const best = [...by.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    return { total, top: best ? { name: shown[best[0]] || best[0], n: best[1] } : null };
  }

  // Live weekly streaks for every rider who has one (names only, never Zwift IDs or contact details). Used by the website's streak nudge and leaderboard.
  async function allStreaks(now = Date.now()) {
    return streaksFrom(await loadState(), day(now));
  }

  // This month's social rides, for the club challenge: total places taken (each rider on each ride) and how many each rider took part in.
  async function clubMonth(now = Date.now()) {
    return monthFrom(await loadState(), day(now));
  }

  // How many past social rides each rider (by lower-case name) was really going on, for milestone posts. Waitlist places do not count.
  // One month of social-ride facts per rider (by lower-case name): rides taken, Ride Ons received, and the live weekly streak. For the monthly spotlight.
  async function monthFacts(ym, now = Date.now()) {
    const [state, kud] = await Promise.all([loadState(), loadKudos()]), today = day(now), out = new Map(), rideIds = new Set();
    const row = (k, name) => { if (!out.has(k)) out.set(k, { name: String(name).replace(/\s+/g, ' ').trim(), rides: 0, kudos: 0, streak: 0 }); return out.get(k); };
    for (const ride of state.rides || []) {
      if (!ride.date || ride.date > today || !ride.date.startsWith(ym)) continue;
      rideIds.add(ride.id);
      for (const x of ridecap.split((state.rsvps || {})[ride.id], ridecap.maxOf(ride)).going) { const k = norm(x.name); if (k) row(k, x.name).rides++; }
    }
    for (const [field, givers] of Object.entries(kud)) { const cut = field.indexOf('|'); if (cut > 0 && rideIds.has(field.slice(0, cut)) && out.has(field.slice(cut + 1))) out.get(field.slice(cut + 1)).kudos += givers.length; }
    for (const st of streaksFrom(state, today)) { const r = out.get(norm(st.name)); if (r) r.streak = st.current; }
    return out;
  }
  async function rideTotals() {
    const state = await loadState(), today = day(), out = new Map();
    for (const ride of state.rides || []) {
      if (ride.date > today) continue;
      for (const x of ridecap.split(state.rsvps[ride.id], ridecap.maxOf(ride)).going) { const k = norm(x.name); if (k) out.set(k, (out.get(k) || 0) + 1); }
    }
    return out;
  }
  return { routes, KEY, week, overview, allStreaks, clubMonth, rideTotals, monthFacts };
};

// Pure: per rider (matched ignoring case and spacing) the weekly streak from the rides they were really going on. Only live streaks are returned, longest first.
function streaksFrom(state, today) {
  const dates = new Map(), shown = new Map();
  for (const ride of state.rides || []) {
    if (!ride.date || ride.date > today) continue;
    for (const x of ridecap.split((state.rsvps || {})[ride.id], ridecap.maxOf(ride)).going) {
      const k = norm(x.name); if (!k) continue;
      if (!dates.has(k)) { dates.set(k, []); shown.set(k, String(x.name).replace(/\s+/g, ' ').trim()); }
      dates.get(k).push(ride.date);
    }
  }
  const out = [];
  for (const [k, d] of dates) {
    const st = ridecap.weeklyStreak(d, today);
    if (st.current > 0) out.push({ name: shown.get(k), current: st.current, best: st.best, thisWeek: !!st.thisWeek, frozen: !!st.frozen });
  }
  return out.sort((a, b) => b.current - a.current || a.name.localeCompare(b.name));
}
// Pure: the club streak. A week counts when all social rides in it took at least `goal` places (riders really going, not the waitlist).
// Live while it reaches this week or last week (the week in progress is not held against the club). Names are never included.
const CLUB_GOAL = 10;
function clubStreakFrom(state, today, goal = CLUB_GOAL) {
  const by = new Map();
  for (const ride of state.rides || []) {
    if (!ride.date || ride.date > today) continue;
    const w = ridecap.weekOrdinal(ride.date), n = ridecap.split((state.rsvps || {})[ride.id], ridecap.maxOf(ride)).going.length;
    by.set(w, (by.get(w) || 0) + n);
  }
  const now = ridecap.weekOrdinal(today), met = w => (by.get(w) || 0) >= goal;
  let best = 0, run = 0, prev = null;
  for (const w of [...by.keys()].filter(met).sort((a, b) => a - b)) { run = prev !== null && w === prev + 1 ? run + 1 : 1; best = Math.max(best, run); prev = w; }
  const live = prev !== null && prev >= now - 1;
  return { current: live ? run : 0, best, goal, thisWeek: { places: by.get(now) || 0, met: met(now) } };
}
module.exports.clubStreakFrom = clubStreakFrom;

// Pure: rides dated this month up to today; riders matched ignoring case and spacing; only riders really going (not waitlist) count.
function monthFrom(state, today) {
  const ym = today.slice(0, 7), by = new Map(), shown = new Map(); let rides = 0, places = 0;
  for (const ride of state.rides || []) {
    if (!ride.date || ride.date > today || !ride.date.startsWith(ym)) continue;
    const going = ridecap.split((state.rsvps || {})[ride.id], ridecap.maxOf(ride)).going;
    if (going.length) rides++;
    for (const x of going) { const k = norm(x.name); if (!k) continue; places++; by.set(k, (by.get(k) || 0) + 1); if (!shown.has(k)) shown.set(k, String(x.name).replace(/\s+/g, ' ').trim()); }
  }
  return { month: ym, rides, places, riders: by.size, byName: [...by].map(([k, n]) => ({ name: shown.get(k), n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)) };
}
module.exports.monthFrom = monthFrom;
module.exports.streaksFrom = streaksFrom;
module.exports.check = check;
module.exports.inWindow = inWindow;
module.exports.PER_RIDE = PER_RIDE;
module.exports.WINDOW_DAYS = WINDOW_DAYS;
