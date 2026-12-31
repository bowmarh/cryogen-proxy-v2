'use strict';
// Ride data from Zwift Link, for the rider and the club: a recent-rides list with weekly totals, ride streaks, power-profile trends over time,
// and an opt-in monthly club leaderboard. Everything is built from what Zwift Link already stores (activity summaries and the power profile);
// nothing new is asked of Zwift. The leaderboard shows only riders who switched it on, with the name they had when they did.
const ACTS = 'cg:zwiftlink:acts', HIST = z => `cg:zwiftlink:hist:${z}`, BOARD = 'cg:rides:board';
const DAY = 86400000;
const num = v => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : 0);
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const dayOf = s => { const t = Date.parse(s); return Number.isFinite(t) ? Math.floor(t / DAY) : null; };          // whole UTC days since 1970
const weekOf = d => Math.floor((d + 3) / 7);                                                                     // Monday-based week number (1 Jan 1970 was a Thursday)

function summarize(acts, now = Date.now()) {
  const list = (acts || []).filter(a => a && a.start && dayOf(a.start) !== null).sort((a, b) => String(b.start).localeCompare(String(a.start)));
  const today = Math.floor(now / DAY), wk = weekOf(today), month = new Date(now).toISOString().slice(0, 7);
  const tot = { rides: 0, km: 0, hours: 0, climb: 0 }, wtot = { ...tot };
  for (const a of list) {
    const d = dayOf(a.start), inMonth = String(a.start).slice(0, 7) === month, inWeek = weekOf(d) === wk;
    for (const [t, ok] of [[tot, inMonth], [wtot, inWeek]]) if (ok) { t.rides++; t.km += num(a.m) / 1000; t.hours += num(a.ms) / 3600000; t.climb += num(a.up); }
  }
  const r1 = x => Math.round(x * 10) / 10;
  const fix = t => ({ rides: t.rides, km: r1(t.km), hours: r1(t.hours), climb: Math.round(t.climb) });
  return { recent: list.slice(0, 20).map(a => ({ id: a.id, name: a.name || 'Zwift ride', start: a.start, sport: a.sport || '', km: r1(num(a.m) / 1000), minutes: Math.round(num(a.ms) / 60000), climb: Math.round(num(a.up)), watts: a.w == null ? null : Math.round(num(a.w)), hr: a.hr == null ? null : Math.round(num(a.hr)), race: !!a.eventId })),
    week: fix(wtot), month: fix(tot) };
}

// A streak is a run of consecutive weeks (Mon-Sun) or days with at least one ride. The current run still counts if it reaches back to
// last week (or yesterday), so a rider is not shown a broken streak before the week/day is over.
function streaks(acts, now = Date.now()) {
  const days = [...new Set((acts || []).map(a => dayOf(a && a.start)).filter(d => d !== null))].sort((a, b) => a - b);
  const run = (vals, nowVal) => {
    const set = [...new Set(vals)].sort((a, b) => a - b); let best = 0, cur = 0, prev = null;
    for (const v of set) { cur = prev !== null && v === prev + 1 ? cur + 1 : 1; best = Math.max(best, cur); prev = v; }
    const live = set.length && (set[set.length - 1] === nowVal || set[set.length - 1] === nowVal - 1);
    return { current: live ? cur : 0, best };
  };
  const today = Math.floor(now / DAY);
  return { weeks: run(days.map(weekOf), weekOf(today)), days: run(days, today) };
}

// Power-profile history -> points oldest first, plus the change from the first to the latest value of each figure.
function trends(snapshots) {
  const pts = (snapshots || []).filter(s => s && s.at).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const keys = ['zftp', 'zmap', 'vo2max', 'racingScore'], change = {};
  for (const k of keys) { const v = pts.map(p => p[k]).filter(x => x != null); change[k] = v.length >= 2 ? Math.round((v[v.length - 1] - v[0]) * 10) / 10 : null; }
  return { points: pts.slice(-120), change };
}

// Monthly board from opted-in riders only. by: km | hours | climb | rides.
function board(allActs, optedIn, by = 'km', month = new Date().toISOString().slice(0, 7)) {
  const tot = new Map();
  for (const a of allActs) {
    const o = optedIn[a.zwid]; if (!o || String(a.start).slice(0, 7) !== month) continue;
    const t = tot.get(a.zwid) || { zwid: a.zwid, name: o.name, rides: 0, km: 0, hours: 0, climb: 0 };
    t.rides++; t.km += num(a.m) / 1000; t.hours += num(a.ms) / 3600000; t.climb += num(a.up); tot.set(a.zwid, t);
  }
  const key = ['km', 'hours', 'climb', 'rides'].includes(by) ? by : 'km';
  return [...tot.values()].sort((x, y) => y[key] - x[key] || x.name.localeCompare(y.name)).slice(0, 10).map((t, i) => ({ rank: i + 1, zwid: t.zwid, name: t.name, rides: t.rides, km: Math.round(t.km * 10) / 10, hours: Math.round(t.hours * 10) / 10, climb: Math.round(t.climb) }));
}

module.exports = function createRides({ redis, HttpError, memberFromRequest, now = () => Date.now() }) {
  const me = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  const mine = async zwid => { const [h] = await redis([['HGETALL', ACTS]]), out = []; for (let i = 0; i < (h || []).length; i += 2) if (String(h[i]).startsWith(`${zwid}:`)) { const v = parse(h[i + 1]); if (v) out.push(v); } return out; };
  const routes = {
    'GET /api/me/rides': async req => {
      const m = me(req), acts = await mine(m.zwid), [on] = await redis([['HGET', BOARD, m.zwid]]);
      return { ...summarize(acts, now()), streaks: streaks(acts, now()), board: !!on, hasData: acts.length > 0,
        links: /^\d{4,9}$/.test(String(m.zwid)) ? { zwiftpower: 'https://zwiftpower.com/profile.php?z=' + m.zwid, zwiftracing: 'https://www.zwiftracing.app/riders/' + m.zwid } : null };
    },
    'GET /api/me/rides/trends': async req => { const m = me(req), [raw] = await redis([['LRANGE', HIST(m.zwid), 0, 399]]); return trends((raw || []).map(parse).filter(Boolean)); },
    'POST /api/me/rides/board': async (req, body) => {
      const m = me(req);
      if (body && body.on === true) await redis([['HSET', BOARD, m.zwid, JSON.stringify({ name: String(m.name).slice(0, 60), at: new Date(now()).toISOString() })]]); else await redis([['HDEL', BOARD, m.zwid]]);
      return { board: !!(body && body.on === true) };
    },
    'GET /api/rides/board': async (req, body, query) => {
      me(req);
      const [flat, h] = await redis([['HGETALL', BOARD], ['HGETALL', ACTS]]), opted = {}, all = [];
      for (let i = 0; i < (flat || []).length; i += 2) { const v = parse(flat[i + 1]); if (v && v.name) opted[flat[i]] = v; }
      for (let i = 1; i < (h || []).length; i += 2) { const v = parse(h[i]); if (v) all.push(v); }
      return { month: new Date(now()).toISOString().slice(0, 7), by: ['km', 'hours', 'climb', 'rides'].includes(query && query.by) ? query.by : 'km', riders: Object.keys(opted).length, rows: board(all, opted, query && query.by, new Date(now()).toISOString().slice(0, 7)) };
    },
  };
  return { routes };
};
Object.assign(module.exports, { summarize, streaks, trends, board, weekOf, dayOf });
