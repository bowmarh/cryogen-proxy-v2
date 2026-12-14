'use strict';
// Monthly club challenges (lib/challenges.js): a monthly goal every rider can
// aim at between races — ride a distance, climb, ride a number of times, or
// race a number of TTTs — in the spirit of Strava Challenges and Peloton
// multi-week challenges. Challenge definitions live in one Redis hash
// (cg:challenge:defs); who joined lives in one Redis set per challenge
// (cg:challenge:join:<id>). Progress is never stored: it is worked out live
// from the rider's season (the same counts badges are built from), so it can
// never go stale.
const DEFS_KEY = 'cg:challenge:defs';
const joinKey = id => `cg:challenge:join:${id}`;
// Challenge types and the unit each is measured in.
const TYPES = { distance: 'km', climbing: 'm', rides: 'rides', ttt: 'TTTs' };
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

// Live progress for one challenge, from the season facts for the rider
// (season(member), the same object badges are built from) and the rider's
// roster record. Rides and TTTs come straight from the season counts;
// distance and climbing read the season's distanceKm / climbingM when the
// season feed reports them.
function progressFor(def, s, rider){
  const f = s || {};
  let value = 0;
  if (def.type === 'rides') value = num(f.rides && f.rides.attended);
  else if (def.type === 'ttt') value = num(f.ttt && f.ttt.weeks);
  else if (def.type === 'distance') value = num(f.distanceKm != null ? f.distanceKm : rider && rider.distanceKm);
  else if (def.type === 'climbing') value = num(f.climbingM != null ? f.climbingM : rider && rider.climbingM);
  const target = num(def.target);
  return {
    value,
    target,
    unit: TYPES[def.type] || '',
    pct: target > 0 ? Math.min(100, Math.round(value / target * 100)) : 0,
    complete: target > 0 && value >= target,
  };
}

