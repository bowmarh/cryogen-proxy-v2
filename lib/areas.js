'use strict';
// Volunteer areas. A personal staff account is an Administrator (everything), a Moderator (everything a moderator may do) or a Moderator limited to areas:
// "fair play", "member onboarding", "ZRL", "TTT", "Ladder", "DIRT", "social rides", "communications". Areas stack: a volunteer who looks after two things gets both.
// Only personal accounts can be limited (the shared moderator password stays a full moderator). The areas are read live from the account on every request,
// so taking an area away works at once, with no need to wait for a session to run out.
const AREAS = [
  { id: 'fairplay', label: 'Fair play', what: 'Fair-play flags, case log and investigations' },
  { id: 'onboarding', label: 'Member onboarding', what: 'Join requests, welcome, associates, leaving, buddies and anniversaries' },
  { id: 'zrl', label: 'ZRL', what: 'ZRL rounds, teams, line-ups, results and the AI race tools' },
  { id: 'ttt', label: 'TTT', what: 'Team time trial weeks, teams and season' },
  { id: 'ladder', label: 'Ladder', what: 'The Ladder series' },
  { id: 'dirt', label: 'DIRT Series', what: 'The DIRT series' },
  { id: 'social', label: 'Social rides', what: 'Rides, sign-ups, ride cover, ratings and the ride-day checklist' },
  { id: 'comms', label: 'Communications', what: 'Comms, email, Studio, the news feed, push and the website feed' },
];
const IDS = AREAS.map(a => a.id);
const MAP = [   // first match wins; '*' is open to every volunteer (the Control room's overview, where each tab then follows its own area)
  [/^\/api\/(control|access\/me)$/, '*'],
  [/^\/api\/community\/(checklist|ridefeedback)/, 'social'],
  [/^\/api\/community\/record/, 'comms'],
  [/^\/api\/(community|join|wpsync|onboarding|offboard|welcome|assoc|requests)(\/|$)/, 'onboarding'],
  [/^\/api\/(fairplay|caselog|inv)(\/|$)/, 'fairplay'],
  [/^\/api\/(zrl|aiops|captain|team-changes|zpteam)(\/|$)/, 'zrl'],
  [/^\/api\/ttt(\/|$)/, 'ttt'],
  [/^\/api\/ladder(\/|$)/, 'ladder'],
  [/^\/api\/drs(\/|$)/, 'dirt'],
  [/^\/api\/(rides|rsvps|cover|signups|locks)(\/|$)/, 'social'],
  [/^\/api\/(comms|mail|studio|feed|push|weekpush|sitefeed|ai)(\/|$)/, 'comms'],
];
const areaOf = path => { for (const [re, a] of MAP) if (re.test(path)) return a; return ''; };
const clean = v => [...new Set((Array.isArray(v) ? v : []).map(String).filter(a => IDS.includes(a)))];

module.exports = function createAreas({ staff, sessionFromRequest, requireRole = () => 'admin', now = () => Date.now() }) {
  const cache = new Map();   // username -> { at, areas }
  async function areasOf(user) {
    const hit = cache.get(user); if (hit && now() - hit.at < 15000) return hit.areas;
    const u = await staff.get(user).catch(() => null), areas = u && u.role === 'mod' && clean(u.areas).length ? clean(u.areas) : null;
    cache.set(user, { at: now(), areas }); if (cache.size > 500) cache.clear();
    return areas;
  }
  // Called once per request: marks the request with the limits of a limited moderator, for requireRole to enforce.
  async function attach(req, pathname) {
    const s = sessionFromRequest(req);
    if (!s || s.role !== 'mod' || !s.user) return;
    const areas = await areasOf(s.user);
    if (areas) req.__scope = { areas, area: areaOf(pathname) };
  }
  const forget = user => cache.delete(user);
  const denial = req => {   // the message for a refused action, or '' when allowed
    const sc = req.__scope; if (!sc) return '';
    if (sc.area === '*' || (sc.area && sc.areas.includes(sc.area))) return '';
    const name = sc.area ? (AREAS.find(a => a.id === sc.area) || {}).label : '';
    return name ? `This is part of ${name}, which is not one of your volunteer areas.` : 'This is not part of your volunteer areas.';
  };
  // Who covers each area: administrators and moderators without limits cover everything; limited moderators cover what they were given.
  async function coverage() {
    const users = await staff.list(), full = users.filter(u => u.role === 'admin' || (u.role === 'mod' && !clean(u.areas).length)).map(u => u.name);
    return AREAS.map(a => ({ ...a, limited: users.filter(u => u.role === 'mod' && clean(u.areas).includes(a.id)).map(u => u.name), full, uncovered: !full.length && !users.some(u => u.role === 'mod' && clean(u.areas).includes(a.id)) }));
  }
  const routes = {
    'GET /api/staff/coverage': async req => { requireRole(req, ['admin']); return { areas: await coverage() }; },
    // What the signed-in staff member may work in: null means everything their role allows.
    'GET /api/staff/my-areas': async req => {
      const s = sessionFromRequest(req); if (!s || !['admin', 'mod'].includes(s.role)) { const e = new Error('Please log in again.'); e.status = 401; throw e; }
      return { areas: s.role === 'mod' && s.user ? await areasOf(s.user) : null, all: AREAS };
    },
  };
  return { AREAS, IDS, areaOf, clean, attach, denial, forget, areasOf, coverage, routes };
};
module.exports.AREAS = AREAS; module.exports.areaOf = areaOf; module.exports.clean = clean;