function createChallenges({ redis, HttpError, memberFromRequest, requireRole, roleFromRequest, fetchRoster, season }){
  // Input checks in the style of api/server.js.
  function text(value, field, max, required = true){
    const s = typeof value === 'string' ? value.trim() : '';
    if (!s && required) throw new HttpError(400, `Please enter a ${field}.`);
    if (s.length > max) throw new HttpError(400, `The ${field} is too long (max ${max} characters).`);
    return s;
  }
  function challengeId(value){
    const s = String(value == null ? '' : value);
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(s)) throw new HttpError(400, 'The challenge id is lowercase letters, numbers and hyphens (max 40 characters).');
    return s;
  }
  function monthOf(value){
    const s = String(value == null ? '' : value);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) throw new HttpError(400, 'The month must be YYYY-MM, like 2026-12.');
    return s;
  }

  async function loadDefs(){
    const [raw] = await redis([['HGETALL', DEFS_KEY]]);
    const defs = [];
    for (let i = 0; i < (raw || []).length; i += 2){
      try { defs.push(JSON.parse(raw[i + 1])); } catch (e) { /* a bad entry is skipped */ }
    }
    defs.sort((a, b) => (b.month || '').localeCompare(a.month || '') || String(a.title || '').localeCompare(String(b.title || '')));
    return defs;
  }

  // The live season facts and roster record for one member, if they can be
  // read; a failure leaves progress at zero rather than failing the list.
  async function factsFor(member){
    let s = null, rider = null;
    if (season){ try { s = await season(member); } catch (e) { s = null; } }
    if (fetchRoster){
      try {
        const { riders } = await fetchRoster();
        rider = (riders || []).find(r => String(r.riderId) === member.zwid) || null;
      } catch (e) { rider = null; }
    }
    return { s, rider };
  }

  // Every challenge with this rider's live progress and join state (an admin
  // has no personal progress, so theirs is null).
  async function listFor(member){
    const defs = await loadDefs();
    const joined = defs.length ? await redis(defs.map(d => ['SMEMBERS', joinKey(d.id)])) : [];
    const { s, rider } = member ? await factsFor(member) : { s: null, rider: null };
    return defs.map((d, i) => ({
      ...d,
      joined: member ? (joined[i] || []).includes(member.zwid) : false,
      members: (joined[i] || []).length,
      progress: member ? progressFor(d, s, rider) : null,
    }));
  }

  async function findDef(id){
    const def = (await loadDefs()).find(d => d.id === id);
    if (!def) throw new HttpError(404, 'That challenge was not found.');
    return def;
  }

  async function oneFor(member, def){
    const [joined] = await redis([['SMEMBERS', joinKey(def.id)]]);
    const { s, rider } = await factsFor(member);
    return { ...def, joined: (joined || []).includes(member.zwid), members: (joined || []).length, progress: progressFor(def, s, rider) };
  }

  // How many joined challenges this rider has finished, worked out live
  // (for the challenge-finisher badge in lib/badges.js).
  async function finishedCount(member){
    const defs = await loadDefs();
    if (!defs.length) return 0;
    const joined = await redis(defs.map(d => ['SMEMBERS', joinKey(d.id)]));
    const mine = defs.filter((d, i) => (joined[i] || []).includes(member.zwid));
    if (!mine.length) return 0;
    const { s, rider } = await factsFor(member);
    return mine.filter(d => progressFor(d, s, rider).complete).length;
  }

  const routes = {
    'GET /api/challenges': async req => {
      const m = memberFromRequest(req);
      const role = roleFromRequest ? roleFromRequest(req) : null;
      if (!m && role !== 'admin') throw new HttpError(401, 'Sign in with your cryogen.team account to see the challenges.');
      return { challenges: await listFor(m), canCreate: role === 'admin' };
    },
    // Only committee/admin create challenges: there is no committee role in
    // the app, so creation is admin-only, like the other admin-only writes.
    'POST /api/challenges': async (req, body) => {
      requireRole(req, ['admin']);
      const b = body || {};
      const type = String(b.type || '');
      if (!Object.prototype.hasOwnProperty.call(TYPES, type)) throw new HttpError(400, 'Unknown challenge type.');
      const target = parseInt(b.target, 10);
      if (!(target >= 1) || target > 100000) throw new HttpError(400, 'The target must be between 1 and 100000.');
      const def = {
        id: challengeId(b.id),
        title: text(b.title, 'title', 80),
        month: monthOf(b.month),
        type,
        target,
        desc: text(b.desc, 'description', 200, false),
        createdAt: new Date().toISOString(),
      };
      const [added] = await redis([['HSETNX', DEFS_KEY, def.id, JSON.stringify(def)]]);
      if (!added) throw new HttpError(409, 'A challenge with that id already exists.');
      return def;
    },
    'POST /api/challenges/:id/join': async (req, body, params) => {
      const m = memberFromRequest(req);
      if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account to join a challenge.');
      const def = await findDef(challengeId(params && params.id));
      await redis([['SADD', joinKey(def.id), m.zwid]]);
      return oneFor(m, def);
    },
    'POST /api/challenges/:id/leave': async (req, body, params) => {
      const m = memberFromRequest(req);
      if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account to leave a challenge.');
      const def = await findDef(challengeId(params && params.id));
      await redis([['SREM', joinKey(def.id), m.zwid]]);
      return oneFor(m, def);
    },
  };

  // The join and leave routes carry the challenge id in the path, so a plain
  // `routes[method + ' ' + pathname]` lookup cannot find them. match() does
  // that lookup for the router (api/server.js), like the regex routes there.
  function match(method, pathname){
    if (method === 'GET' && pathname === '/api/challenges') return req => routes['GET /api/challenges'](req);
    if (method === 'POST' && pathname === '/api/challenges') return (req, body) => routes['POST /api/challenges'](req, body);
    const m = /^\/api\/challenges\/([A-Za-z0-9_-]{1,40})\/(join|leave)$/.exec(pathname);
    if (m && method === 'POST') return (req, body) => routes[`POST /api/challenges/:id/${m[2]}`](req, body, { id: m[1] });
    return null;
  }

  return { routes, match, progressFor, finishedCount, TYPES, listFor };
}
module.exports = createChallenges;
createChallenges.progressFor = progressFor;
createChallenges.TYPES = TYPES;

// Pure: the challenges the website shows a member (this month only, no admin fields), from listFor()'s rows.
createChallenges.publicView = function publicView(rows, ym){
  return (rows || []).filter(c => c && c.month === ym).map(c => ({
    id: String(c.id), title: String(c.title || '').slice(0, 80), type: c.type, month: c.month, members: Number(c.members) || 0, joined: !!c.joined,
    progress: c.progress ? { value: c.progress.value, target: c.progress.target, unit: c.progress.unit, pct: c.progress.pct, complete: !!c.progress.complete } : null,
  }));
};
