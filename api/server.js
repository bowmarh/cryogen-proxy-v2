const { zrFetch, zrKeySet } = require('../lib/zrkey');   // ZwiftRacing.app: main key with the spare as backup
const http = require('http');
const ridecap = require('../lib/ridecap');   // social-ride capacity: the first `max` RSVPs are going, the rest are waitlisted
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cadenceOrigin = require('../lib/cadenceOrigin');   // Slice A5: the one extra CORS origin (cadenceclub.coach), Cadence paths only
const tttBoard = require('../lib/tttboard');
const smokeAlert = require('../lib/smokealert');   // one post-deploy failure alert per hour per failing-check set, not one per retry   // TTT TEAM LIST board reading + import planning (converges on double-listed riders)

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'public'); // local dev only; Vercel serves public/ itself

// ── Google Sheets ──────────────────────────────────────────
// Sheets are read through the gviz endpoint, so the sheet must be shared as
// "Anyone with the link can view". Override the ID with the SHEET_ID env var.
const SHEET_ID = process.env.SHEET_ID || '1HvE7eyOYaWYdJL8zj1GoZIxVa5Qhlx1UTdSHcC0VIbw';
const ZRL_SHEET_DEFAULT = '1s8lrYj3f-nD3qSmlA_kaSRJxzvun7-ZJfIl8kR5Pjsc';   // the club's ZRL tracker
const SHEET_TABS = {
  'ttt-sheet': process.env.SHEET_TAB_TTT || 'TEAM LIST',
};

// ── Shared data ────────────────────────────────────────────
// Weekly TTT moved to its own TTT Week feature (/api/ttt).
const SERIES_MAX = { ladder: 30, zrl: 24, dirt: 20, herd: 30 };
const CATS = ['A+', 'A', 'B', 'C', 'D'];
const KEYS = {
  signups: 'cg:signups', // field "<series>|<lowercase name>"
  locks: 'cg:locks',     // field "<series>" -> "1"
  rides: 'cg:rides',     // field "<ride id>" -> ride JSON
  rsvps: 'cg:rsvps',     // field "<ride id>|<lowercase name>"
  rsvpZwid: 'cg:rsvp:zwid', // same field -> the Zwift ID of the SIGNED-IN member who RSVP'd. Private (never sent to a browser): only used to send them a direct message.
  rideSent: 'cg:rides:sent', // field "<ride id>:reminder" -> ISO time, so a ride is announced once
};

const ROLE_PASSWORD_ENV = { admin: 'ADMIN_PASSWORD', mod: 'MOD_PASSWORD' };
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message){ super(message); this.status = status; }
}

// The last good answer to each signed-in GET is kept in memory, per person (the key includes who asked). If storage is over its quota or down,
// the same person is shown that saved copy, marked stale, instead of a red error. It only helps a copy of the app that has already answered them.
const lastGood = new Map();
function rememberGood(key, body){ if (body.length > 400000) return; lastGood.delete(key); lastGood.set(key, { body, at: Date.now() }); if (lastGood.size > 200) lastGood.delete(lastGood.keys().next().value); }
function sendStale(res, saved){
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(saved.body), 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': res._corsOrigin || SITE_ORIGIN, 'X-Stale': '1', 'X-Stale-Age': String(Math.round((Date.now() - saved.at) / 1000)) });
  res.end(saved.body);
}
function sendJSON(res, statusCode, obj){
  const s = JSON.stringify(obj);
  if (statusCode === 200 && res._staleKey) {
    // A page that reports its own sections as unreadable (This week) is a failed read when most of them say storage is down.
    const broken = obj && Array.isArray(obj.problems) && obj.problems.filter(x => /storage error|Shared storage/i.test(String(x))).length >= 3;
    if (broken && lastGood.has(res._staleKey)) return sendStale(res, lastGood.get(res._staleKey));
    if (!broken) rememberGood(res._staleKey, s);
  }
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(s),
    'Cache-Control': 'no-store',
    // Normally the club's own origin; on a Cadence path asked from
    // cadenceclub.coach, route() sets res._corsOrigin so that site (and
    // only that site) can read the answer.
    'Access-Control-Allow-Origin': res._corsOrigin || SITE_ORIGIN,
    'Vary': 'Origin'
  });
  res.end(s);
}

// Reads the path and query of a request with the standard URL class (url.parse is deprecated and
// logged a warning on every request). Leading double slashes are collapsed so they can't be read as a host.
function parseRequestUrl(req){
  try {
    const u = new URL(String(req.url || '/').replace(/^\/{2,}/, '/'), 'http://localhost');
    return { pathname: u.pathname, query: Object.fromEntries(u.searchParams) };
  } catch (e) {
    throw new HttpError(400, 'bad request');
  }
}

function readJSONBody(req, limit = 20000){
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => {
      body += c;
      if (body.length > limit){ reject(new HttpError(413, 'request too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(body || '{}')); } catch (e) { reject(new HttpError(400, 'invalid JSON')); }
    });
    req.on('error', reject);
  });
}

// ── Auth ───────────────────────────────────────────────────
function passwordMatches(given, expected){
  // Compare hashes so the comparison is constant-time regardless of input length.
  const a = crypto.createHash('sha256').update(String(given)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function tokenSecret(){
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  // Derived from the passwords, so changing a password also signs everyone out.
  return crypto.createHash('sha256')
    .update(`cg-session|${process.env.ADMIN_PASSWORD || ''}|${process.env.MOD_PASSWORD || ''}`)
    .digest('hex');
}

function signToken(role, extra = {}, ttlMs = TOKEN_TTL_MS){
  const payload = Buffer.from(JSON.stringify({ ...extra, role, iat: Date.now(), exp: Date.now() + ttlMs })).toString('base64url');
  const sig = crypto.createHmac('sha256', tokenSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function sessionFromRequest(req){
  const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const [payload, sig] = m[1].split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', tokenSecret()).update(payload).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, 'base64url').toString());
    // An owner session is only good while OWNER_PASSWORD is set and unchanged (changing it signs the owner out everywhere).
    if (session.owner === true && (!process.env.OWNER_PASSWORD || session.ov !== require('crypto').createHash('sha256').update(String(process.env.OWNER_PASSWORD)).digest('hex').slice(0, 10))) return null;
    return session.exp > Date.now() ? session : null;
  } catch (e) { return null; }
}

// Staff role ('admin' / 'mod'), or null. A member session is never a staff role.
function roleFromRequest(req){
  const session = sessionFromRequest(req);
  return session && ROLE_PASSWORD_ENV[session.role] ? session.role : null;
}

// A rider who signed in with their cryogen.team account: { zwid, name }, or null.
function memberFromRequest(req){
  const session = sessionFromRequest(req);
  return session && session.role === 'member' && /^\d{1,12}$/.test(String(session.zwid)) && session.name
    ? { zwid: String(session.zwid), name: String(session.name), assoc: session.assoc === true } : null;
}

function memberLoginRequired(){
  return process.env.REQUIRE_MEMBER_LOGIN === '1' || process.env.VERCEL_ENV === 'production';
}

// Who a sign-up / withdrawal / RSVP is for. A signed-in member always acts as themselves.
// Staff and (when member login is not required) guests name the rider in the request.
function identify(req, body){
  const member = memberFromRequest(req);
  if (member) return member;
  if (!roleFromRequest(req) && memberLoginRequired()){
    throw new HttpError(401, 'Please sign in with your cryogen.team account.');
  }
  return {
    name: text(body.name, 'name', 60).replace(/\s+/g, ' '),   // spacing alone never makes a second rider
    zwid: /^\d{1,12}$/.test(String(body.zwid || '')) ? String(body.zwid) : '',
  };
}

function requireRole(req, roles){
  const role = roleFromRequest(req);
  if (!role) throw new HttpError(401, 'Please log in again.');
  if (!roles.includes(role)) throw new HttpError(403, 'Not allowed for your role.');
  const refused = role === 'mod' && req.__scope && volunteerAreas.denial(req);   // a moderator limited to some areas
  if (refused) throw new HttpError(403, refused);
  return role;
}

// ── Abuse limits (counters live in Redis, so every server instance shares them; if Redis is down they fail open) ──
function clientIp(req){
  return String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || 'unknown';
}
async function counter(key, windowSec){
  try { return (await redis([['INCR', key], ['EXPIRE', key, windowSec]]))[0]; } catch (e) { return 0; }
}
async function peek(key){
  try { return Number((await redis([['GET', key]]))[0]) || 0; } catch (e) { return 0; }
}
const LOGIN_WINDOW_SEC = 900;
const loginMaxFails = () => Number(process.env.LOGIN_MAX_FAILS) || 10;
const writesPerMinute = () => Number(process.env.RATE_LIMIT_WRITES_PER_MIN) || 120;

async function handleLogin(req, res){
  const payload = await readJSONBody(req);
  // A personal staff account: username and password.
  if (payload.username !== undefined){
    const failKey = `cg:rl:login:${clientIp(req)}`;
    if (await peek(failKey) >= loginMaxFails()) throw new HttpError(429, 'Too many wrong passwords from this connection. Try again in 15 minutes.');
    const u = typeof payload.password === 'string' ? await staff.verify(String(payload.username), payload.password) : null;
    if (u){
      const step = await authsec.afterPassword({ id: `user:${u.username}`, role: u.role, name: u.name, user: u.username, mustChange: u.mustChange }, { trust: payload.trust });
      return sendJSON(res, 200, step.token ? { role: u.role, name: u.name, token: step.token, mustChange: u.mustChange === true } : { ...step, role: u.role, name: u.name });   // or a second step: the authenticator code (or setting one up)
    }
    await counter(failKey, LOGIN_WINDOW_SEC);
    return sendJSON(res, 401, { error: 'incorrect username or password' });
  }
  if (payload.role === 'owner'){   // the owner: an Administrator session that also carries the owner mark
    const expectedOwner = process.env.OWNER_PASSWORD; if (!expectedOwner) return sendJSON(res, 503, { error: 'login not configured', missing: 'OWNER_PASSWORD' });
    const failKey = `cg:rl:login:${clientIp(req)}`;
    if (await peek(failKey) >= loginMaxFails()) throw new HttpError(429, 'Too many wrong passwords from this connection. Try again in 15 minutes.');
    if (typeof payload.password === 'string' && passwordMatches(payload.password, expectedOwner)){
      const step = await authsec.afterPassword({ id: 'owner', role: 'admin', name: 'Owner' }, { trust: payload.trust });
      return sendJSON(res, 200, step.token ? { role: 'admin', owner: true, token: step.token } : { ...step, role: 'admin', owner: true });
    }
    await counter(failKey, LOGIN_WINDOW_SEC); return sendJSON(res, 401, { error: 'incorrect password' });
  }
  const envName = ROLE_PASSWORD_ENV[payload.role];
  if (!envName) throw new HttpError(400, 'unknown role');
  const expected = process.env[envName];
  if (!expected) return sendJSON(res, 503, { error: 'login not configured', missing: envName });
  // Too many wrong passwords from one address: no more tries (right or wrong) until the window passes.
  const failKey = `cg:rl:login:${clientIp(req)}`;
  if (await peek(failKey) >= loginMaxFails()) throw new HttpError(429, 'Too many wrong passwords from this connection. Try again in 15 minutes.');
  if (typeof payload.password === 'string' && passwordMatches(payload.password, expected)){
    if (await authsec.blockedShared(payload.role)) return sendJSON(res, 403, { error: 'The shared password is switched off. Sign in with your own staff login (or ask the owner for one).' });
    return sendJSON(res, 200, { role: payload.role, token: signToken(payload.role) });
  }
  await counter(failKey, LOGIN_WINDOW_SEC);
  sendJSON(res, 401, { error: 'incorrect password' });
}

// ── Redis (Upstash REST API, as added through the Vercel Marketplace) ──
function redisConfig(){
  // REDIS_REST_URL and REDIS_REST_TOKEN win over the Vercel integration's own KV_REST_API_* settings (which cannot be edited): setting them switches
  // the app to another database, and removing them switches back.
  const base = process.env.REDIS_REST_URL || process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return base && token ? { base: base.replace(/\/$/, ''), token } : null;
}

// Rough daily usage so a quota is seen coming: counted in this process and added to the day's totals on every scheduled run.
// Each running copy of the app counts its own, so the totals are a floor, not an exact bill.
const usage = { redis: 0, discord: 0 };
async function redisRaw(commands){
  if (!commands || !commands.length) return [];   // an empty pipeline is a 400 from Upstash ("ERR empty pipeline request"); nothing to do
  const cfg = redisConfig();
  usage.redis += commands.length;
  // The Upstash REST settings are the normal way in. REDIS_URL (redis:// or rediss://) is used over TCP only when there are no REST settings, or when
  // REDIS_PREFER_TCP=1 says to prefer it: the Vercel Upstash integration adds a REDIS_URL of its own, which must never take over by accident.
  if (process.env.REDIS_URL && (!cfg || process.env.REDIS_PREFER_TCP === '1')){
    try { return await require('../lib/redisclient').pipeline(process.env.REDIS_URL, commands); }
    catch (e){
      if (e && e.name === 'TimeoutError') throw new HttpError(504, 'Shared storage did not answer in time.');
      if (e && e.fromServer) throw new HttpError(502, `storage error: ${e.message}`);
      console.error('Storage (TCP):', e && (e.code || e.message));
      throw new HttpError(502, `Shared storage could not be reached${e && e.code ? ` (${e.code})` : ''}.`);
    }
  }
  if (!cfg) throw new HttpError(503, 'Shared storage is not set up yet.');
  let r;
  try {
    r = await fetch(`${cfg.base}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(8000),   // a stuck connection must fail fast, not hold the request until the platform kills it
    });
  } catch (e) {
    const timedOut = e && e.name === 'TimeoutError', code = e && ((e.cause && (e.cause.code || e.cause.message)) || e.code);
    if (!timedOut) console.error('Storage (REST):', code || (e && e.message));   // the reason shows in the Vercel logs and in the health panel
    throw new HttpError(timedOut ? 504 : 502, timedOut ? 'Shared storage did not answer in time.' : `Shared storage could not be reached${code ? ` (${String(code).slice(0, 60)})` : ''}.`);
  }
  if (!r.ok){
    // Upstash answers with {"error": "..."}: say what it said (it holds no secrets), so a refused request can be told apart from a refused account.
    const detail = String(await r.text().catch(() => '')).replace(/[\u0000-\u001f]/g, ' ').trim();
    let why = detail; try { const j = JSON.parse(detail); why = j && j.error ? String(j.error) : detail; } catch (e) { /* not JSON: use the text */ }
    console.error('Storage (REST) HTTP', r.status, why.slice(0, 200));
    throw new HttpError(502, `storage error (${r.status})${why ? `: ${why.slice(0, 160)}` : ''}`);
  }
  const out = await r.json();
  const failed = out.find(x => x.error);
  if (failed) throw new HttpError(502, `storage error: ${failed.error}`);
  return out.map(x => x.result);
}
// Identical reads within a few seconds are answered from memory (see lib/rediscache.js); REDIS_CACHE_MS=0 turns this off.
const redis = require('../lib/rediscache')(redisRaw, { ttlMs: process.env.REDIS_CACHE_MS === undefined ? 5000 : Number(process.env.REDIS_CACHE_MS) || 0 });

// HGETALL comes back as a flat [field, value, field, value, ...] array.
function pairs(flat){
  const out = [];
  for (let i = 0; i < (flat || []).length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
}

async function loadState(){
  const [signups, locks, rides, rsvps] = await redis([
    ['HGETALL', KEYS.signups], ['HGETALL', KEYS.locks], ['HGETALL', KEYS.rides], ['HGETALL', KEYS.rsvps],
  ]);
  const state = { signups: {}, locks: {}, rides: [], rsvps: {} };
  for (const s of Object.keys(SERIES_MAX)) state.signups[s] = [];
  for (const [field, value] of pairs(signups)){
    const series = field.split('|')[0];
    if (state.signups[series]) state.signups[series].push(JSON.parse(value));
  }
  for (const [series, value] of pairs(locks)) state.locks[series] = value === '1';
  for (const [, value] of pairs(rides)) state.rides.push(JSON.parse(value));
  for (const [field, value] of pairs(rsvps)){
    const rideId = field.slice(0, field.indexOf('|'));
    (state.rsvps[rideId] = state.rsvps[rideId] || []).push(JSON.parse(value));
  }
  for (const list of Object.values(state.signups)) list.sort((a, b) => a.ts.localeCompare(b.ts));
  for (const list of Object.values(state.rsvps)) list.sort((a, b) => a.ts.localeCompare(b.ts));
  return state;
}

// ── Input validation ───────────────────────────────────────
function text(value, field, max, required = true){
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s && required) throw new HttpError(400, `Please enter a ${field}.`);
  if (s.length > max) throw new HttpError(400, `The ${field} is too long (max ${max} characters).`);
  return s;
}

function series(value){
  if (!Object.prototype.hasOwnProperty.call(SERIES_MAX, value)) throw new HttpError(400, 'unknown series');
  return value;
}

function rideId(value){
  const s = String(value == null ? '' : value);
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(s)) throw new HttpError(400, 'invalid ride id');
  return s;
}

function linkOrEmpty(value){
  const s = text(value, 'link', 500, false);
  if (s && !/^https?:\/\//i.test(s)) throw new HttpError(400, 'The link must start with http:// or https://');
  return s;
}

// ── Shared-data routes ─────────────────────────────────────
// Every write returns the full, fresh state so the page can re-render from it.
const DATA_ROUTES = {
  // The sign-up lists carry names and Zwift IDs, so with member login on (the live setting) they are for signed-in people only.
  'GET /api/state': async req => { if (memberLoginRequired() && !roleFromRequest(req) && !memberFromRequest(req)) throw new HttpError(401, 'Please sign in with your cryogen.team account.'); return loadState(); },

  'POST /api/signups': async (req, body) => {
    const s = series(body.series);
    const { name, zwid } = identify(req, body);
    const cat = CATS.includes(body.cat) ? body.cat : 'B';
    const [locked, all] = await redis([['HGET', KEYS.locks, s], ['HKEYS', KEYS.signups]]);
    if (locked === '1') throw new HttpError(409, 'Sign-ups are locked.');
    if (all.filter(f => f.startsWith(`${s}|`)).length >= SERIES_MAX[s]) throw new HttpError(409, 'Event is full.');
    const entry = { name, cat, zwid, ts: new Date().toISOString() };
    const [added] = await redis([['HSETNX', KEYS.signups, `${s}|${name.toLowerCase()}`, JSON.stringify(entry)]]);
    if (!added) throw new HttpError(409, 'Already signed up!');
  },

  'POST /api/signups/remove': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    await redis([['HDEL', KEYS.signups, `${series(body.series)}|${text(body.name, 'name', 60).toLowerCase()}`]]);
  },

  'POST /api/signups/clear': async (req) => {
    requireRole(req, ['admin']);
    await redis([['DEL', KEYS.signups]]);
  },

  'POST /api/locks': async (req, body) => {
    requireRole(req, ['admin']);
    const s = series(body.series);
    await redis([body.locked ? ['HSET', KEYS.locks, s, '1'] : ['HDEL', KEYS.locks, s]]);
  },

  'POST /api/rides': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const date = text(body.date, 'date', 10);
    if (!validDate(date)) throw new HttpError(400, 'The date must be a real date, like 2026-10-28.');
    const ride = {
      id: String(Date.now()),
      title: text(body.title, 'title', 100),
      date,
      time: text(body.time, 'time', 20, false),
      route: text(body.route, 'route', 100, false),
      dist: text(body.dist, 'distance', 30, false),
      pace: text(body.pace, 'pace', 30, false),
      desc: text(body.desc, 'description', 500, false),
      link: linkOrEmpty(body.link),
      max: Math.min(Math.max(parseInt(body.max, 10) || 25, 1), 500),
      cat: text(body.cat, 'category', 20, false) || 'All',
    };
    await redis([['HSET', KEYS.rides, ride.id, JSON.stringify(ride)]]);
  },

  // Staff: who has RSVP'd, as a spreadsheet (CSV): every ride from today on, or one ride (?id=). Formula-looking names are neutralised.
  'GET /api/rides/export': async (req) => {
    requireRole(req, ['admin', 'mod']);
    const id = String(parseRequestUrl(req).query.id || '');
    const state = await loadState();
    const today = new Date().toISOString().slice(0, 10);
    const cell = v => { let t = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const rides = state.rides.filter(r => (id ? r.id === id : r.date >= today)).sort((a, b) => a.date.localeCompare(b.date));
    if (id && !rides.length) throw new HttpError(404, 'That ride was not found.');
    const rows = [['Ride', 'Date', 'Time', 'Rider', 'RSVP made', 'Status']];
    for (const r of rides) {
      const { going, waitlist } = ridecap.split(state.rsvps[r.id], ridecap.maxOf(r));
      for (const x of going) rows.push([r.title, r.date, r.time || '', x.name, x.ts || '', 'Going']);
      waitlist.forEach((x, i) => rows.push([r.title, r.date, r.time || '', x.name, x.ts || '', `Waitlist #${i + 1}`]));
    }
    if (rows.length === 1) throw new HttpError(409, 'Nobody has RSVP\'d yet.');
    return { filename: `rsvps-${id ? 'ride' : 'upcoming'}-${today}.csv`, csv: rows.map(r => r.map(cell).join(',')).join('\n') };
  },

  'POST /api/rides/remove': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const id = rideId(body.id);
    const [fields] = await redis([['HKEYS', KEYS.rsvps]]);
    const rsvpFields = fields.filter(f => f.startsWith(`${id}|`));
    await redis([['HDEL', KEYS.rides, id], ...(rsvpFields.length ? [['HDEL', KEYS.rsvps, ...rsvpFields], ['HDEL', KEYS.rsvpZwid, ...rsvpFields]] : [])]);
  },

  'POST /api/rsvps': async (req, body) => {
    const id = rideId(body.rideId);
    const { name } = identify(req, body);
    const entry = { name, ts: new Date().toISOString() };
    const [added] = await redis([['HSETNX', KEYS.rsvps, `${id}|${name.toLowerCase()}`, JSON.stringify(entry)]]);
    if (!added) throw new HttpError(409, "Already RSVP'd!");
    // Remember which rider this RSVP belongs to so a later waitlist or Ride On message can reach them. Only a signed-in member's own session counts:
    // a guest-typed Zwift ID could point a message at somebody else.
    const m = memberFromRequest(req);
    if (m) await redis([['HSET', KEYS.rsvpZwid, `${id}|${name.toLowerCase()}`, m.zwid]]);
    // Staff signing a rider up from the roster pick that rider's Zwift ID, so reminders and the waitlist reach them too.
    else if (['admin', 'mod'].includes(roleFromRequest(req)) && /^\d{1,12}$/.test(String(body.zwid || ''))) await redis([['HSET', KEYS.rsvpZwid, `${id}|${name.toLowerCase()}`, String(body.zwid)]]);
  },

  // Bring a friend: a going member adds one +1 guest. The guest takes a place (and waits if the ride is full) and goes when the member does.
  'POST /api/rsvps/guest': async (req, body) => {
    const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
    const id = rideId(body.rideId), guest = text(body.guest, 'friend\'s name', 40).replace(/\s+/g, ' ');
    const [mine] = await redis([['HGET', KEYS.rsvps, `${id}|${m.name.toLowerCase()}`]]);
    if (!mine) throw new HttpError(400, 'RSVP yourself first, then you can bring a friend.');
    const entry = { name: `${guest} (+1 ${m.name})`, ts: new Date().toISOString() };
    const [added] = await redis([['HSETNX', KEYS.rsvps, `${id}|+1:${m.zwid}`, JSON.stringify(entry)]]);
    if (!added) throw new HttpError(409, 'You already have a friend coming. Take them off first to swap.');
    return { name: entry.name };
  },
  'POST /api/rsvps/guest/remove': async (req, body) => {
    const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
    await redis([['HDEL', KEYS.rsvps, `${rideId(body.rideId)}|+1:${m.zwid}`]]);
  },

  'POST /api/rsvps/cancel': async (req, body) => {
    const id = rideId(body.rideId), { name } = identify(req, body);
    // If a going rider cancels a full ride, the first waitlisted rider moves up automatically; say so in the club channel.
    let moved = null, ride = null;
    try {
      const state = await loadState();
      ride = state.rides.find(r => r.id === id) || null;
      if (ride) moved = ridecap.promotedOnCancel(state.rsvps[id], name, ridecap.maxOf(ride));
    } catch (e) { console.error('Waitlist check:', e.message); }
    const cm = memberFromRequest(req);
    await redis([['HDEL', KEYS.rsvps, `${id}|${name.toLowerCase()}`], ['HDEL', KEYS.rsvpZwid, `${id}|${name.toLowerCase()}`], ...(cm ? [['HDEL', KEYS.rsvps, `${id}|+1:${cm.zwid}`]] : [])]);   // a member who drops out takes their +1 with them
    if (moved) {
      await discord('public', { content: `🎉 **${discordEscape(moved.name)}** moves up from the waitlist and is now riding **${discordEscape(ride.title)}** (${ride.date}${ride.time ? ` at ${discordEscape(ride.time)}` : ''}).` })
        .catch(e => console.error('Waitlist post:', e.message));
      // Tell the rider personally (when automatic messages are on, their Discord/phone is linked, and they have not switched social-ride messages off).
      try {
        const [zw] = await redis([['HGET', KEYS.rsvpZwid, `${id}|${moved.name.toLowerCase()}`]]);
        if (zw) await comms.notify(zw, `🎉 A place opened up on "${ride.title}" (${ride.date}${ride.time ? ` at ${ride.time}` : ''}): you are off the waitlist and riding! Details: ${SITE_URL} → Social Rides.`, { kind: 'rides', key: `waitlist:${id}:${zw}` });
      } catch (e) { console.error('Waitlist message:', e.message); }
    }
  },
};

// ── TTT week ───────────────────────────────────────────────
// One "current week" plus an archive of past weeks. Riders sign up, staff assign
// them to teams, then publish the line-ups for everyone to see.
const TTT_KEYS = {
  week: 'cg:ttt:week',         // JSON {id, title, date, open, published, teams:[{id,name,level,zone,max}]}
  signups: 'cg:ttt:signups',   // field "<lowercase name>" -> signup JSON
  assign: 'cg:ttt:assign',     // field "<lowercase name>" -> JSON array of team ids
  archive: 'cg:ttt:archive',   // field "<week id>" -> snapshot JSON
  sent: 'cg:ttt:sent',         // field "<week id>:<event>" -> ISO time; makes scheduled events fire once
  last: 'cg:ttt:last',         // field "<zwid, or lowercase name>" -> the settings of that rider's last available sign-up (for "run it back")
};
const TTT_STYLES = ['race', 'casual'];
const TTT_TEAM_MAX = 6; // default riders per team
// Starting teams, taken from the club's TEAM LIST sheet. Staff can edit them in the dashboard.
const DEFAULT_TTT_TEAMS = [
  ['Hawks', 'Latte', 'Zone 22'], ['Magpies', 'Latte+', 'Zone 22'], ['Kites', 'Mocha', 'Zone 22'],
  ['Buzzards', 'Frappe', 'Zone 15'], ['Kestrels', 'Frappe', 'Zone 9'], ['Kawaus', 'Latte+', 'Zone 9'],
  ['Snow Geese', 'Latte+', 'Zone 8'], ['Owls', 'Mocha', 'Zone 8'], ['Crows', 'Latte', 'Zone 30'],
].map(([name, level, zone]) => ({ id: teamId(name), name, level, zone, max: TTT_TEAM_MAX }));

function teamId(name){
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'team';
}

function parseTeams(list){
  if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'Add at least one team.');
  if (list.length > 40) throw new HttpError(400, 'Too many teams (max 40).');
  const seen = new Set();
  return list.map(t => {
    const name = text(t && t.name, 'team name', 40);
    const id = teamId(name);
    if (seen.has(id)) throw new HttpError(400, `Two teams are called "${name}".`);
    seen.add(id);
    return {
      id, name,
      level: text(t.level, 'team level', 30, false),
      zone: text(t.zone, 'team zone', 30, false),
      max: Math.min(Math.max(parseInt(t.max, 10) || TTT_TEAM_MAX, 1), 20),
    };
  });
}

// ── TTT schedule (UK time) ─────────────────────────────────
// Race is on the week's date. Sign-ups close CLOSE_DAYS_BEFORE days earlier at CLOSE_TIME,
// a reminder goes out 24h before that, and the next week starts the day after the race.
const TTT_TZ = 'Europe/London';
const TTT_CLOSE_DAYS_BEFORE = 2;   // the TTT is on a Thursday: sign-ups close on the Tuesday evening
const TTT_CLOSE_HOUR = 19;         // 7pm
const TTT_NEXT_WEEK_HOUR = 9;      // 9am the day after the race
const DAY_MS = 24 * 60 * 60 * 1000;
const SITE_URL = process.env.SITE_URL || 'https://club.cryogen.team';
const SITE_ORIGIN = new URL(SITE_URL).origin;

function addDays(ymd, n){
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10);
}

function ukOffsetMinutes(ms){
  const name = new Intl.DateTimeFormat('en-GB', { timeZone: TTT_TZ, timeZoneName: 'shortOffset' })
    .formatToParts(new Date(ms)).find(p => p.type === 'timeZoneName').value; // "GMT" or "GMT+1"
  const m = /GMT([+-]\d+)?(?::(\d+))?/.exec(name);
  return m && m[1] ? Number(m[1]) * 60 + Math.sign(Number(m[1])) * Number(m[2] || 0) : 0;
}

// UK wall-clock time on a given date -> UTC milliseconds (handles BST/GMT).
function ukTime(ymd, hour){
  const [y, m, d] = ymd.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, 0);
  return guess - ukOffsetMinutes(guess - ukOffsetMinutes(guess) * 60000) * 60000;
}

function ukLabel(ms){
  return new Date(ms).toLocaleString('en-GB', { timeZone: TTT_TZ, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' UK';
}

function weekTitle(ymd){
  return `Weekly TTT · ${new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}`;
}

function scheduleFor(week){
  const closesAt = week.closesAt ? Date.parse(week.closesAt) : null;
  return {
    closesAt,
    remindAt: closesAt ? closesAt - DAY_MS : null,
    nextWeekAt: ukTime(addDays(week.date, 1), TTT_NEXT_WEEK_HOUR),
  };
}

// ── Discord ────────────────────────────────────────────────
// Posts via channel webhooks: DISCORD_WEBHOOK_PUBLIC (club channel) and DISCORD_WEBHOOK_ADMIN (private admin channel) for the
// TTT. The ZRL has its own pair, DISCORD_WEBHOOK_ZRL_PUBLIC and DISCORD_WEBHOOK_ZRL_ADMIN, and uses the TTT ones when they are
// not set. A missing webhook just means that message isn't sent.
const DISCORD_HOOKS = {
  public: ['DISCORD_WEBHOOK_PUBLIC'],
  admin: ['DISCORD_WEBHOOK_ADMIN'],
  'zrl-public': ['DISCORD_WEBHOOK_ZRL_PUBLIC', 'DISCORD_WEBHOOK_PUBLIC'],
  'zrl-admin': ['DISCORD_WEBHOOK_ZRL_ADMIN', 'DISCORD_WEBHOOK_ADMIN'],
  ladder: ['DISCORD_WEBHOOK_LADDER', 'DISCORD_WEBHOOK_PUBLIC'],
  'ladder-admin': ['DISCORD_WEBHOOK_LADDER_ADMIN', 'DISCORD_WEBHOOK_ADMIN'],
  drs: ['DISCORD_WEBHOOK_DRS', 'DISCORD_WEBHOOK_PUBLIC'],
  'drs-admin': ['DISCORD_WEBHOOK_DRS_ADMIN', 'DISCORD_WEBHOOK_ADMIN'],
  comms: ['DISCORD_WEBHOOK_COMMS', 'DISCORD_WEBHOOK_PUBLIC'],
};
// DISCORD_REDIRECT_ALL: one webhook URL that takes every channel post (club, captains, ZRL, ladder, DIRT, comms, admin) while the club is being set up, each
// marked with the channel it would have gone to. Remove the variable to send posts to their own channels again. Member direct messages are not affected.
function hookFor(channel, payload){
  const all = process.env.DISCORD_REDIRECT_ALL;
  if (all) return { hook: all, payload: { ...payload, content: `📍 *[would go to: ${channel}]*${payload && payload.content ? '\n' + payload.content : ''}`.slice(0, 2000) } };
  return { hook: (DISCORD_HOOKS[channel] || DISCORD_HOOKS.public).map(k => process.env[k]).find(Boolean), payload };
}
const discordEscape = t => String(t == null ? '' : t).replace(/([\\*_~`|>\[\]])/g, '\\$1');

const USAGE_KEY = 'cg:usage', REDIS_DAILY_LIMIT = () => Number(process.env.REDIS_DAILY_LIMIT) || 16000;
const usageDay = () => new Date().toISOString().slice(0, 10);
async function flushUsage(){
  const r = usage.redis, d = usage.discord; usage.redis = 0; usage.discord = 0;
  if (!r && !d) return [];
  const day = usageDay(), month = day.slice(0, 7);
  const out = await redis([['HINCRBY', USAGE_KEY, `${day}:redis`, r + 1], ['HINCRBY', USAGE_KEY, `${day}:discord`, d], ['HINCRBY', USAGE_KEY, `m:${month}`, r + 1]]);
  // Told to the admin channel once per month at 70% and again at 90% of the storage plan's monthly limit (counts are a floor).
  const limit = REDIS_MONTHLY_LIMIT(), used = Number(out[2]) || 0;
  for (const pct of [90, 70]) if (used >= limit * pct / 100) {
    const [claimed] = await redis([['HSETNX', 'cg:alerts:quota', `${month}:${pct}`, new Date().toISOString()]]);
    if (claimed) await discord('admin', { content: `📈 **Storage quota:** about ${Math.round(used / limit * 100)}% of this month's ${limit.toLocaleString('en-GB')} storage commands are used (${used.toLocaleString('en-GB')}). If it runs out, pages show saved data and nothing new saves. Check the Upstash plan.` }).catch(() => {});
    break;
  }
  return [];
}
const REDIS_MONTHLY_LIMIT = () => Number(process.env.REDIS_MONTHLY_LIMIT) || 500000;
const OUTBOX_KEY = 'cg:outbox', OUTBOX_MAX = 50, OUTBOX_TRIES = 5, OUTBOX_AGE_MS = 24 * 3600000;
async function sendHook(hook, payload){
  try {
    const r = await fetch(hook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Never let rider-entered text ping @everyone, roles or users.
      body: JSON.stringify({ username: process.env.STAGING === '1' ? '[STAGING] CRYO-GEN TTT' : 'CRYO-GEN TTT', allowed_mentions: { parse: [] }, ...payload }),
      signal: AbortSignal.timeout(4000),
    });
    if (r.ok) return { ok: true };
    let wait = 0;
    if (r.status === 429) { try { wait = Number((await r.json()).retry_after) * 1000 || 0; } catch (e) { /* no body */ } }
    return { ok: false, status: r.status, transient: r.status === 429 || r.status >= 500, wait };
  } catch (e) {
    return { ok: false, status: 0, transient: true, wait: 0, error: e.message };
  }
}
// A post that hits a hiccup (Discord busy, a timeout) is tried once more straight away; if it still fails it goes in the outbox and the
// scheduled run keeps trying for up to a day. A bad hook (a 4xx other than "slow down") is not retried: that needs a person.
async function discord(channel, payload, opts = {}){
  if (process.env.VERCEL_ENV === 'preview' && process.env.ALLOW_OUTBOUND !== '1') return false;   // a preview deployment posts nothing to the club's Discord
  feed.add(channel, payload).catch(() => {});   // the bell keeps the public ones too (admin channels are never kept)
  const { hook, payload: out } = hookFor(channel, payload);
  if (!hook) return false;
  let r = await sendHook(hook, out);
  if (!r.ok && r.transient) { await new Promise(ok => setTimeout(ok, Math.min(r.wait || 400, 1500))); r = await sendHook(hook, out); }
  usage.discord++;
  if (r.ok) return true;
  console.error(`Discord ${channel} webhook failed: ${r.status || r.error}`);
  if (r.transient && !opts.noQueue) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    await redis([['HSET', OUTBOX_KEY, id, JSON.stringify({ channel, payload, tries: 1, at: Date.now() })]]).catch(() => {});
  }
  return false;
}
// Run from the schedule: send what is waiting, drop what is a day old or has failed five times, and tell the admin channel once about the drops.
async function flushOutbox(){
  const [all] = await redis([['HGETALL', OUTBOX_KEY]]);
  const entries = [];
  for (let i = 0; i < (all || []).length; i += 2) { try { entries.push([all[i], JSON.parse(all[i + 1])]); } catch (e) { await redis([['HDEL', OUTBOX_KEY, all[i]]]); } }
  entries.sort((a, b) => a[1].at - b[1].at);
  let sent = 0; const dropped = [];
  for (const [id, e] of entries.slice(0, OUTBOX_MAX)) {
    const { hook, payload: out } = hookFor(e.channel, e.payload);
    const r = hook ? await sendHook(hook, out) : { ok: false, transient: false };
    if (r.ok) { await redis([['HDEL', OUTBOX_KEY, id]]); sent++; continue; }
    e.tries++;
    if (!r.transient || e.tries > OUTBOX_TRIES || Date.now() - e.at > OUTBOX_AGE_MS) { await redis([['HDEL', OUTBOX_KEY, id]]); dropped.push(e); }
    else await redis([['HSET', OUTBOX_KEY, id, JSON.stringify(e)]]);
  }
  if (dropped.length) await discord('admin', { content: `📭 ${dropped.length} Discord message${dropped.length === 1 ? '' : 's'} could not be delivered and ${dropped.length === 1 ? 'was' : 'were'} dropped (first: "${discordEscape(String((dropped[0].payload && dropped[0].payload.content) || '').slice(0, 80))}"). Check the webhook for the ${dropped[0].channel} channel.` }, { noQueue: true });
  return sent ? [`Outbox: sent ${sent} waiting message${sent === 1 ? '' : 's'}`] : [];
}

const teamLabel = t => [t.level, t.zone].filter(Boolean).join(' · ');

function postSignupsOpen(week){
  const close = week.closesAt ? `\nSign-ups close **${ukLabel(Date.parse(week.closesAt))}**.` : '';
  return discord('public', {
    content: `📣 **TTT sign-ups are open — ${discordEscape(week.title)}**\nSign up at ${SITE_URL} → 🏁 TTT Week.\nRode last week? Tap **🔁 Run it back** there to sign up with the same settings in one go.${close}`,
    embeds: [{ title: 'Teams this week', color: 0x00d4ff,
      description: week.teams.map(t => `**${discordEscape(t.name)}** — ${discordEscape(teamLabel(t))} (max ${t.max})`).join('\n').slice(0, 4000) }],
  });
}

function postReminder(week, signups){
  const n = signups.filter(s => s.available).length;
  return discord('public', {
    content: `⏰ **Last day to sign up for ${discordEscape(week.title)}** — ${n} rider${n === 1 ? '' : 's'} signed up so far.\nSign-ups close **${ukLabel(Date.parse(week.closesAt))}**: ${SITE_URL}\nSame as last week? Tap **🔁 Run it back** on the TTT Week page.`,
  });
}

// Race-day summary for the staff channel: teams racing, those under four riders, those with no captain, line-ups not published, and available
// riders who are in no team.
function postTttDigest(week, signups, assign){
  const n = {};
  for (const ids of Object.values(assign || {})) for (const id of ids) n[id] = (n[id] || 0) + 1;
  const racing = week.teams.filter(t => n[t.id]);
  const short = racing.filter(t => n[t.id] < 4).map(t => `${discordEscape(t.name)} (${n[t.id]})`);
  const noCaptain = racing.filter(t => !(week.captains || {})[t.id]).map(t => discordEscape(t.name));
  const unplaced = signups.filter(s => s.available && !(assign[s.name.toLowerCase()] || []).length).length;
  const lines = [`📅 **${discordEscape(week.title)}: race day**`, `• ${racing.length} team${racing.length === 1 ? '' : 's'} racing`,
    week.published ? '• ✅ Line-ups are published' : '• ⚠️ The line-ups are not published yet'];
  if (short.length) lines.push(`• ⚠️ Under 4 riders: ${short.join(', ')}`);
  if (noCaptain.length) lines.push(`• ⭐ No captain yet: ${noCaptain.join(', ')}`);
  if (unplaced) lines.push(`• ${unplaced} available rider${unplaced === 1 ? ' is' : 's are'} in no team`);
  lines.push(`${SITE_URL} → 🏁 TTT Week`);
  return discord('admin', { content: lines.join('\n') });
}
function postClosed(week, signups, assign, auto){
  const avail = signups.filter(s => s.available);
  const unplaced = avail.filter(s => !(assign[s.name.toLowerCase()] || []).length).length;
  const extra = auto ? [`🤖 Teams suggested automatically: ${auto.placed} placed${auto.merged && auto.merged.length ? `, ${auto.merged.length} moved out of a team that was too small` : ''}.`,
    auto.short.length ? `⚠️ Under 4 riders: ${auto.short.join(', ')}` : '', auto.noCaptain.length ? `⭐ No captain yet: ${auto.noCaptain.join(', ')}` : '', auto.unplaced.length ? `❌ Could not fit: ${auto.unplaced.join(', ')}` : '', auto.outside.length ? `↔️ Outside their choices: ${auto.outside.join(', ')}` : ''].filter(Boolean).join('\n') + '\n' : '';
  return Promise.all([
    discord('public', { content: `🔒 Sign-ups for **${discordEscape(week.title)}** are closed — ${avail.length} rider${avail.length === 1 ? '' : 's'}. Line-ups coming soon.` }),
    discord('admin', { content: `🛠️ **${discordEscape(week.title)}**: sign-ups closed — ${avail.length} available, ${unplaced} not yet in a team.\n${extra}${auto ? 'Check the teams and publish' : 'Build and publish the teams'}: ${SITE_URL} → 🏁 TTT Week` }),
  ]);
}

function postLineups(week, signups, assign){
  const captains = captainsOf({ week, assign });
  const byTeam = Object.fromEntries(week.teams.map(t => [t.id, []]));
  for (const s of signups) for (const id of assign[s.name.toLowerCase()] || []) if (byTeam[id]) byTeam[id].push(s);
  return discord('public', {
    content: `🏁 **Line-ups published — ${discordEscape(week.title)}**\nFull details: ${SITE_URL} → 🏁 TTT Week`
      + (() => { const w = waitlistOf({ week, signups, assign }); return w.length ? `\n⏳ Waitlist: ${w.map(s => discordEscape(s.name)).join(', ')}` : ''; })(),
    embeds: [{ color: 0x10b981, fields: week.teams.slice(0, 25).map(t => ({
      name: `${t.name} · ${teamLabel(t)} (${byTeam[t.id].length}/${t.max})`.slice(0, 256),
      value: (byTeam[t.id].map(s => {
        const cap = captains[t.id] === s.name.toLowerCase();
        return `${cap ? '⭐ ' : ''}${s.cat ? `[${s.cat}] ` : ''}${discordEscape(s.name)}${cap ? ' (captain)' : ''}`;
      }).join('\n') || '—').slice(0, 1024),
      inline: true,
    })) }],
  });
}

async function loadTtt(){
  const [week, signups, assign, archiveIds] = await redis([
    ['GET', TTT_KEYS.week], ['HGETALL', TTT_KEYS.signups], ['HGETALL', TTT_KEYS.assign], ['HKEYS', TTT_KEYS.archive],
  ]);
  return {
    week: week ? JSON.parse(week) : null,
    signups: pairs(signups).map(([, v]) => JSON.parse(v)).sort((a, b) => a.ts.localeCompare(b.ts)),
    assign: Object.fromEntries(pairs(assign).map(([k, v]) => [k, JSON.parse(v)])),
    archive: archiveIds.sort().reverse(),
  };
}

// What a given role may see: comments are staff-only, and line-ups stay hidden until published.
function tttView(data, role){
  const staff = role === 'admin' || role === 'mod';
  const showLineups = staff || (data.week && data.week.published);
  return {
    week: data.week,
    signups: data.signups.map(s => (staff ? s : { ...s, comments: undefined })),
    assign: showLineups ? data.assign : {},
    captains: showLineups ? captainsOf(data) : {},
    waitlist: data.week && (data.week.published || staff) ? waitlistOf(data).map(s => s.name) : [],
    archive: data.archive,
    role: role || null,
  };
}

async function requireWeek(){
  const data = await loadTtt();
  if (!data.week) throw new HttpError(409, 'No TTT week has been started yet.');
  return data;
}

async function weekWith(changes){
  const data = await requireWeek();
  const week = { ...data.week, ...changes };
  await redis([['SET', TTT_KEYS.week, JSON.stringify(week)]]);
}

// Results to Discord: one club-channel message listing every team whose result was just entered for
// the first time. Corrections to an existing result stay quiet.
const hasResult = r => Boolean(r && (r.dnf || r.position || r.time));
const newResultIds = (before, after) => Object.keys(after).filter(id => hasResult(after[id]) && !hasResult((before || {})[id]));
const ordinalWord = n => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th'}`;
const resultWords = r => (r.dnf ? 'DNF' : [r.position ? `${ordinalWord(r.position)}${r.of ? ` of ${r.of}` : ''}` : '', r.time].filter(Boolean).join(' · '));
const MEDALS = ['🥇', '🥈', '🥉'];

function postResults(week, signups, assign, teamIds){
  const names = new Map(signups.map(s => [s.name.toLowerCase(), s.name]));
  const rows = week.teams.filter(t => teamIds.includes(t.id)).map(t => ({ t, r: week.results[t.id] }))
    .sort((a, b) => (Boolean(a.r.dnf) - Boolean(b.r.dnf)) || ((a.r.position || 9999) - (b.r.position || 9999)) || String(a.r.time).localeCompare(String(b.r.time)));
  const build = withRiders => rows.map(({ t, r }) => {
    const medal = !r.dnf && r.position >= 1 && r.position <= 3 ? MEDALS[r.position - 1] : '🏁';
    const link = r.link && !/[<>\s]/.test(r.link) ? ` · [results](<${r.link}>)` : '';
    const captain = (week.captains || {})[t.id];
    const riders = Object.entries(assign || {}).filter(([, ids]) => ids.includes(t.id))
      .map(([k]) => `${k === captain ? '⭐ ' : ''}${discordEscape(names.get(k) || k)}`);
    return `${medal} **${discordEscape(t.name)}** — ${resultWords(r)}${link}` + (withRiders && riders.length ? `\n      ${riders.join(', ')}` : '');
  }).join('\n');
  const head = `🏁 **Results — ${discordEscape(week.title)}**\n`;
  let body = build(true);
  if (head.length + body.length > 1900) body = build(false); // drop the rider lists before cutting anything
  return discord('public', { content: (head + body).slice(0, 1990) });
}

// Team results are typed in by staff after the race and stored on the week (current or archived).
function parseResults(body, teams){
  const out = {};
  for (const t of teams){
    const r = (body && body[t.id]) || {};
    const time = text(r.time, `${t.name} time`, 12, false);
    if (time && !/^(\d{1,2}:)?\d{1,2}:\d{2}(\.\d{1,3})?$/.test(time)) throw new HttpError(400, `${t.name}: time must look like 24:31 or 1:02:05.`);
    const position = r.position === '' || r.position == null ? null : parseInt(r.position, 10);
    const of = r.of === '' || r.of == null ? null : parseInt(r.of, 10);
    if (position !== null && !(position >= 1 && position <= 9999)) throw new HttpError(400, `${t.name}: position must be a number.`);
    if (of !== null && !(of >= 1 && of <= 9999)) throw new HttpError(400, `${t.name}: number of teams must be a number.`);
    if (position !== null && of !== null && position > of) throw new HttpError(400, `${t.name}: position can't be higher than the number of teams.`);
    const link = linkOrEmpty(r.link);
    const dnf = r.dnf === true;
    if (time || position !== null || link || dnf) out[t.id] = { time, position, of, link, dnf };
  }
  return out;
}

const TTT_ROUTES = {
  'GET /api/ttt': async () => {},

  // Staff: the TTT thank-you for the current season (or every week if no season is set): team wins, riders with the most podiums, and who rode the most weeks.
  'GET /api/ttt/recognition': async req => { requireRole(req, ['admin', 'mod']); return tttRecognition(); },
  'POST /api/ttt/post-recognition': async req => {
    requireRole(req, ['admin', 'mod']);
    const r = await tttRecognition();
    const [claimed] = await redis([['HSETNX', TTT_KEYS.sent, `recognition:${Math.floor(Date.now() / 300000)}`, new Date().toISOString()]]);
    if (!claimed) throw new HttpError(429, 'That was posted a moment ago.');
    for (const m of r.messages) await discord('public', { content: m });
    return { posted: r.messages.length };
  },

  'POST /api/ttt/results': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const weekId = String(body.weekId || '');
    const current = await loadTtt();
    if (current.week && current.week.id === weekId){
      const results = parseResults(body.results, current.week.teams);
      await weekWith({ results });
      const fresh = newResultIds(current.week.results, results);
      if (fresh.length) await postResults({ ...current.week, results }, current.signups, current.assign, fresh);
      return;
    }
    // Results usually arrive after the Thursday rollover, so archived weeks can be updated too.
    const [snap] = await redis([['HGET', TTT_KEYS.archive, weekId]]);
    if (!snap) throw new HttpError(404, 'That week was not found.');
    const data = JSON.parse(snap);
    const results = parseResults(body.results, data.week.teams);
    const fresh = newResultIds(data.week.results, results);
    data.week = { ...data.week, results };
    await redis([['HSET', TTT_KEYS.archive, weekId, JSON.stringify(data)]]);
    if (fresh.length) await postResults(data.week, data.signups || [], data.assign || {}, fresh);
    return tttView({ ...data, archive: current.archive }, roleFromRequest(req));
  },

  'GET /api/ttt/archive': async (req) => {
    const id = String(parseRequestUrl(req).query.id || '');
    const [snap] = await redis([['HGET', TTT_KEYS.archive, id]]);
    if (!snap) throw new HttpError(404, 'That week is not in the archive.');
    const data = JSON.parse(snap);
    return tttView({ ...data, archive: [] }, roleFromRequest(req));
  },

  // Staff: ask the club for riders: how many teams are short and who has signed up so far. While sign-ups are open, once a day.
  'POST /api/ttt/recruit': async (req) => {
    requireRole(req, ['admin', 'mod']);
    const { week } = await requireWeek();
    if (!week.open) throw new HttpError(409, 'Sign-ups are closed. Reopen them before asking for riders.');
    const day = new Date().toISOString().slice(0, 10);
    const [claimed] = await redis([['HSETNX', TTT_KEYS.sent, `${week.id}:recruit:${day}`, new Date().toISOString()]]);
    if (!claimed) throw new HttpError(429, 'A message asking for riders was already posted today.');
    const data = await loadTtt();
    const n = {};
    for (const ids of Object.values(data.assign)) for (const id of ids) n[id] = (n[id] || 0) + 1;
    const short = week.teams.filter(t => n[t.id] && n[t.id] < 4);
    const available = data.signups.filter(s => s.available).length;
    await discord('public', { content: `🚴 **${discordEscape(week.title)}: we need more riders!**\n${available} signed up so far${short.length ? `, and ${short.length} team${short.length === 1 ? ' is' : 's are'} short of riders` : ''}. Every team needs at least four.\nSign up in a minute: ${SITE_URL} → 🏁 TTT Week` });
    return { posted: true, available, short: short.length };
  },

  // Staff: a spreadsheet (CSV) of this week's line-ups, or the season's results. Cells that look like formulas are neutralised.
  'GET /api/ttt/export': async (req) => {
    requireRole(req, ['admin', 'mod']);
    const q = parseRequestUrl(req).query;
    const cell = v => { let t = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const rows = [];
    if (q.kind === 'results') {
      const [data, seasons] = await Promise.all([loadTtt(), loadSeasons()]);
      const choices = seasonChoices(seasons, data.archive);
      const choice = choices.find(c => c.id === (q.season || choices[choices.length - 1].id));
      if (!choice) throw new HttpError(404, 'That season does not exist.');
      const ids = data.archive.filter(id => inSeason(id, choice)).slice(0, SEASON_MAX_WEEKS);
      const snaps = ids.length ? (await redis(ids.map(id => ['HGET', TTT_KEYS.archive, id]))).map(x => (x ? JSON.parse(x) : null)) : [];
      if (data.week && inSeason(data.week.date, choice) && Object.keys(data.week.results || {}).length) snaps.unshift({ week: data.week, signups: data.signups, assign: data.assign });
      rows.push(['Date', 'Week', 'Team', 'Level', 'Zone', 'Position', 'Time', 'Did not finish', 'Captain', 'Riders']);
      for (const w of seasonSummary(snaps).weeks.slice().reverse()) for (const t of w.teams) {
        if (!t.result) continue;
        rows.push([w.date, w.title, t.name, t.level || '', t.zone || '', t.result.dnf ? '' : (t.result.position || ''), t.result.time || '', t.result.dnf ? 'yes' : '', t.captain || '', t.riders.join('; ')]);
      }
      if (rows.length === 1) throw new HttpError(409, 'There are no results to export yet.');
      return { filename: `ttt-results-${String(choice.name).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'all'}.csv`, csv: rows.map(r => r.map(cell).join(',')).join('\n') };
    }
    const { week, signups, assign } = await requireWeek();
    const names = new Map(signups.map(s => [s.name.toLowerCase(), s.name]));
    rows.push(['Team', 'Level', 'Zone', 'Rider', 'Captain', 'Double-up']);
    for (const t of week.teams) for (const [k, ids] of Object.entries(assign)) if (ids.includes(t.id)) {
      rows.push([t.name, t.level || '', t.zone || '', names.get(k) || k, (week.captains || {})[t.id] === k ? 'yes' : '', ids.length > 1 ? 'yes' : '']);
    }
    if (rows.length === 1) throw new HttpError(409, 'No riders are in teams yet.');
    return { filename: `ttt-lineups-${week.date}.csv`, csv: rows.map(r => r.map(cell).join(',')).join('\n') };
  },

  'GET /api/ttt/season': async (req) => {
    const [data, seasons] = await Promise.all([loadTtt(), loadSeasons()]);
    const choices = seasonChoices(seasons, data.archive);
    const wanted = parseRequestUrl(req).query.season || choices[choices.length - 1].id; // default: the latest season
    const choice = choices.find(c => c.id === wanted);
    if (!choice) throw new HttpError(404, 'That season does not exist.');
    const ids = data.archive.filter(id => inSeason(id, choice)).slice(0, SEASON_MAX_WEEKS);
    const snaps = ids.length ? (await redis(ids.map(id => ['HGET', TTT_KEYS.archive, id]))).map(x => (x ? JSON.parse(x) : null)) : [];
    // This week counts once results have been entered, even before it rolls over.
    if (data.week && inSeason(data.week.date, choice) && Object.keys(data.week.results || {}).length) {
      snaps.unshift({ week: data.week, signups: data.signups, assign: data.assign });
    }
    return { ...seasonSummary(snaps), season: choice, seasons: choices };
  },

  'POST /api/ttt/seasons': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const name = text(body.name, 'season name', 40);
    const start = String(body.start || '');
    if (!validDate(start)) throw new HttpError(400, 'The start date must be a real date, like 2026-10-28.');
    const seasons = await loadSeasons();
    const last = seasons[seasons.length - 1];
    if (last && start <= last.start) throw new HttpError(409, `A new season must start after ${last.name} (${last.start}).`);
    seasons.push({ id: start, name, start });
    await redis([['SET', SEASONS_KEY, JSON.stringify(seasons)]]);
    const data = await loadTtt();
    return { seasons: seasonChoices(seasons, data.archive) };
  },

  'POST /api/ttt/seasons/remove': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const seasons = await loadSeasons();
    const kept = seasons.filter(x => x.id !== String(body.id || ''));
    if (kept.length === seasons.length) throw new HttpError(404, 'That season does not exist.');
    await redis([kept.length ? ['SET', SEASONS_KEY, JSON.stringify(kept)] : ['DEL', SEASONS_KEY]]);
    const data = await loadTtt();
    return { seasons: seasonChoices(kept, data.archive) }; // its weeks fall back into the season before it
  },

  'GET /api/ttt/mine': async (req) => {
    const member = memberFromRequest(req);
    if (!member) throw new HttpError(401, 'Sign in with your cryogen.team account to see your status.');
    const data = await loadTtt();
    const ids = data.archive.slice(0, MY_TTT_HISTORY);
    const snaps = ids.length ? await redis(ids.map(id => ['HGET', TTT_KEYS.archive, id])) : [];
    const own = data.signups.find(s => s.zwid === member.zwid);   // may be under another spelling of their name
    const out = myTttStatus(data, (own ? own.name : member.name).toLowerCase(), snaps.map(x => (x ? JSON.parse(x) : null)));
    const last = data.week ? await lastSettings(data, member, data.week) : null;
    if (last) out.repeat = { style: last.style, doubleUp: last.doubleUp, captain: last.captain, preferred: last.preferred.map(id => (data.week.teams.find(t => t.id === id) || { name: id }).name), same: !!own && own.available && own.style === last.style && own.doubleUp === last.doubleUp && own.captain === last.captain && JSON.stringify([...(own.preferred || [])].sort()) === JSON.stringify([...last.preferred].sort()) };
    return out;
  },

  'POST /api/ttt/signup': async (req, body) => {
    const { week } = await requireWeek();
    if (!week.open) throw new HttpError(409, 'TTT sign-ups are closed for this week.');
    const who = identify(req, body);
    const { zwid } = who;
    // One rider is one Zwift ID: if this rider already signed up under another spelling of their name, update that
    // sign-up (keeping its name, and so its team places) instead of creating a second one.
    const data = await loadTtt();
    const twin = zwid && data.signups.find(s => s.zwid === zwid);
    const name = twin ? twin.name : who.name;
    const teamIds = new Set(week.teams.map(t => t.id));
    const preferred = (Array.isArray(body.preferred) ? body.preferred : []).filter(id => teamIds.has(id)).slice(0, 5);
    const entry = {
      name,
      zwid,
      cat: CATS.includes(body.cat) ? body.cat : '',
      available: body.available !== false,
      style: TTT_STYLES.includes(body.style) ? body.style : 'casual',
      doubleUp: body.doubleUp === true,
      preferred,
      comments: text(body.comments, 'comment', 300, false),
      captain: body.captain === true,
      ts: new Date().toISOString(),
    };
    // Signing up again with the same name updates the entry but keeps their place in the queue.
    const key = name.toLowerCase();
    const existing = data.signups.find(s => s.name.toLowerCase() === key);
    if (existing) entry.ts = existing.ts;
    await redis([['HSET', TTT_KEYS.signups, key, JSON.stringify(entry)], ...(entry.available ? [['HSET', TTT_KEYS.last, zwid || key, JSON.stringify(lastOf(entry))]] : [])]);
    if (!week.published) return;
    const placed = (data.assign[key] || []).length > 0;
    const fresh = { ...data, signups: [...data.signups.filter(s => s.name.toLowerCase() !== key), entry] };
    if (placed && !entry.available){
      await freePlaces(fresh, key, name, 'is no longer available for');
    } else if (!placed && entry.available && (!existing || !existing.available)){
      // Late sign-up after publishing: straight into a picked team with room, otherwise the waitlist.
      const velo = await riderVelos([entry]);
      const { placements } = planTeams({ teams: week.teams, signups: [entry], assign: data.assign, velo: { ...velo } });
      const ids = (placements[key] || []).filter(id => !entry.preferred.length || entry.preferred.includes(id));
      if (ids.length){
        await redis([['HSET', TTT_KEYS.assign, key, JSON.stringify(ids)]]);
        await discord('admin', { content: `➕ Late sign-up: **${discordEscape(name)}** placed in **${discordEscape(ids.map(id => week.teams.find(t => t.id === id).name).join(' and '))}** — ${discordEscape(week.title)}.` });
      } else {
        const position = waitlistOf(fresh).findIndex(s => s.name.toLowerCase() === key) + 1;
        await discord('admin', { content: `⏳ Late sign-up: **${discordEscape(name)}** joined the waitlist (#${position}) — ${discordEscape(week.title)}.` });
      }
    }
  },

  // "Run it back": sign up again with the settings of the rider's last available sign-up (cat, style, double-up, captain, preferred teams that still exist).
  'POST /api/ttt/repeat': async (req) => {
    const member = memberFromRequest(req);
    if (!member) throw new HttpError(401, 'Sign in with your cryogen.team account.');
    const { week } = await requireWeek();
    if (!week.open) throw new HttpError(409, 'TTT sign-ups are closed for this week.');
    const last = await lastSettings(await loadTtt(), member, week);
    if (!last) throw new HttpError(404, 'There is no earlier sign-up to copy yet. Sign up once and next week it is one tap.');
    return TTT_ROUTES['POST /api/ttt/signup'](req, { name: member.name, zwid: member.zwid, cat: last.cat, available: true, style: last.style, doubleUp: last.doubleUp, captain: last.captain, preferred: last.preferred, comments: '' })
      .then(() => undefined);
  },

  // Staff: bring the Google Form sign-ups from the club sheet into this week's sign-ups (preview first, then apply). In-app sign-ups are never overwritten.
  'POST /api/ttt/import-sheet': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    await requireWeek();
    const [candidates, data] = await Promise.all([readTttSheet(body.sheetId), loadTtt()]);
    const taken = new Set(data.signups.map(s => s.name.toLowerCase())), takenIds = new Set(data.signups.map(s => s.zwid).filter(Boolean));
    const rows = candidates.map(c => ({ ...c, status: taken.has(c.name.toLowerCase()) || (c.zwid && takenIds.has(c.zwid)) ? 'exists' : 'new' }));
    const idsFor = names => data.week.teams.filter(t => (names || []).some(n => tttBoard.normTeam(n) === tttBoard.normTeam(t.name))).map(t => t.id).slice(0, 5);
    const fresh = rows.filter(r => r.status === 'new');
    if (!body.apply) return { preview: { rows, counts: { total: rows.length, new: fresh.length, exists: rows.length - fresh.length, unmatched: fresh.filter(r => !r.zwid).length, unavailable: fresh.filter(r => !r.available).length } } };
    if (fresh.length) {
      const now = new Date().toISOString();
      await redis(fresh.map(r => ['HSETNX', TTT_KEYS.signups, r.name.toLowerCase(), JSON.stringify({ name: r.name, zwid: r.zwid, cat: r.cat, available: r.available, style: r.style, doubleUp: r.doubleUp, preferred: idsFor(r.preferredNames), comments: '', captain: false, ts: now, source: 'sheet' })]));
    }
    return { ...tttView(await loadTtt(), roleFromRequest(req)), imported: fresh.length };
  },

  // Staff: read the published teams from the TEAM LIST tab (names with Zwift IDs beside them, in blocks across the sheet) and compare them with the
  // teams here. Preview first: which columns were read, and for each rider whether the app already agrees. Applying creates missing sign-ups and puts
  // unplaced riders on the team the sheet names (full teams are left alone); `overwrite` also moves riders the app has on another team.
  'POST /api/ttt/import-board': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    await requireWeek();
    const [board, data] = await Promise.all([readTttBoard(body.sheetId), loadTtt()]);
    let roster = []; try { roster = (await fetchRoster()).riders || []; } catch (e) { /* names are still compared */ }
    const byRosterName = new Map(); for (const r of roster) { const k = nameKey(r.name); byRosterName.set(k, byRosterName.has(k) ? null : r); }   // two riders with one name: no safe match
    for (const b of board.blocks) for (const r of b.riders) if (!r.zwid) { const m = byRosterName.get(nameKey(r.name)); if (m) r.zwid = String(m.riderId); }
    // A rider already placed in a team whose block lists them is never moved for another listing (double-ups
    // used to flip teams on every pull); see lib/tttboard.js.
    const { plan, counts, changes, created: newSignups, skipped, placed: placedN, pruned } = tttBoard.planBoardImport({
      blocks: board.blocks, teams: data.week.teams, signups: data.signups, assign: data.assign,
      overwrite: body.overwrite === true, prune: body.prune === true, defaultMax: TTT_TEAM_MAX });
    const teamNames = new Set(data.week.teams.map(t => tttBoard.normTeam(t.name)));
    const blocks = board.blocks.map(b => ({ cols: b.cols, label: b.label, zone: b.zone, riders: b.riders.length, withId: b.riders.filter(r => r.sheetId).length, team: teamNames.has(tttBoard.normTeam(b.label)) }));
    if (!body.apply) return { preview: { tab: board.tab, blocks, plan, counts } };
    const now = new Date().toISOString(), cmds = [];
    for (const c of newSignups) cmds.push(['HSETNX', TTT_KEYS.signups, c.name.toLowerCase(), JSON.stringify({ name: c.name, zwid: c.zwid, cat: '', available: true, style: 'casual', doubleUp: false, preferred: [], comments: '', captain: false, ts: now, source: 'sheet' })]);
    for (const [key, ids] of changes) cmds.push(ids.length ? ['HSET', TTT_KEYS.assign, key, JSON.stringify(ids)] : ['HDEL', TTT_KEYS.assign, key]);
    if (cmds.length) await redis(cmds);
    return { ...tttView(await loadTtt(), roleFromRequest(req)), board: { created: newSignups.length, placed: placedN, pruned, skipped } };
  },

  'POST /api/ttt/withdraw': async (req, body) => {
    const who = identify(req, body);
    const key = who.name.toLowerCase();
    // Every sign-up that is this rider's: the name, and any other spelling carrying their Zwift ID.
    let data = await loadTtt();
    const keys = [...new Set([key, ...data.signups.filter(s => who.zwid && s.zwid === who.zwid).map(s => s.name.toLowerCase())])];
    for (const k of keys){
      const rider = data.signups.find(s => s.name.toLowerCase() === k);
      await redis([['HDEL', TTT_KEYS.signups, k]]);
      // Free their place(s); once line-ups are out, the waitlist moves up automatically.
      if (data.week && rider){
        await freePlaces({ ...data, signups: data.signups.filter(s => s.name.toLowerCase() !== k) }, k, rider.name, 'withdrew from');
      } else {
        await redis([['HDEL', TTT_KEYS.assign, k]]);
      }
      data = await loadTtt();
    }
  },

  'POST /api/ttt/assign': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const { week, signups } = await requireWeek();
    const key = text(body.name, 'name', 60).toLowerCase();
    if (!signups.some(s => s.name.toLowerCase() === key)) throw new HttpError(404, 'That rider has not signed up.');
    const ids = [...new Set(Array.isArray(body.teams) ? body.teams : [])].filter(Boolean);
    const valid = new Set(week.teams.map(t => t.id));
    if (ids.some(id => !valid.has(id))) throw new HttpError(400, 'Unknown team.');
    if (ids.length > 2) throw new HttpError(400, 'A rider can be in at most 2 teams.');
    await redis([ids.length ? ['HSET', TTT_KEYS.assign, key, JSON.stringify(ids)] : ['HDEL', TTT_KEYS.assign, key]]);
  },

  'POST /api/ttt/auto-assign': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const data = await requireWeek();
    const velo = await riderVelos(data.signups);
    const plan = tttAllocation(data, velo);
    // A preview shows who would go where and changes nothing; staff look, then apply.
    if (body && body.preview) {
      const nameOf = new Map(data.signups.map(x => [x.name.toLowerCase(), x.name]));
      return { plan: Object.entries(plan.placements).map(([key, ids]) => ({ name: nameOf.get(key) || key, teams: ids })), summary: plan.summary,
        captains: Object.entries(plan.newCaptains).map(([id, key]) => ({ team: id, name: nameOf.get(key) || key })) };
    }
    await redis(plan.commands);
    await recordTttAllocation(data, plan, 'staff').catch(e => console.error('Auto log:', e.message));
    return { ...tttView(await loadTtt(), roleFromRequest(req)), summary: plan.summary };
  },

  // Staff: switch the automatic allocation (when sign-ups close) on or off for this week.
  'POST /api/ttt/auto-settings': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    await requireWeek();
    await weekWith({ autoAllocate: body.allocate !== false });
  },

  'POST /api/ttt/captain': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const data = await requireWeek();
    const team = data.week.teams.find(t => t.id === body.team);
    if (!team) throw new HttpError(400, 'Unknown team.');
    const captains = { ...captainsOf(data) };
    const key = typeof body.name === 'string' ? body.name.trim().toLowerCase() : '';
    if (!key) delete captains[team.id];
    else if (!(data.assign[key] || []).includes(team.id)) throw new HttpError(400, `That rider isn't in ${team.name}.`);
    else captains[team.id] = key;
    await weekWith({ captains });
  },

  'POST /api/ttt/clear-assign': async (req) => {
    requireRole(req, ['admin', 'mod']);
    await requireWeek();
    await redis([['DEL', TTT_KEYS.assign]]);
    await weekWith({ captains: {} });
  },

  'POST /api/ttt/status': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const changes = {};
    if (typeof body.open === 'boolean') changes.open = body.open;
    if (typeof body.published === 'boolean') changes.published = body.published;
    const before = await requireWeek();
    await weekWith(changes);
    if (changes.published && !before.week.published){
      await postLineups({ ...before.week, ...changes }, before.signups, before.assign);
      // Personal "You're in <team>" push, only for riders who turned push on. Never blocks or fails the publish.
      Promise.allSettled(require('../lib/lineuppush').lineupPushes({ ...before.week, ...changes }, before.signups, before.assign).map(m => push.send(m.zwid, { title: m.title, body: m.body, url: SITE_URL }))).catch(() => {});
    }
  },

  'POST /api/ttt/teams': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const teams = parseTeams(body.teams);
    const { assign } = await requireWeek();
    await weekWith({ teams });
    // Drop assignments to teams that no longer exist.
    const valid = new Set(teams.map(t => t.id));
    const commands = [];
    for (const [key, ids] of Object.entries(assign)){
      const kept = ids.filter(id => valid.has(id));
      if (kept.length !== ids.length) commands.push(kept.length ? ['HSET', TTT_KEYS.assign, key, JSON.stringify(kept)] : ['HDEL', TTT_KEYS.assign, key]);
    }
    if (commands.length) await redis(commands);
  },

  // Staff: move the RUNNING week to another date (for example a week that was set up on the wrong day). Sign-ups and line-ups stay as they are; the week keeps
  // its id (that is how it is stored), the date, title and sign-up closing time follow the new date.
  'POST /api/ttt/move-week': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const date = text(body.date, 'date', 10);
    if (!validDate(date)) throw new HttpError(400, 'The date must be a real date, like 2026-11-19.');
    const { week } = await requireWeek();
    const closesAt = ukTime(addDays(date, -TTT_CLOSE_DAYS_BEFORE), TTT_CLOSE_HOUR);
    const moved = { ...week, date, title: weekTitle(date), closesAt: closesAt > Date.now() ? new Date(closesAt).toISOString() : null };
    await redis([['SET', TTT_KEYS.week, JSON.stringify(moved)]]);
  },
  'POST /api/ttt/new-week': async (req, body) => {
    requireRole(req, ['admin', 'mod']);
    const date = text(body.date, 'date', 10);
    if (!validDate(date)) throw new HttpError(400, 'The date must be a real date, like 2026-10-28.');
    await startWeek(date, text(body.title, 'title', 80, false) || weekTitle(date));
  },
};

// The part of a sign-up worth repeating next week.
const lastOf = e => ({ cat: e.cat || '', style: e.style, doubleUp: !!e.doubleUp, captain: !!e.captain, preferred: e.preferred || [] });
// A rider's last available sign-up, from the "last" record, or failing that the newest archived week they were in. Preferred teams that
// are not in this week's list are dropped.
async function lastSettings(data, member, week){
  const key = member.name.toLowerCase();
  let found = null;
  const [raw] = await redis([['HGET', TTT_KEYS.last, member.zwid]]);
  if (raw) { try { found = JSON.parse(raw); } catch (e) { /* fall through */ } }
  if (!found) {
    const [byName] = await redis([['HGET', TTT_KEYS.last, key]]);
    if (byName) { try { found = JSON.parse(byName); } catch (e) { /* fall through */ } }
  }
  if (!found && data.archive.length) {
    const snaps = await redis(data.archive.slice(0, MY_TTT_HISTORY).map(id => ['HGET', TTT_KEYS.archive, id]));
    for (const raw2 of snaps) {
      let snap; try { snap = raw2 && JSON.parse(raw2); } catch (e) { snap = null; }
      const s = snap && (snap.signups || []).find(x => x.available && ((x.zwid && x.zwid === member.zwid) || x.name.toLowerCase() === key));
      if (s) { found = lastOf(s); break; }
    }
  }
  if (!found) return null;
  const ids = new Set(week.teams.map(t => t.id));
  return { cat: CATS.includes(found.cat) ? found.cat : '', style: TTT_STYLES.includes(found.style) ? found.style : 'casual', doubleUp: !!found.doubleUp, captain: !!found.captain,
    preferred: (found.preferred || []).filter(id => ids.has(id)).slice(0, 5) };
}

// The club's Google Form responses, as TTT sign-up candidates: name, Zwift ID (from the form's Zwift Power ID answer, else matched by name in the club
// roster), whether they are available, riding style, double-up, the teams they asked for. The last row for a name wins. The responses are not on
// the TEAM LIST tab (that tab holds the published teams), so the form tab is looked for: SHEET_TAB_TTT_FORM, the usual form tab names, then the
// workbook's first tab (where Google puts form responses by default). A tab is accepted only if it has the form's columns.
const nameKey = n => String(n || '').toLowerCase().replace(/\[[^\]]*\]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const TTT_FORM_NAME = /^please select your name/i, TTT_FORM_OTHER = /enter your first name and surname|first name and surname/i;
function tttFormColumns(headers){
  const find = (re, not) => headers.find(h => re.test(h) && !(not && not.test(h)));
  const col = {
    name: find(TTT_FORM_NAME) || find(/^(riders?|name|full name)\b/i) || find(/\bname\b/i, /zwift|e-?mail|consent|other|first name/i),
    other: find(TTT_FORM_OTHER),
    zwid: find(/zwift ?power ?id|zwift ?id|zwid/i),
    cat: find(/^cat/i),
    avail: find(/^availability$/i) || find(/^avail/i) || find(/avail/i, /zone/i),
    style: find(/level for this week|practice or race|practice|competitive/i, /zone/i),
    region: find(/which region|^region/i),
    dbl: find(/double/i),
    teams: find(/teams you would like to ride/i),
  };
  return col;
}
const tttFormUsable = col => !!col.name && !!(col.zwid || col.avail);
// Google Forms names its response tab "Form responses N" and N goes up each time the form is re-linked (once a week here), so the tab is found, not fixed:
// SHEET_TAB_TTT_FORM if set, the tab that worked last time, then the highest-numbered "Form responses N" tab (listed through the Google key when there is
// one, else probed from high to low in small batches), then the usual names. The tab that worked is remembered.
let tttFormTabLast = '';
const FORM_TAB = /^form responses? ?(\d+)?$/i, FORM_TAB_MAX = Math.max(10, parseInt(process.env.SHEET_FORM_TAB_MAX, 10) || 80);
async function tttFormTry(tab, sheetId = SHEET_ID){
  const parsed = parseGviz(await fetchTab(tab, 1, sheetId));   // Google answers an unknown tab name with the first tab, so a real error (not shared, slow, down) is passed on
  const col = tttFormColumns(parsed.headers);
  return tttFormUsable(col) ? { ...parsed, col, tab } : null;
}
async function tttFormRows(sheetId = SHEET_ID){
  const first = [process.env.SHEET_TAB_TTT_FORM, tttFormTabLast].filter(Boolean);
  const tried = new Set();
  const attempt = async tab => { if (!tab || tried.has(tab)) return null; tried.add(tab); const r = await tttFormTry(tab, sheetId); if (r) tttFormTabLast = tab; return r; };
  for (const tab of first) { const r = await attempt(tab); if (r) return r; }
  let listed = [];
  try { if (gsheets.status().configured) listed = await gsheets.listTabs(sheetId); } catch (e) { /* not shared with the key yet: probe instead */ }
  const num = t => { const m = FORM_TAB.exec(t); return m ? (parseInt(m[1], 10) || 1) : -1; };
  const byNumber = listed.filter(t => num(t) >= 0).sort((a, b) => num(b) - num(a));
  for (const tab of byNumber) { const r = await attempt(tab); if (r) return r; }
  if (!listed.length) {
    const names = []; for (let n = FORM_TAB_MAX; n >= 1; n--) names.push(`Form responses ${n}`);
    for (let i = 0; i < names.length; i += 8) {
      const batch = names.slice(i, i + 8).filter(t => !tried.has(t)); batch.forEach(t => tried.add(t));
      const found = (await Promise.all(batch.map(t => tttFormTry(t, sheetId).catch(() => null)))).find(Boolean);
      if (found) { tttFormTabLast = found.tab; return found; }
    }
  }
  for (const tab of ['Form Responses 1', SHEET_TABS['ttt-sheet']]) { const r = await attempt(tab); if (r) return r; }
  throw new HttpError(422, 'The sign-up form responses were not found in the Google Sheet: no tab has the form\'s "Please select your name" and "Availability" columns. Set SHEET_TAB_TTT_FORM to the form responses tab name.');
}
const teamNamesOf = v => String(v || '').split(/\)\s*,\s*/).map(x => x.replace(/\)\s*$/, '').split(/\s+-\s+/)[0].trim()).filter(Boolean);
async function readTttSheet(sheetId = SHEET_ID){
  const { rows, col } = await tttFormRows(sheetId || SHEET_ID);
  let roster = [];
  try { roster = (await fetchRoster()).riders || []; } catch (e) { /* match nobody: names are still imported */ }
  const byName = new Map(), byId = new Map(roster.map(r => [String(r.riderId), r]));
  for (const r of roster) { const k = nameKey(r.name); byName.set(k, byName.has(k) ? null : r); }   // two riders with one name: no safe match
  const out = new Map();
  for (const row of rows) {
    let name = String(row[col.name] || '').trim().replace(/\s+/g, ' ');
    if ((!name || /^\*?other\*?$/i.test(name)) && col.other) name = String(row[col.other] || '').trim().replace(/\s+/g, ' ');
    if (!name || name === '-' || /^\*?other\*?$/i.test(name) || /^(total|riders? left|team\b)/i.test(name) || name.length > 60) continue;
    const idText = String(col.zwid ? row[col.zwid] : '').replace(/\D/g, '');
    const idRider = idText.length >= 4 && idText.length <= 9 ? byId.get(idText) : null;
    const r = idRider || byName.get(nameKey(name)) || null;
    const zwid = idRider ? idText : r ? String(r.riderId) : (idText.length >= 4 && idText.length <= 9 ? idText : '');
    const sheetCat = String(col.cat ? row[col.cat] : '').trim().toUpperCase();
    const availText = String(col.avail ? row[col.avail] : '');
    const styleText = String(col.style ? row[col.style] : '');
    out.set(name.toLowerCase(), {
      name: r && r.name ? String(r.name).trim() : name,
      zwid,
      cat: CATS.includes(sheetCat) ? sheetCat : CATS.includes(r && r.zpCategory) ? r.zpCategory : '',
      available: !/\bnot\b|unavailable|can'?t|no\b/i.test(availText),
      style: /compet|race/i.test(styleText) && !/not bothered/i.test(styleText) ? 'race' : 'casual',
      doubleUp: /^\s*y/i.test(String(col.dbl ? row[col.dbl] : '')),
      region: String(col.region ? row[col.region] : '').replace(/^-$/, '').trim(),
      note: availText.trim().slice(0, 60),
      preferredNames: teamNamesOf(col.teams ? row[col.teams] : ''),
    });
  }
  return [...out.values()];
}

// The TEAM LIST tab publishes the teams as blocks across the sheet (DH, FV, GH ...). A block starts with a "Zwiftpower name tag" cell such as
// "(CRYO-GEN Snow Geese)" with the time zone above it and the pen below; the riders' names run down that column, and a Zwift ID may sit in the
// column to the right (some blocks show it, others leave it empty), followed by the stats. So blocks are found by their tag cell, not by fixed
// letters, and a rider without an ID beside them is matched to the club roster by name. Where a sheet has no tag cells, columns of Zwift IDs with a
// column of names beside them are read instead. The preview shows exactly which columns were read.
async function readTttBoard(sheetId = SHEET_ID){
  const tab = SHEET_TABS['ttt-sheet'];
  const grid = await fetchGrid(tab, sheetId || SHEET_ID);
  return { tab, blocks: tttBoard.readTeamBoard(grid) };
}

// The plan for placing the available riders who have no team, and a captain (the strongest volunteer) for every started team without one.
function tttAllocation(data, velo){
  const { placements, summary } = planTeams({ teams: data.week.teams, signups: data.signups, assign: data.assign, velo });
  const commands = Object.entries(placements).map(([key, ids]) => ['HSET', TTT_KEYS.assign, key, JSON.stringify(ids)]);
  const assign = { ...data.assign, ...placements };
  const captains = captainsOf({ week: data.week, assign }), newCaptains = {};
  summary.noCaptain = [];
  for (const t of data.week.teams){
    if (!Object.values(assign).some(ids => ids.includes(t.id)) || captains[t.id]) continue;
    const pick = pickCaptain(t.id, data.signups, assign, velo);
    if (pick){ captains[t.id] = pick; newCaptains[t.id] = pick; } else summary.noCaptain.push(t.name);
  }
  commands.push(['SET', TTT_KEYS.week, JSON.stringify({ ...data.week, captains })]);
  return { placements, summary, commands, newCaptains, assign };
}

async function tttRecognition(){
  const ids = (await redis([['HKEYS', TTT_KEYS.archive]]))[0] || [];
  const snaps = ids.length ? (await redis(ids.map(id => ['HGET', TTT_KEYS.archive, id]))).map(x => { try { return x ? JSON.parse(x) : null; } catch (e) { return null; } }).filter(Boolean) : [];
  const cur = await loadTtt();
  if (cur.week && Object.keys(cur.week.results || {}).length) snaps.push({ week: cur.week, signups: cur.signups, assign: cur.assign });
  const seasons = await loadSeasons(), since = seasons.length ? seasons[seasons.length - 1].start : '';
  const weeks = snaps.filter(x => x.week && x.week.published && (!since || x.week.date >= since) && Object.keys(x.week.results || {}).length);
  if (!weeks.length) throw new HttpError(409, 'No TTT week has results yet, so there is nothing to recognise.');
  const wins = {}, riders = {};
  for (const w of weeks) {
    for (const t of w.week.teams) { const r = (w.week.results || {})[t.id]; if (r && r.position === 1) wins[t.name] = (wins[t.name] || 0) + 1; }
    for (const sg of w.signups || []) {
      const mine = ((w.assign || {})[sg.name.toLowerCase()] || []).filter(id => w.week.teams.some(t => t.id === id));
      if (!mine.length) continue;
      const r = riders[sg.name] = riders[sg.name] || { weeks: 0, podiums: 0 };
      r.weeks++;
      if (mine.some(id => { const x = (w.week.results || {})[id]; return x && x.position && x.position <= 3; })) r.podiums++;
    }
  }
  const sections = [`📊 **${weeks.length} week${weeks.length === 1 ? '' : 's'} of team time trials.**`];
  const winners = Object.entries(wins).sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (winners.length) sections.push(`🏆 **Team wins**\n${winners.map(([n, c]) => `• ${discordEscape(n)}: ${c}`).join('\n')}`);
  const pod = Object.entries(riders).filter(([, r]) => r.podiums > 0).sort((a, b) => b[1].podiums - a[1].podiums || a[0].localeCompare(b[0])).slice(0, 5);
  if (pod.length) sections.push(`🥇 **On the podium with their team**\n${pod.map(([n, r]) => `• ${discordEscape(n)}: ${r.podiums} time${r.podiums === 1 ? '' : 's'}`).join('\n')}`);
  const most = Object.entries(riders).sort((a, b) => b[1].weeks - a[1].weeks || a[0].localeCompare(b[0])).slice(0, 5);
  if (most.length && weeks.length >= 2) sections.push(`🏁 **Most weeks ridden**\n${most.map(([n, r]) => `• ${discordEscape(n)}: ${r.weeks} of ${weeks.length}`).join('\n')}`);
  return { weeks: weeks.length, messages: [`🎉 **TTT recognition${seasons.length ? ': ' + discordEscape(seasons[seasons.length - 1].name) : ''}**\nThank you to everyone who rode, captained and filled the teams.\n\n${sections.join('\n\n')}\n\n${SITE_URL} → 🏁 TTT Season`] };
}

// The undo for an allocation: each rider's team places and the week (captains) as they were.
function recordTttAllocation(data, plan, by){
  const undo = Object.keys(plan.placements).map(key => (data.assign[key] && data.assign[key].length ? ['HSET', TTT_KEYS.assign, key, JSON.stringify(data.assign[key])] : ['HDEL', TTT_KEYS.assign, key]));
  undo.push(['SET', TTT_KEYS.week, JSON.stringify(data.week)]);
  return autoLog.record({ series: 'TTT', by, summary: `Allocated ${Object.keys(plan.placements).length} rider${Object.keys(plan.placements).length === 1 ? '' : 's'} to teams${Object.keys(plan.newCaptains).length ? ` and picked ${Object.keys(plan.newCaptains).length} captain${Object.keys(plan.newCaptains).length === 1 ? '' : 's'}` : ''}`, undo });
}

// ── Auto-assign planner ────────────────────────────────────
const TTT_MIN_TEAM = 4;                  // fewer than this can't really race a TTT
const EMPTY_TEAM_PENALTY = 250;          // vELO points: prefer filling a started team over opening a new one
const CAT_VELO = { 'A+': 2300, A: 1900, B: 1450, C: 1050, D: 650 }; // fallback when live vELO is unknown

// vELO per rider (lowercase name), from the live club roster where possible.
async function riderVelos(signups){
  let byId = {};
  try {
    const { riders } = await fetchRoster();
    byId = Object.fromEntries(riders.map(r => [String(r.riderId), r.race && r.race.current && r.race.current.rating]));
  } catch (e) { /* fall back to categories */ }
  return Object.fromEntries(signups.map(s => [s.name.toLowerCase(), Math.round(byId[s.zwid] || CAT_VELO[s.cat] || 1000)]));
}

// Places available, unplaced riders. Existing placements are never moved.
// Hardest-to-place riders go first; each goes to the preferred team with room whose average vELO
// is closest to theirs (empty teams count as EMPTY_TEAM_PENALTY away). Riders whose preferred
// teams are full, or who gave none, go to the closest team with room and are reported as "outside".
function planTeams({ teams, signups, assign, velo }){
  const members = Object.fromEntries(teams.map(t => [t.id, []]));
  for (const [key, ids] of Object.entries(assign)) for (const id of ids) if (members[id]) members[id].push(key);
  const max = Object.fromEntries(teams.map(t => [t.id, t.max]));
  const hasRoom = id => members[id] && members[id].length < max[id];
  const distance = (id, key) => {
    const m = members[id];
    if (!m.length) return EMPTY_TEAM_PENALTY;
    return Math.abs(m.reduce((sum, k) => sum + velo[k], 0) / m.length - velo[key]);
  };
  const pick = (key, ids) => ids.filter(hasRoom)
    .sort((a, b) => (distance(a, key) - distance(b, key)) || (members[b].length - members[a].length))[0];

  const todo = signups.filter(s => s.available && !(assign[s.name.toLowerCase()] || []).length);
  const options = s => s.preferred.filter(hasRoom).length || Infinity;
  todo.sort((a, b) => (options(a) - options(b)) || a.ts.localeCompare(b.ts));

  const placements = {};
  const summary = { placed: 0, preferred: 0, outside: [], unplaced: [], short: [] };
  for (const s of todo){
    const key = s.name.toLowerCase();
    const chosen = [];
    for (let i = 0; i < (s.doubleUp ? 2 : 1); i++){
      const preferredLeft = s.preferred.filter(id => !chosen.includes(id));
      let id = pick(key, preferredLeft);
      let outside = false;
      // Only fall back outside their choices for the first team; a double-up stays within preferences.
      if (!id && i === 0){ id = pick(key, teams.map(t => t.id)); outside = !!id; }
      if (!id) break;
      chosen.push(id);
      members[id].push(key);
      if (outside) summary.outside.push(`${s.name} → ${teams.find(t => t.id === id).name}`);
    }
    if (chosen.length){
      placements[key] = chosen;
      summary.placed++;
      if (chosen.some(id => s.preferred.includes(id))) summary.preferred++;
    } else {
      summary.unplaced.push(s.name);
    }
  }
  // A team this plan left with fewer than four riders is dissolved into the other started teams when every one of its riders was placed by
  // this plan (so nobody already settled is moved) and each has a team with room to go to.
  summary.merged = [];
  for (const t of teams){
    const mine = members[t.id].slice();
    if (!mine.length || mine.length >= TTT_MIN_TEAM) continue;
    if (!mine.every(k => placements[k] && placements[k].length === 1)) continue;
    const spare = Object.fromEntries(teams.map(o => [o.id, max[o.id] - members[o.id].length]));
    const moves = [];
    for (const k of mine){
      const signup = signups.find(x => x.name.toLowerCase() === k);
      const dest = teams.filter(o => o.id !== t.id && members[o.id].length >= TTT_MIN_TEAM - 1 && spare[o.id] > 0)
        .sort((a, b) => (signup.preferred.includes(b.id) - signup.preferred.includes(a.id)) || (distance(a.id, k) - distance(b.id, k)))[0];
      if (!dest){ moves.length = 0; break; }
      spare[dest.id]--; moves.push([k, dest.id]);
    }
    if (!moves.length) continue;
    for (const [k, id] of moves){
      members[t.id] = members[t.id].filter(x => x !== k);
      members[id].push(k); placements[k] = [id];
      const signup = signups.find(x => x.name.toLowerCase() === k);
      summary.merged.push(`${signup.name} → ${teams.find(o => o.id === id).name}`);
      if (signup.preferred.length && !signup.preferred.includes(id)) summary.outside.push(`${signup.name} → ${teams.find(o => o.id === id).name}`);
    }
  }
  for (const t of teams){
    const n = members[t.id].length;
    if (n > 0 && n < TTT_MIN_TEAM) summary.short.push(`${t.name} (${n})`);
  }
  return { placements, summary };
}

// ── Captains ───────────────────────────────────────────────
// Stored on the week as {teamId: riderKey}. A captain only counts while they're still in that team.
function captainsOf(data){
  const out = {};
  for (const [id, key] of Object.entries((data.week && data.week.captains) || {})){
    if ((data.assign[key] || []).includes(id)) out[id] = key;
  }
  return out;
}

// The volunteer with the highest vELO in a team, or null.
function pickCaptain(teamId, signups, assign, velo, excludeKey){
  return signups
    .filter(s => s.captain && s.name.toLowerCase() !== excludeKey && (assign[s.name.toLowerCase()] || []).includes(teamId))
    .sort((a, b) => (velo[b.name.toLowerCase()] || 0) - (velo[a.name.toLowerCase()] || 0))
    .map(s => s.name.toLowerCase())[0] || null;
}

// ── Waitlist ───────────────────────────────────────────────
// Once line-ups are published, available riders without a team are on the waitlist, in
// sign-up order. Freed places go to the first waitlisted rider who picked that team, else
// the first rider waiting.
function waitlistOf(data){
  return data.signups
    .filter(s => s.available && !(data.assign[s.name.toLowerCase()] || []).length)
    .sort((a, b) => a.ts.localeCompare(b.ts));
}

// One rider's own view of the TTT: this week's sign-up, and (once line-ups are published) their team(s),
// teammates, captain, waitlist place and result, plus the weeks they rode before. `snapshots` are archived weeks.
const MY_TTT_HISTORY = 10;
function myTttStatus(data, key, snapshots){
  const week = data.week;
  const names = new Map(data.signups.map(s => [s.name.toLowerCase(), s.name]));
  const teamName = id => ((week && week.teams.find(t => t.id === id)) || { name: id }).name;
  const mine = data.signups.find(s => s.name.toLowerCase() === key) || null;
  const out = {
    week: week && { id: week.id, title: week.title, date: week.date, open: week.open, published: week.published, closesAt: week.closesAt || null },
    signup: mine && {
      available: mine.available, style: mine.style, doubleUp: mine.doubleUp, captain: mine.captain,
      preferred: (mine.preferred || []).map(teamName),
    },
    teams: [],
    waitlist: 0,
    history: [],
  };
  if (week && week.published){
    const captains = captainsOf(data);
    out.teams = (data.assign[key] || []).filter(id => week.teams.some(t => t.id === id)).map(id => {
      const team = week.teams.find(t => t.id === id);
      return {
        name: team.name, level: team.level, zone: team.zone,
        captain: captains[id] ? names.get(captains[id]) || captains[id] : null,
        iAmCaptain: captains[id] === key,
        mates: Object.entries(data.assign).filter(([k, ids]) => k !== key && ids.includes(id)).map(([k]) => names.get(k) || k),
        result: (week.results || {})[id] || null,
      };
    });
    out.waitlist = waitlistOf(data).findIndex(s => s.name.toLowerCase() === key) + 1;
  }
  for (const snap of snapshots){
    const w = snap && snap.week;
    if (!w || !w.published) continue;
    const ids = ((snap.assign || {})[key] || []).filter(id => w.teams.some(t => t.id === id));
    if (!ids.length) continue;
    out.history.push({
      id: w.id, title: w.title, date: w.date,
      teams: ids.map(id => ({ name: w.teams.find(t => t.id === id).name, result: (w.results || {})[id] || null })),
    });
  }
  return out;
}

// The Season page: totals, per-team results, a rider leaderboard and a week-by-week list, built from
// the archived weeks (and the current week once it has results). `snapshots` are { week, signups, assign }.
const SEASON_MAX_WEEKS = 60;

// Seasons are a name and a start date; each runs until the next one starts. Until the first is
// defined the page covers every week ("All weeks"); weeks before the first start are "Earlier weeks".
const SEASONS_KEY = 'cg:ttt:seasons';   // JSON [{ id: <start date>, name, start }] in start order

async function loadSeasons(){
  const [raw] = await redis([['GET', SEASONS_KEY]]);
  try {
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list.sort((a, b) => a.start.localeCompare(b.start)) : [];
  } catch (e) { return []; }
}

function seasonChoices(seasons, archiveIds){
  if (!seasons.length) return [{ id: 'all', name: 'All weeks', start: null, end: null }];
  const out = seasons.map((x, i) => ({ id: x.start, name: x.name, start: x.start, end: seasons[i + 1] ? seasons[i + 1].start : null }));
  if (archiveIds.some(id => id < seasons[0].start)) out.unshift({ id: 'before', name: 'Earlier weeks', start: null, end: seasons[0].start });
  return out;
}

const inSeason = (date, c) => (!c.start || date >= c.start) && (!c.end || date < c.end);
// A real calendar date as YYYY-MM-DD. (A month like 13 makes Date throw, so it is checked, not trusted.)
const validDate = d => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};
function seasonSummary(snapshots, full = false){
  const weeks = [];
  const teams = new Map();   // team name -> stats
  const riders = new Map();  // lowercase name -> stats
  for (const snap of snapshots){
    const w = snap && snap.week;
    if (!w) continue;
    const assign = snap.assign || {};
    const names = new Map((snap.signups || []).map(s => [s.name.toLowerCase(), s.name]));
    const nameOf = k => names.get(k) || k;
    const rows = [];
    for (const t of w.teams || []){
      const members = Object.entries(assign).filter(([, ids]) => ids.includes(t.id)).map(([k]) => k);
      const result = (w.results || {})[t.id] || null;
      if (!members.length && !result) continue;
      const capKey = (w.captains || {})[t.id];
      const captain = capKey && members.includes(capKey) ? capKey : null;
      rows.push({ name: t.name, level: t.level, zone: t.zone, result, riders: members.map(nameOf).sort((a, b) => a.localeCompare(b)), captain: captain && nameOf(captain) });

      const stat = teams.get(t.name) || { name: t.name, weeks: 0, positions: [], best: null, podiums: 0, dnfs: 0 };
      stat.weeks++;
      const placed = result && !result.dnf && result.position ? result.position : null;
      if (result && result.dnf) stat.dnfs++;
      if (placed){
        stat.positions.push(placed);
        stat.best = stat.best == null ? placed : Math.min(stat.best, placed);
        if (placed <= 3) stat.podiums++;
      }
      teams.set(t.name, stat);

      for (const k of members){
        const r = riders.get(k) || { name: nameOf(k), weeks: new Set(), captain: 0, podiums: 0 };
        r.weeks.add(w.id);
        if (k === captain) r.captain++;
        if (placed && placed <= 3) r.podiums++;
        riders.set(k, r);
      }
    }
    if (rows.length) weeks.push({ id: w.id, title: w.title, date: w.date, teams: rows });
  }
  weeks.sort((a, b) => b.date.localeCompare(a.date));
  const teamList = [...teams.values()].map(({ positions, ...t }) => ({
    ...t,
    raced: positions.length,
    avgPosition: positions.length ? Math.round(positions.reduce((a, b) => a + b, 0) / positions.length * 10) / 10 : null,
  })).sort((a, b) => (b.podiums - a.podiums) || ((a.avgPosition ?? 999) - (b.avgPosition ?? 999)) || (b.weeks - a.weeks) || a.name.localeCompare(b.name));
  const riderList = [...riders.values()].map(r => ({ name: r.name, weeks: r.weeks.size, captain: r.captain, podiums: r.podiums }))
    .sort((a, b) => (b.weeks - a.weeks) || (b.podiums - a.podiums) || a.name.localeCompare(b.name));
  const riderWeeks = riderList.reduce((n, r) => n + r.weeks, 0);
  return {
    totals: {
      weeks: weeks.length,
      riders: riderList.length,
      avgPerWeek: weeks.length ? Math.round(riderWeeks / weeks.length * 10) / 10 : 0,
      podiums: teamList.reduce((n, t) => n + t.podiums, 0),
    },
    teams: teamList,
    riders: riderList.slice(0, 25),
    ...(full ? { everyRider: riderList } : {}),
    weeks,
  };
}

// Removes a rider from their teams and refills each freed place from the waitlist.
// Returns the Discord-ready story of what happened.
async function freePlaces(data, key, riderName, reason){
  const week = data.week;
  const freed = (data.assign[key] || []).filter(id => week.teams.some(t => t.id === id));
  const wasCaptainOf = freed.filter(id => captainsOf(data)[id] === key);
  const assign = { ...data.assign };
  delete assign[key];
  const commands = [['HDEL', TTT_KEYS.assign, key]];
  const promoted = [];
  if (week.published){
    for (const id of freed){
      const waiting = waitlistOf({ ...data, signups: data.signups.filter(s => s.name.toLowerCase() !== key), assign });
      const next = waiting.find(s => s.preferred.includes(id)) || waiting[0];
      if (!next) continue;
      const nk = next.name.toLowerCase();
      assign[nk] = [...(assign[nk] || []), id];
      commands.push(['HSET', TTT_KEYS.assign, nk, JSON.stringify(assign[nk])]);
      promoted.push({ rider: next, team: week.teams.find(t => t.id === id) });
    }
  }
  // A departing captain is replaced by another volunteer in that team, if there is one.
  const captainNews = [];
  if (wasCaptainOf.length){
    const velo = await riderVelos(data.signups);
    const captains = { ...(week.captains || {}) };
    for (const id of wasCaptainOf){
      const next = pickCaptain(id, data.signups, assign, velo, key);
      const team = week.teams.find(t => t.id === id).name;
      if (next){ captains[id] = next; captainNews.push(`⭐ **${discordEscape(data.signups.find(s => s.name.toLowerCase() === next).name)}** is now captain of **${discordEscape(team)}**`); }
      else { delete captains[id]; captainNews.push(`⭐ **${discordEscape(team)}** has no captain — please pick one`); }
    }
    commands.push(['SET', TTT_KEYS.week, JSON.stringify({ ...week, captains })]);
  }
  await redis(commands);
  if (week.published && freed.length){
    const teamNames = freed.map(id => week.teams.find(t => t.id === id).name).join(' and ');
    const outcome = promoted.length
      ? promoted.map(p => `**${discordEscape(p.rider.name)}** promoted from the waitlist into **${discordEscape(p.team.name)}**`).join(', ')
      : 'nobody on the waitlist — a place is open';
    await discord('admin', { content: `⚠️ **${discordEscape(riderName)}** ${reason} **${discordEscape(teamNames)}** — ${discordEscape(week.title)}. ${outcome}.${captainNews.length ? '\n' + captainNews.join('\n') : ''}` });
    for (const p of promoted){
      await discord('public', { content: `🎉 **${discordEscape(p.rider.name)}** moves up from the waitlist into **${discordEscape(p.team.name)}** for ${discordEscape(week.title)}.` });
    }
  }
  return promoted;
}

async function startWeek(date, title){
  const current = await loadTtt();
  if (current.week && current.week.id === date) throw new HttpError(409, 'A week with that date is already running.');
  const commands = [];
  if (current.week){
    // Archive the finished week (with its line-ups) before starting the new one.
    const snapshot = { week: { ...current.week, published: true, open: false }, signups: current.signups, assign: current.assign };
    commands.push(['HSET', TTT_KEYS.archive, current.week.id, JSON.stringify(snapshot)]);
  }
  const teams = current.week ? current.week.teams : DEFAULT_TTT_TEAMS;
  // Sign-ups close automatically, unless that time has already passed (a week started late).
  const closesAt = ukTime(addDays(date, -TTT_CLOSE_DAYS_BEFORE), TTT_CLOSE_HOUR);
  const week = { id: date, title, date, open: true, published: false, teams, closesAt: closesAt > Date.now() ? new Date(closesAt).toISOString() : null };
  commands.push(['SET', TTT_KEYS.week, JSON.stringify(week)], ['DEL', TTT_KEYS.signups], ['DEL', TTT_KEYS.assign]);
  await redis(commands);
  await postSignupsOpen(week);
  return week;
}

// Runs whatever is due (reminder, auto-close, next week). Each event is claimed with HSETNX,
// so it fires exactly once even if the scheduler and page visits overlap.
async function runTttSchedule(now = Date.now()){
  const data = await loadTtt();
  const week = data.week;
  if (!week) return [];
  const { closesAt, remindAt, nextWeekAt } = scheduleFor(week);
  const due = [];
  if (closesAt && now >= remindAt && now < closesAt) due.push('reminder');
  if (closesAt && now >= closesAt) due.push('close');
  if (now >= nextWeekAt) due.push('next-week');
  const raceDay = Date.parse(`${week.date}T00:00:00Z`);
  if (now >= raceDay && now < raceDay + DAY_MS && now < nextWeekAt) due.push('digest');
  const done = [];
  for (const event of due){
    const [claimed] = await redis([['HSETNX', TTT_KEYS.sent, `${week.id}:${event}`, new Date(now).toISOString()]]);
    if (!claimed) continue;
    if (event === 'reminder') await postReminder(week, data.signups);
    if (event === 'digest') await postTttDigest(week, data.signups, data.assign);
    if (event === 'close'){
      if (week.open) await redis([['SET', TTT_KEYS.week, JSON.stringify({ ...week, open: false })]]);
      // Teams are suggested straight away (riders already in a team stay put); the staff check it and publish.
      let auto = null, assign = data.assign;
      if (week.autoAllocate !== false && !week.published){
        try {
          const fresh = await loadTtt();
          const plan = tttAllocation({ ...fresh, week: { ...fresh.week, open: false } }, await riderVelos(fresh.signups));
          if (Object.keys(plan.placements).length || Object.keys(plan.newCaptains).length){ await redis(plan.commands); await recordTttAllocation(fresh, plan, 'automatic').catch(e => console.error('Auto log:', e.message)); auto = plan.summary; assign = plan.assign; }
        } catch (e) { console.error('TTT auto-allocate:', e.message); }
      }
      await postClosed(week, data.signups, assign, auto);
    }
    if (event === 'next-week'){
      const date = addDays(week.date, 7);
      await startWeek(date, weekTitle(date));
    }
    done.push(event);
  }
  return done;
}

const CRON_LAST_KEY = 'cg:cron:last';
const CRON_PLAN_KEY = 'cg:cron:plan', tickPlan = require('../lib/tickplan');
const CRON_FAILING_KEY = 'cg:cron:failing', CRON_FAILED_KEY = 'cg:cron:failed', CRON_ALERT_KEY = 'cg:cron:alerts';

const CRON_RUNNING_KEY = 'cg:cron:running';
let cronInFlight = null;   // { startedAt } while a background tick runs in this process

async function handleCron(req, res){
  const secret = process.env.CRON_SECRET;
  if (!secret) return sendJSON(res, 503, { error: 'CRON_SECRET is not set' });
  const given = (/^Bearer (.+)$/.exec(req.headers.authorization || '') || [])[1] || '';
  if (!passwordMatches(given, secret)) return sendJSON(res, 401, { error: 'unauthorized' });
  const speed = parseRequestUrl(req).query.speed;
  // A manual tick (no ?speed=auto: the daily run, a person testing) still runs in the request and answers with the full result.
  if (speed !== 'auto'){
    return sendJSON(res, 200, await runCronJobs(req));
  }
  // An automatic tick runs in the background and answers 202 at once. A full run takes over a minute, and the hosting edge cuts any
  // response at about 60 seconds, so callers watching the HTTP response always saw a "failure" while the jobs completed server-side
  // (diagnosed 25 Dec 2026). Callers now poll /api/ping, which reports the recorded result (cg:cron:last / cg:cron:failed).
  // One tick at a time: a second trigger while one is running is told so at once instead of piling a concurrent full run onto the same jobs.
  if (cronInFlight) return sendJSON(res, 202, { started: false, alreadyRunning: true, startedAt: cronInFlight.startedAt });
  const startedAt = new Date().toISOString();
  try {
    const [claimed] = await redis([['SET', CRON_RUNNING_KEY, startedAt, 'NX', 'PX', String(20 * 60000)]]);
    if (!claimed){
      const [current] = await redis([['GET', CRON_RUNNING_KEY]]).catch(() => [null]);
      return sendJSON(res, 202, { started: false, alreadyRunning: true, ...(current ? { startedAt: current } : {}) });
    }
  } catch (e) { /* storage hiccup: the in-process guard above still keeps this process to one tick */ }
  cronInFlight = { startedAt };
  sendJSON(res, 202, { started: true, startedAt });
  runCronJobs(req)
    .catch(e => console.error('Background tick:', e && e.message || e))
    .finally(async () => { cronInFlight = null; await redis([['DEL', CRON_RUNNING_KEY]]).catch(() => {}); });
}

async function runCronJobs(req){
  // Each job runs on its own, so one broken job cannot stop the others. A failure is told to the admin channel (once per job every six hours)
  // and shown in the health panel; the backup is otherwise quiet: not an event anyone needs to be told about.
  const ran = [], failed = [], timings = {};
  const tickStarted = Date.now();
  const jobs = [['Results', () => clubResults.runSchedule()], ['Your week', () => weekPush.runSchedule()], ['Discord roles', () => discordRoles.autoRun('schedule')], ['TTT', runTttSchedule], ['ZRL', () => zrl.runSchedule()], ['Rides', runRidesSchedule], ['Ride cover', () => cover.runSchedule(nowMs)], ['Needs you', async () => { const r = await needsYou.runSchedule(); return [...(r.instant ? [`${r.instant} urgent alert(s)`] : []), ...(r.daily ? ['daily summary'] : [])]; }], ['Mentoring', () => mentoring.runSchedule(Date.now())], ['Race path', () => racePath.runSchedule(nowMs)], ['Ladder', () => ladder.runSchedule()], ['DIRT series', () => drs.runSchedule()], ['Associates', () => assoc.runSchedule()], ['Comms', () => comms.runSchedule()], ['Race day', () => live.runSchedule()], ['Onboarding', () => onboarding.runSchedule()], ['Win-back', () => lifecycle.runSchedule()], ['Ride partners', () => partners.runSchedule()], ['First ride', () => firstRide.runSchedule()], ['Digest', () => runDigest()], ['Club news', () => clubDigest.runSchedule()], ['Outbox', () => flushOutbox()], ['Usage', () => flushUsage()], ['Trend', () => trend.runSchedule()], ['Fair play', () => fairplay.runSchedule()], ['Reach summary', () => reach.runSchedule(Date.now())], ['Email', () => mail.runSchedule(Date.now())], ['Auto results', () => autoResults.tick(Date.now())], ['Race radio', () => aiops.radioTick()], ['Usage alerts', () => costs.check(Date.now())], ['Housekeeping', () => housekeeping.runSchedule(Date.now())], ['Season plans', () => seasonPlan.run(Date.now())], ['Site feed', () => siteFeed.tick()], ['Weekly fix list', () => launch.runSchedule(Date.now())], ['Watchdog', () => controlRoom.watchdog()], ['Weekly health email', () => healthDigest.runSchedule(Date.now())], ['Captain weekly', () => captainWeekly.run(Date.now())], ['First-race nudge', () => welcome.runSchedule(Date.now())], ['Progress cards', () => progress.run(Date.now())], ['Race week', () => raceWeek.tick(Date.now())], ['Engagement snapshot', () => engagement.runSchedule(Date.now())], ['Case log purge', () => caselog.runSchedule(Date.now())], ['AI plans and briefings', () => aiplans.runSchedule(Date.now())], ['AI weekly report', () => aiStaff.runSchedule(Date.now())], ['Comms Studio', () => studio.runSchedule(Date.now())], ['Special events', () => customEvents.runSchedule(Date.now())], ['Sheet sync', () => sheetSync.runSchedule()], ['Backup', async () => { await backup.runBackup(); await backup.verify(); await backup.restoreTest(); return []; }]];
  
  // A job that fails is tried once more at the end of the same run (most failures are a service having a bad moment). The jobs that were
  // failing on earlier runs are remembered, so the admin channel hears once when one has fixed itself.
  const retry = [];
  // With ?speed=auto (the workflow's 15-minute tick) only the jobs that must not wait run unless something is due; see lib/tickplan.js.
  
  const speed = parseRequestUrl(req).query.speed, nowMs = Number(process.env.CRON_CLOCK_MS) || Date.now();
  let planState = null;
  if (speed === 'auto'){ try { const [raw] = await redis([['GET', CRON_PLAN_KEY]]); planState = raw ? JSON.parse(raw) : null; } catch (e) { /* no record: run everything */ } }
  const tp = tickPlan.plan({ speed, now: nowMs, state: planState });
  const due = tp.full ? jobs : jobs.filter(([n]) => tickPlan.ALWAYS.includes(n));
  for (const [name, job] of due){
    const started = Date.now();
    try { ran.push(...await job()); }
    catch (e){ console.error(`Scheduled ${name}:`, e.message); retry.push([name, job, e]); }
    finally { timings[name] = (timings[name] || 0) + (Date.now() - started); }
  }
  for (const [name, job, first] of retry){
    const started = Date.now();
    try { ran.push(...await job()); }
    catch (e){ console.error(`Scheduled ${name} (retry):`, e.message); failed.push({ job: name, error: String(e.message || first.message || e).slice(0, 200) }); }
    finally { timings[name] = (timings[name] || 0) + (Date.now() - started); }
  }
  try {
    const [raw] = await redis([['HGETALL', CRON_FAILING_KEY]]);
    const before = new Set(pairs(raw).map(([k]) => k)), now = new Set(failed.map(f => f.job));
    const fixed = [...before].filter(j => !now.has(j));
    const cmds = [...failed.filter(f => !before.has(f.job)).map(f => ['HSET', CRON_FAILING_KEY, f.job, new Date().toISOString()]), ...fixed.map(j => ['HDEL', CRON_FAILING_KEY, j])];
    if (cmds.length) await redis(cmds);
    if (fixed.length) await discord('zrl-admin', { content: `✅ **Fixed itself:** the scheduled ${fixed.join(', ')} job ${fixed.length === 1 ? 'is' : 'are'} working again.` });
  } catch (e) { console.error('Cron recovery notes:', e.message); }
  for (const f of failed){
    const [claimed] = await redis([['HSETNX', CRON_ALERT_KEY, `${f.job}:${Math.floor(Date.now() / 21600000)}`, new Date().toISOString()]]).catch(() => [0]);
    if (claimed) await discord('zrl-admin', { content: `⚠️ **The scheduled ${f.job} job failed:** ${discordEscape(f.error)}\nIts reminders, posts or backups did not run this time. Check the health panel at ${SITE_URL}.` });
    if (claimed) await alertEmail(`CRYO-GEN: the ${f.job} job failed`, `The scheduled ${f.job} job failed: ${f.error}\n\nIts reminders, posts or backups did not run this time. Check the Control room at ${SITE_URL}.`);
  }
  if (speed === 'auto' && tp.full) await redis([['SET', CRON_PLAN_KEY, JSON.stringify({ fullAt: nowMs, wake: live.wake(nowMs) })]]).catch(() => {});
  // The health panel reads these to show whether the scheduled workflow is really running, and whether a job is failing.
  await redis([['SET', CRON_LAST_KEY, new Date().toISOString()], failed.length ? ['SET', CRON_FAILED_KEY, JSON.stringify({ at: new Date().toISOString(), failed })] : ['DEL', CRON_FAILED_KEY]]).catch(() => {});
  const result = { ran, timings, ms: Date.now() - tickStarted, ...(failed.length ? { failed } : {}), ...(speed === 'auto' ? { mode: tp.full ? 'full' : 'light', why: tp.reason } : {}) };
  // A one-line summary of the recorded result, so background (202) callers polling /api/ping can see how the tick went.
  await redis([['SET', 'cg:cron:lastresult', JSON.stringify({ at: new Date().toISOString(), ran: ran.length, failed: failed.map(f => f.job), ...(result.mode ? { mode: result.mode, why: result.why } : {}) })]]).catch(() => {});
  return result;
}

// Earlier versions keyed sign-ups by name alone, so one rider could end up with two (a guest and a signed-in sign-up, or two
// spellings). Sign-ups with the same Zwift ID are merged: the earliest keeps its name and place in the queue, the latest answers
// win, team places are combined (at most 2) and a captaincy follows the merge.
async function mergeDuplicateSignups(){
  const data = await loadTtt();
  const groups = new Map();
  for (const s of data.signups) if (s.zwid) groups.set(s.zwid, [...(groups.get(s.zwid) || []), s]);
  const commands = [];
  let captains = data.week && data.week.captains ? { ...data.week.captains } : null;
  for (const group of groups.values()){
    if (group.length < 2) continue;
    const keep = group[0], latest = group[group.length - 1];   // loadTtt sorts by sign-up time
    const keepKey = keep.name.toLowerCase();
    const places = [...new Set(group.flatMap(s => data.assign[s.name.toLowerCase()] || []))].slice(0, 2);
    commands.push(['HSET', TTT_KEYS.signups, keepKey, JSON.stringify({ ...latest, name: keep.name, ts: keep.ts, captain: latest.captain })]);
    if (places.length) commands.push(['HSET', TTT_KEYS.assign, keepKey, JSON.stringify(places)]);
    for (const extra of group.slice(1)){
      const k = extra.name.toLowerCase();
      commands.push(['HDEL', TTT_KEYS.signups, k], ['HDEL', TTT_KEYS.assign, k]);
      if (captains) for (const [id, who] of Object.entries(captains)) if (who === k) captains[id] = keepKey;
    }
  }
  if (!commands.length) return false;
  if (captains) commands.push(['SET', TTT_KEYS.week, JSON.stringify({ ...data.week, captains })]);
  await redis(commands);
  return true;
}

async function handleTtt(tttRoute, req, res){
  if (req.method === 'GET'){
    await runTttSchedule().catch(e => console.error('TTT schedule:', e.message));
    await mergeDuplicateSignups().catch(e => console.error('TTT merge duplicates:', e.message));
  }
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  const result = await tttRoute(req, body);
  if (req.method === 'POST') await zrl.logChange(req, parseRequestUrl(req).pathname, body, { staffOnly: true }).catch(e => console.error('Log:', e.message));
  sendJSON(res, 200, result || tttView(await loadTtt(), roleFromRequest(req)));
}

// A club-created ride that is today or tomorrow (UTC date) is announced once in the club channel: when, where, how many are riding and how many
// places are left. Rides copied in from the club sheet have no RSVPs here, so they are not announced.
// A social ride as a calendar file. With a start time it is a one-hour-and-a-half event in UTC (calendars show it in the viewer's own zone); without one it is all-day.
function rideIcs(ride){
  const esc = t => String(t || '').replace(/[\\;,]/g, m => '\\' + m).replace(/\r?\n/g, '\\n'), day = String(ride.date).replace(/-/g, '');
  let dt;
  if (/^\d{1,2}:\d{2}$/.test(ride.time || '')){
    const start = new Date(`${ride.date}T${ride.time.padStart(5, '0')}:00Z`), end = new Date(start.getTime() + 90 * 60000), f = d => d.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    dt = `DTSTART:${f(start)}\r\nDTEND:${f(end)}`;
  } else { const n = new Date(`${ride.date}T00:00:00Z`); n.setUTCDate(n.getUTCDate() + 1); dt = `DTSTART;VALUE=DATE:${day}\r\nDTEND;VALUE=DATE:${n.toISOString().slice(0, 10).replace(/-/g, '')}`; }
  const bits = [ride.route && `Route: ${ride.route}`, ride.dist && `Distance: ${ride.dist}`, ride.pace && `Pace: ${ride.pace}`, ride.link && `Zwift: ${ride.link}`].filter(Boolean).join('\n');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRYO-GEN//Rides//EN', 'BEGIN:VEVENT', `UID:ride-${ride.id}@cryogen.team`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`, dt, `SUMMARY:${esc(ride.title)}`, `DESCRIPTION:${esc(bits)}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}

// A ride's start in the rider's own named time zone, e.g. "19:30 Europe/London". Rides are stored in UTC; '' when the rider has no named zone or there is no time.
function localRideTime(ride, zone){
  if (!ride || !ride.time || !/^\d{1,2}:\d{2}$/.test(ride.time) || !zone || zone === 'device' || zone === 'UTC') return '';
  try {
    const d = new Date(`${ride.date}T${ride.time.padStart(5, '0')}:00Z`);
    return `${new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }).format(d)} ${zone.split('/').pop().replace(/_/g, ' ')}`;
  } catch (e) { return ''; }
}

async function runRidesSchedule(now = Date.now()){
  const state = await loadState();
  const today = new Date(now).toISOString().slice(0, 10), tomorrow = new Date(now + DAY_MS).toISOString().slice(0, 10);
  const done = [];
  for (const ride of state.rides){
    if (ride.date !== today && ride.date !== tomorrow) continue;
    const [claimed] = await redis([['HSETNX', KEYS.rideSent, `${ride.id}:reminder`, new Date(now).toISOString()]]);
    if (!claimed) continue;
    const max = ridecap.maxOf(ride), { going: goingList, waitlist } = ridecap.split(state.rsvps[ride.id], max), going = goingList.length;
    const details = [ride.route && `📍 ${ride.route}`, ride.dist && `📏 ${ride.dist}`, ride.pace && `⚡ ${ride.pace}`].filter(Boolean).map(discordEscape).join(' · ');
    const link = ride.link && !/[<>\s]/.test(ride.link) ? `\nZwift event: <${ride.link}>` : '';
    await discord('public', { content: `🚴 **${discordEscape(ride.title)}** is ${ride.date === today ? 'today' : 'tomorrow'}${ride.time ? ` at ${discordEscape(ride.time)}` : ''}.${details ? `\n${details}` : ''}\n${going} riding, ${Math.max(0, max - going)} place${max - going === 1 ? '' : 's'} left${waitlist.length ? ` (${waitlist.length} on the waitlist)` : ''}. RSVP: ${SITE_URL} → 🚴 Social Rides${link}` });
    done.push('ride-reminder');
    // Each going rider whose Discord is linked also gets their own message, with a one-tap "can't make it" that frees the place for the waitlist.
    try {
      const flat = (await redis([['HGETALL', KEYS.rsvpZwid]]))[0] || [], zmap = {};
      for (let i = 0; i < flat.length; i += 2) zmap[flat[i]] = flat[i + 1];
      for (const g of goingList.slice(0, 80)) {
        const zw = zmap[`${ride.id}|${String(g.name).toLowerCase()}`]; if (!zw) continue;
        const t = signToken('ridelink', { id: ride.id, zwid: zw, name: g.name }, 2 * DAY_MS);
        const [tzRaw] = await redis([['HGET', profile.KEYS.tz, zw]]).catch(() => [null]);
        const mine = localRideTime(ride, (() => { try { return JSON.parse(tzRaw || '{}').zone; } catch (e) { return ''; } })());
        await comms.notify(zw, `🚴 ${ride.title} is ${ride.date === today ? 'today' : 'tomorrow'}${ride.time ? ` at ${ride.time} UTC` : ''}${mine ? ` (${mine} for you)` : ''}. See you there! Can't make it? One tap frees your place for someone on the waitlist: ${SITE_URL}/skip.html?t=${t}`, { kind: 'rides', key: `ridenudge:${ride.id}:${zw}` }).catch(() => false);
      }
    } catch (e) { console.error('Ride nudges:', e.message); }
  }
  return done;
}

async function handleData(dataRoute, req, res){
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  const result = await dataRoute(req, body);
  if (req.method === 'POST') await zrl.logChange(req, parseRequestUrl(req).pathname, body, { staffOnly: true }).catch(e => console.error('Log:', e.message));
  sendJSON(res, 200, result || await loadState());
}

// ── Live roster (WordPress plugin on cryogen.team) ─────────
// Fetched here rather than in the browser: no cross-site issues, and the WordPress
// credentials (needed for the member records) never reach the page.
const WP_API = process.env.WP_API_URL || 'https://cryogen.team/wp-json/cryogen/v1';
const ZWIFT_CLUB_ID = process.env.ZWIFT_CLUB_ID || '2740';
const ROSTER_TTL_MS = 5 * 60 * 1000;
const ROSTER_FAILED_TTL_MS = 30 * 1000; // a failed member list is only cached briefly: the next caller retries the source instead of waiting out the full TTL
let rosterCache = null; // { at, riders, members, membersError }

async function wpGet(pathname, auth){
  const headers = { 'User-Agent': 'cryogen-proxy/2.0', Accept: 'application/json' };
  let query = '';
  if (auth){
    headers.Authorization = `Basic ${Buffer.from(auth).toString('base64')}`;
    // Member records change when staff edit them; don't let a page cache on the WordPress side serve an old copy.
    headers['Cache-Control'] = 'no-cache';
    query = `${pathname.includes('?') ? '&' : '?'}_cb=${Date.now()}`;
  }
  const r = await fetch(`${WP_API}${pathname}${query}`, { headers });
  if (!r.ok) throw new HttpError(502, `cryogen.team returned ${r.status} for ${pathname}`);
  return r.json();
}

// Keep only what the dashboard shows. The upstream roster also has age, gender, height and
// weight, which shouldn't be republished, and is ~10x bigger.
const pick = (o, keys) => (o ? Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]])) : undefined);
function slimRider(r){
  const race = r.race || {};
  return {
    riderId: r.riderId,
    name: r.name,
    country: r.country,
    zpCategory: r.zpCategory,
    zpFTP: r.zpFTP,
    club: r.club ? { name: r.club.name } : undefined,
    power: pick(r.power, ['wkg5', 'wkg15', 'wkg30', 'wkg60', 'wkg120', 'wkg300', 'wkg1200', 'w5', 'w60', 'w300', 'w1200', 'CP', 'AWC']),
    race: {
      ...pick(race, ['finishes', 'dnfs', 'wins', 'podiums']),
      last: race.last && race.last.date ? { date: race.last.date } : undefined,
      current: race.current ? { rating: race.current.rating, mixed: race.current.mixed ? { category: race.current.mixed.category } : undefined } : undefined,
      max30: race.max30 ? { rating: race.max30.rating } : undefined,
      max90: race.max90 ? { rating: race.max90.rating } : undefined,
    },
    phenotype: r.phenotype ? { value: r.phenotype.value, scores: r.phenotype.scores } : undefined,
    handicaps: r.handicaps && r.handicaps.profile ? { profile: r.handicaps.profile } : undefined,
  };
}

// The club roster comes from ZwiftRacing.app through the WordPress plugin, which throttles
// (HTTP 429) when asked often. Every server instance asks separately, so one copy is kept in
// shared storage: fresh for RIDERS_FRESH_MS, and the last good copy is used if the source fails.
const RIDERS_KEY = 'cg:roster:riders';
const RIDERS_FRESH_MS = 10 * 60 * 1000;

async function loadRiders(){
  let saved = null;
  try {
    const [raw] = await redis([['GET', RIDERS_KEY]]);
    saved = raw ? JSON.parse(raw) : null;
  } catch (e) { /* shared storage unavailable: ask the source directly */ }
  if (saved && Date.now() - saved.at < RIDERS_FRESH_MS) return { riders: saved.riders, updatedAt: saved.at, stale: false };
  try {
    const club = await wpGet(`/zwift/public/clubs/${encodeURIComponent(ZWIFT_CLUB_ID)}/0`);
    const riders = Array.isArray(club.riders) ? club.riders.map(slimRider) : [];
    // Registered weight is kept out of the roster that members can fetch. The fair-play check (staff only) reads it from its own private store.
    // One HSET with many field/value pairs is a single storage command (it used to be one command per rider, every refresh).
    const kg = (Array.isArray(club.riders) ? club.riders : []).filter(r => Number(r.weight) > 0).flatMap(r => [String(r.riderId), String(Math.round(Number(r.weight) * 10) / 10)]);
    for (let i = 0; i < kg.length; i += 800) await redis([['HSET', 'cg:fair:weights', ...kg.slice(i, i + 800)]]).catch(() => {});
    const updatedAt = Date.now();
    await redis([['SET', RIDERS_KEY, JSON.stringify({ at: updatedAt, riders }), 'EX', '604800']]).catch(() => {});
    return { riders, updatedAt, stale: false };
  } catch (e) {
    if (saved) return { riders: saved.riders, updatedAt: saved.at, stale: true };
    throw e;
  }
}

// Two-way member sync. WordPress tells the app the moment a member record changes (POST /api/wp/members-changed, signed with
// WP_SYNC_SECRET), and every save the app makes bumps the same marker. Each server instance keeps its own short cache, so the marker
// lives in shared storage: an instance whose copy is older than the last change reads WordPress again instead of waiting out the TTL.
const MEMBERS_VER_KEY = 'cg:members:ver';
async function membersChangedAt(){
  try { const [v] = await redis([['GET', MEMBERS_VER_KEY]]); return Number(v) || 0; } catch (e) { return 0; }
}
async function markMembersChanged(){
  rosterCache = null;
  await redis([['SET', MEMBERS_VER_KEY, String(Date.now()), 'EX', '2592000']]).catch(() => {});
}

// WordPress -> app push. Body: JSON {event, zwift_id?, ts}; header X-Cryogen-Signature: hex HMAC-SHA256(WP_SYNC_SECRET, raw body).
// Requests older than five minutes are refused so a captured one can't be replayed later.
const WP_SYNC_MAX_SKEW_MS = 5 * 60 * 1000;
async function handleWpMembersChanged(req, res){
  const secret = process.env.WP_SYNC_SECRET;
  if (!secret) return sendJSON(res, 503, { error: 'WP_SYNC_SECRET is not set' });
  const raw = await readRawBody(req, 5000);
  const sig = String(req.headers['x-cryogen-signature'] || '');
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return sendJSON(res, 401, { error: 'bad signature' });
  let body; try { body = JSON.parse(raw); } catch (e) { return sendJSON(res, 400, { error: 'not JSON' }); }
  const ts = Number(body.ts) * 1000;
  if (!ts || Math.abs(Date.now() - ts) > WP_SYNC_MAX_SKEW_MS) return sendJSON(res, 401, { error: 'stale request' });
  await markMembersChanged();
  // A tier or status change on cryogen.team updates the Discord roles straight away (when automatic role sync is on).
  const roles = await discordRoles.autoRun('cryogen.team change').catch(e => { console.error('Discord roles:', e.message); return []; });
  sendJSON(res, 200, { ok: true, roles });
}

// A sign-up is waiting for approval (pushed by the website, signed like the members-changed ping): post it in the admin channel with Full / Associate / Decline buttons.
async function handleWpSignupPending(req, res){
  const raw = await readRawBody(req, 5000);
  const v = signupApprovals.verify(raw, req.headers['x-cryogen-signature'], process.env.WP_SYNC_SECRET);
  if (v.status !== 200) return sendJSON(res, v.status, { error: v.error });
  sendJSON(res, 200, await signupApprovals.announce(v.body));
}

// A member was added or changed on cryogen.team: copy them to Hostinger Reach (signed like the other pings; does nothing until REACH_API_TOKEN is set).
async function handleWpReachSync(req, res){
  const raw = await readRawBody(req, 5000);
  const v = signupApprovals.verify(raw, req.headers['x-cryogen-signature'], process.env.WP_SYNC_SECRET);
  if (v.status !== 200) return sendJSON(res, v.status, { error: v.error });
  const r = await reachSync.syncMember({ email: v.body.email, name: v.body.name, tier: v.body.tier, zwift_id: v.body.zwift_id }).catch(() => ({ ok: false, reason: 'Reach sync failed.' }));
  sendJSON(res, 200, { ok: !!r.ok, ...(r.reason ? { reason: r.reason } : {}), ...(r.action ? { action: r.action } : {}) });
}

// App -> WordPress pull for the CRYO-GEN Members admin page: club health and ZRL availability (counts only, no names or contact details).
// WordPress signs "<method> <path> <unix seconds>" with WP_SYNC_SECRET in X-Cryogen-Signature and sends the seconds in X-Cryogen-Ts.
function wpSignedRequest(req, pathname){
  const secret = process.env.WP_SYNC_SECRET;
  if (!secret) throw new HttpError(503, 'WP_SYNC_SECRET is not set');
  const ts = Number(req.headers['x-cryogen-ts']), sig = String(req.headers['x-cryogen-signature'] || '');
  if (!ts || Math.abs(Date.now() - ts * 1000) > WP_SYNC_MAX_SKEW_MS) throw new HttpError(401, 'stale request');
  const expected = crypto.createHmac('sha256', secret).update(`${req.method} ${pathname} ${ts}`).digest('hex');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) throw new HttpError(401, 'bad signature');
}
async function handleWpAdminSummary(req, res){
  wpSignedRequest(req, '/api/wp/admin-summary');
  const [stats, weekly] = await Promise.allSettled([clubstats.build(), zrl.weeklyView()]);
  sendJSON(res, 200, {
    at: new Date().toISOString(),
    clubstats: stats.status === 'fulfilled' ? stats.value : null,
    zrl: weekly.status === 'fulfilled' ? weekly.value : null,
    zrlNote: weekly.status === 'rejected' ? weekly.reason.message : undefined,
  });
}

// App -> WordPress pull for ONE member's own club summary, shown in the members area of cryogen.team. Signed like the admin summary, and the Zwift ID is
// part of the signed path, so a request for one member cannot be turned into a request for another. It returns only that rider's own numbers
// (their recent results, Ride Ons received, social ride streak and the rides they have a place on): never another rider's name, email or Discord details.
// The member's year so far (for the website's "Your year with CRYO-GEN" card): social rides and weeks ridden, Ride Ons received on them,
// and the club races they finished this year. Only their own numbers. Race times are epoch seconds.
function yearSummary(ro, results) {
  const y = (ro && ro.year) || new Date().getUTCFullYear(), mine = (results || []).filter(r => r.time && new Date(r.time * 1000).getUTCFullYear() === y);
  const places = mine.map(r => Number(r.pos)).filter(n => n > 0);
  return { year: y, rides: ro ? ro.rides : 0, weeks: ro ? ro.weeks : 0, rideOns: ro ? ro.rideOns : 0, races: mine.length,
    podiums: places.filter(n => n <= 3).length, wins: places.filter(n => n === 1).length, best: places.length ? Math.min(...places) : null };
}
async function handleWpZwiftProfiles(req, res){
  wpSignedRequest(req, '/api/wp/zwift-profiles');
  const out = await zwiftLink.allProfiles().catch(() => null);
  if (!out) return sendJSON(res, 503, { error: 'Zwift Link data is not available right now.' });
  sendJSON(res, 200, { at: new Date().toISOString(), configured: zwiftLink.configured(), ...out });
}
async function handleWpStreaks(req, res){
  wpSignedRequest(req, '/api/wp/streaks');
  const streaks = await rideOn.allStreaks().catch(() => null);
  if (!streaks) return sendJSON(res, 503, { error: 'Streaks are not available right now.' });
  const club = await rideOn.clubMonth().catch(() => null);   // this month's social rides, for the website's club challenge
  sendJSON(res, 200, { at: new Date().toISOString(), streaks, club });
}
// cryogen.team Hub asks only whether a rider has connected Strava here (signed like the other WordPress calls). Nothing else about them is returned.
async function handleWpDiscordRoles(req, res){
  wpSignedRequest(req, '/api/wp/discord-roles');
  sendJSON(res, 200, await discordRoles.status().catch(() => ({ configured: false, missing: [], auto: false, last: null })));
}
async function handleWpStrava(req, res, zwid){
  wpSignedRequest(req, `/api/wp/strava/${zwid}`);
  sendJSON(res, 200, await strava.linked(zwid).catch(() => ({ configured: false, connected: false })));
}
async function handleWpRideCover(req, res, zwid){
  wpSignedRequest(req, `/api/wp/ride-cover/${zwid}`);
  sendJSON(res, 200, await cover.wpCard(zwid).catch(() => ({ approved: null })));
}
async function handleWpMemberSummary(req, res, zwid){
  wpSignedRequest(req, `/api/wp/member-summary/${zwid}`);
  let rider = null;
  try { rider = (await fetchRoster()).riders.find(r => String(r.riderId) === zwid) || null; } catch (e) { return sendJSON(res, 503, { error: 'The club roster is not available right now.' }); }
  if (!rider || !rider.name) return sendJSON(res, 200, { known: false });
  const [ro, results] = await Promise.allSettled([rideOn.overview({ zwid, name: rider.name }), clubResults.mine(zwid)]);
  const o = ro.status === 'fulfilled' ? ro.value : null;
  sendJSON(res, 200, {
    known: true,
    at: new Date().toISOString(),
    name: rider.name,
    results: results.status === 'fulfilled' ? results.value.slice(0, 3).map(r => ({ title: r.title, time: r.time, pos: r.pos, catPos: r.catPos, cat: r.cat, field: r.field, kudos: r.kudos })) : [],
    rideOn: o ? { received: o.received, streak: o.streak, upcoming: o.upcoming } : null,
    challenges: await challenges.listFor({ zwid, name: rider.name }).then(rows => createChallengesPublic(rows, new Date().toISOString().slice(0, 7))).catch(() => []),   // this month's club challenges with this rider's own progress (the website shows them, so there is one challenge system)
    year: yearSummary(o && o.year, results.status === 'fulfilled' ? results.value : []),
  });
}

// A signed-in member session for a Zwift ID, built the same way as at sign-in (the associate check included). Used by the one-time email links.
async function memberSessionFor(zwid){
  const { members, riders } = await fetchRoster(), record = members && uniqueMembers(members).find(m => String(m.zwift_id) === zwid), rider = (riders || []).find(r => String(r.riderId) === zwid);
  if (!record && !rider) return null;
  if (record && record.status === 'left') return null;
  const associate = await assoc.classify({ zwid, record, rider }), name = (rider && rider.name) || (record && record.name); if (!name) return null;
  return { zwid, name, assoc: !!associate, token: signToken('member', { zwid, name, ...(associate ? { assoc: true } : {}) }) };
}
// The member list is fetched once more a second later when the first attempt fails:
// cryogen.team sometimes answers late or not at all, and one retry is usually enough.
async function fetchMembers(auth){
  try { return await wpGet('/members', auth); }
  catch (e) { await new Promise(r => setTimeout(r, 1000)); return wpGet('/members', auth); }
}
async function fetchRoster(){
  // A failed member list is cached only briefly, so the next caller retries the source soon instead of serving the failure for five minutes.
  const ttl = rosterCache && rosterCache.membersError ? ROSTER_FAILED_TTL_MS : ROSTER_TTL_MS;
  if (rosterCache && Date.now() - rosterCache.at < ttl && await membersChangedAt() <= rosterCache.at) return rosterCache;
  const auth = process.env.WP_API_USER && process.env.WP_API_APP_PASSWORD
    ? `${process.env.WP_API_USER}:${process.env.WP_API_APP_PASSWORD}` : null;
  const [club, members] = await Promise.allSettled([
    loadRiders(),
    auth ? fetchMembers(auth) : Promise.reject(new Error('not configured')),
  ]);
  if (club.status === 'rejected') throw club.reason;
  const roster = club.value;
  rosterCache = {
    at: Date.now(),
    riders: roster.riders,
    ridersUpdatedAt: roster.updatedAt,
    ridersStale: roster.stale,
    members: members.status === 'fulfilled' && Array.isArray(members.value) ? members.value : null,
    membersError: members.status === 'rejected' ? members.reason.message : null,
  };
  return rosterCache;
}

// WordPress can hold several records for one Zwift ID (test entries, re-registrations).
// Everything here uses the last one, so what the page shows is what a save changes.
// "Half" and "associate" are the same membership: WordPress records still saying half are read as associate everywhere in the app.
const normTier = t => (String(t || '').toLowerCase() === 'half' ? 'associate' : t);

// Whether WordPress holds the value that was sent. WordPress stores the associate tier as 'half'.
const savedAs = (k, got, sent) => (k === 'tier' ? normTier(got) === normTier(sent) : String(got) === String(sent));

function uniqueMembers(list){
  const byId = new Map();
  for (const m of Array.isArray(list) ? list : []){
    if (/^\d+$/.test(String(m.zwift_id))) byId.set(String(m.zwift_id), m);
  }
  return [...byId.values()];
}

async function handleRoster(req, res){
  // Signed out (login screen) there is nothing to show: the roster and member list are for signed-in people only.
  if (memberLoginRequired() && !roleFromRequest(req) && !memberFromRequest(req)) return sendJSON(res, 200, { riders: [], members: undefined, membersAvailable: false, locked: true, roster: null });
  const { riders, ridersUpdatedAt, ridersStale, members: allMembers, membersError } = await fetchRoster();
  const members = allMembers && uniqueMembers(allMembers);
  const staff = ['admin', 'mod'].includes(roleFromRequest(req));
  const stale = ridersStale || Date.now() - ridersUpdatedAt >= RIDERS_FRESH_MS;
  // Everyone sees name/status/tier; off-boarding progress is staff-only.
  // Riders who have left are staff business: their names go only to staff.
  const memberView = members && members.filter(m => staff || m.status !== 'left').map(m => ({
    zwift_id: m.zwift_id, name: m.name, status: m.status, tier: normTier(m.tier),
    ...(staff ? { offboard_discord: m.offboard_discord, offboard_fb: m.offboard_fb, offboard_zp: m.offboard_zp } : {}),
  }));
  sendJSON(res, 200, {
    riders,
    members: memberView,
    membersAvailable: Array.isArray(allMembers),
    membersError: staff ? membersError : undefined,
    roster: { updatedAt: new Date(ridersUpdatedAt).toISOString(), stale },
  });
}

// Staff edits to a member record, saved to WordPress with the server's credentials.
const MEMBER_FIELDS = {
  tier: ['full', 'associate'],   // 'half' is accepted from older callers and saved as 'associate'
  status: ['active', 'suspended', 'left'],
  offboard_discord: ['0', '1'],
  offboard_fb: ['0', '1'],
  offboard_zp: ['0', '1'],
};
const MEMBER_VIEW_KEYS = ['zwift_id', 'name', 'status', 'tier', 'offboard_discord', 'offboard_fb', 'offboard_zp'];

// The fields staff may change on a member record, checked against what each may hold.
function memberChanges(body){
  const changes = {};
  if (body.tier === 'half') body.tier = 'associate';
  for (const [k, allowed] of Object.entries(MEMBER_FIELDS)){
    if (body[k] === undefined) continue;
    if (!allowed.includes(String(body[k]))) throw new HttpError(400, `invalid ${k}`);
    changes[k] = String(body[k]);
  }
  if (!Object.keys(changes).length) throw new HttpError(400, 'nothing to change');
  return changes;
}

// Staff change the same fields on many members at once (tier, status, off-boarding ticks). The member list is read once, the records are
// saved a few at a time, and each is checked afterwards from WordPress's own reply or a re-read, as for a single save. Anything that
// could not be saved is listed by Zwift ID with the reason; running out of time reports the rest as not attempted.
const BULK_MEMBERS_MAX = 100;
async function handleMemberBulk(req, res){
  requireRole(req, ['admin', 'mod']);
  const body = await readJSONBody(req);
  const zwids = [...new Set((Array.isArray(body.zwids) ? body.zwids : []).map(String))];
  if (!zwids.length) throw new HttpError(400, 'Pick at least one member.');
  if (zwids.length > BULK_MEMBERS_MAX) throw new HttpError(400, `Change at most ${BULK_MEMBERS_MAX} members at a time.`);
  if (!zwids.every(z => /^\d+$/.test(z))) throw new HttpError(400, 'Zwift IDs are numbers only.');
  const changes = memberChanges(body.changes && typeof body.changes === 'object' ? { ...body.changes } : {});
  const auth = wpAuth();
  if (!auth) throw new HttpError(503, 'WordPress member records are not configured on the server.');
  const started = Date.now();
  const byId = new Map(uniqueMembers(await wpGet('/members', auth)).map(m => [String(m.zwift_id), m]));
  const results = [], echoed = new Map();
  const todo = zwids.filter(z => { if (byId.has(z)) return true; results.push({ zwid: z, ok: false, error: 'no member record in WordPress' }); return false; });
  for (let i = 0; i < todo.length; i += 5){
    if (Date.now() - started > 7000){ for (const z of todo.slice(i)) results.push({ zwid: z, ok: false, error: 'not attempted (out of time): select these again and re-run' }); break; }
    await Promise.all(todo.slice(i, i + 5).map(async z => {
      try {
        const rec = byId.get(z);
        const r = await fetch(`${WP_API}/members/${encodeURIComponent(rec.id ?? z)}`, {
          method: 'PATCH',
          headers: { 'User-Agent': 'cryogen-proxy/2.0', Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(auth).toString('base64')}` },
          body: JSON.stringify(changes),
        });
        const text = await r.text();
        if (!r.ok) throw new Error(`WordPress refused the change (${r.status})`);
        try { echoed.set(z, JSON.parse(text) || {}); } catch (e) { /* not JSON */ }
        results.push({ zwid: z, ok: true });
      } catch (e) { results.push({ zwid: z, ok: false, error: e.message }); }
    }));
  }
  if (results.some(r => r.ok)) await markMembersChanged(); else rosterCache = null;
  if (results.some(r => r.ok)){
    const after = new Map(uniqueMembers(await wpGet('/members', auth)).map(m => [String(m.zwift_id), m]));
    for (const r of results) {
      if (!r.ok) continue;
      const missed = Object.keys(changes).filter(k => !savedAs(k, after.get(r.zwid)?.[k], changes[k]) && !savedAs(k, (echoed.get(r.zwid) || {})[k], changes[k]));
      if (missed.length){ r.ok = false; r.error = `WordPress did not keep the change (${missed.join(', ')})`; }
    }
  }
  const order = new Map(zwids.map((z, i) => [z, i]));
  results.sort((a, b) => order.get(a.zwid) - order.get(b.zwid));
  await zrl.logChange(req, '/api/members/bulk', { changes, count: zwids.length, saved: results.filter(r => r.ok).length }, { staffOnly: true }).catch(e => console.error('Log:', e.message));
  sendJSON(res, 200, { changes, results, saved: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length });
}

async function handleMemberUpdate(req, res, zwiftId){
  requireRole(req, ['admin', 'mod']);
  const body = await readJSONBody(req);
  const changes = memberChanges(body);
  const auth = process.env.WP_API_USER && process.env.WP_API_APP_PASSWORD
    ? `${process.env.WP_API_USER}:${process.env.WP_API_APP_PASSWORD}` : null;
  if (!auth) throw new HttpError(503, 'WordPress member records are not configured on the server.');

  const find = list => uniqueMembers(list).find(m => String(m.zwift_id) === String(zwiftId));
  const record = find(await wpGet('/members', auth));
  if (!record) throw new HttpError(404, 'This rider has no member record in WordPress.');
  const recordId = record.id ?? zwiftId;
  const r = await fetch(`${WP_API}/members/${encodeURIComponent(recordId)}`, {
    method: 'PATCH',
    headers: {
      'User-Agent': 'cryogen-proxy/2.0', Accept: 'application/json', 'Content-Type': 'application/json',
      Authorization: `Basic ${Buffer.from(auth).toString('base64')}`,
    },
    body: JSON.stringify(changes),
  });
  const replyText = await r.text();
  if (!r.ok){
    let message = '';
    try { message = JSON.parse(replyText).message || ''; } catch (e) { /* not JSON */ }
    throw new HttpError(502, `WordPress refused the change (${r.status}${message ? `: ${message}` : ''}).`);
  }
  // The plugin doesn't document its fields, so read the record back rather than trust the 200.
  const after = find(await wpGet('/members', auth));
  // WordPress echoes the fields it applied (e.g. {"ok":true,"id":1,"tier":"half"}); that counts as saved too.
  let echoed = {};
  try { echoed = JSON.parse(replyText) || {}; } catch (e) { /* not JSON */ }
  const missed = Object.keys(changes).filter(k => !savedAs(k, after?.[k], changes[k]) && !savedAs(k, echoed[k], changes[k]));
  if (missed.length){
    // The plugin's fields aren't documented, so say what was sent and what came back (no secrets in any of it).
    throw new HttpError(502, `WordPress accepted the request but didn't save: ${missed.join(', ')}. ` +
      `Patched /members/${recordId} with ${JSON.stringify(changes)}; WordPress replied ${replyText.slice(0, 200)}; ` +
      `record fields: ${Object.keys(record).join(', ')}.`);
  }
  await markMembersChanged();
  sendJSON(res, 200, { member: { ...pick(after, MEMBER_VIEW_KEYS), ...changes } });
}

// ── Member sign-in (cryogen.team account) ──────────────────
// A small snippet on cryogen.team sends a logged-in member back here with a short-lived token:
//   base64url(JSON {zwid, name, exp, n}) + '.' + base64url(HMAC-SHA256(WP_SSO_SECRET, that first part))
// We check the signature, accept each token once, and hand the browser a member session.
const SSO_MAX_AGE_MS = 10 * 60 * 1000;
const WP_SSO_LOGIN_URL = process.env.WP_SSO_LOGIN_URL || 'https://cryogen.team/club-login';

function ssoRedirect(res, fragment){
  res.writeHead(302, { Location: `/#${fragment}`, 'Cache-Control': 'no-store' });
  res.end();
}

function readSsoToken(token){
  const secret = process.env.WP_SSO_SECRET;
  if (!secret) throw new HttpError(503, 'Sign-in with cryogen.team is not set up yet.');
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig) throw new HttpError(400, 'That sign-in link is not valid.');
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))){
    throw new HttpError(400, 'That sign-in link is not valid.');
  }
  let data;
  try { data = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch (e) { data = null; }
  if (!data || !/^\d{1,12}$/.test(String(data.zwid)) || !/^[\w-]{8,64}$/.test(String(data.n))){
    throw new HttpError(400, 'That sign-in link is not valid.');
  }
  const now = Date.now();
  if (!(data.exp > now) || data.exp > now + SSO_MAX_AGE_MS) throw new HttpError(400, 'That sign-in link has expired. Please try again.');
  return { zwid: String(data.zwid), name: String(data.name || ''), n: String(data.n) };
}

async function handleWpSso(req, res, token){
  try {
    const t = readSsoToken(token);
    const [fresh] = await redis([['SET', `cg:sso:${t.n}`, '1', 'NX', 'EX', '900']]);
    if (fresh !== 'OK') throw new HttpError(400, 'That sign-in link was already used. Please try again.');
    const lookup = async () => {
      const { riders, members } = await fetchRoster();
      return { record: members && uniqueMembers(members).find(m => String(m.zwift_id) === t.zwid), rider: riders.find(r => String(r.riderId) === t.zwid) };
    };
    let { record, rider } = await lookup();
    if (record && record.status === 'left') throw new HttpError(403, 'Your membership is no longer active.');
    // Not a full member yet (or marked as an associate): a signed session that is limited until staff approve the upgrade. Before limiting
    // anyone, look again with fresh data: someone who joined in the last few minutes must not be called an associate by an old copy.
    let associate = await assoc.classify({ zwid: t.zwid, record, rider });
    if (associate) {
      rosterCache = null;
      ({ record, rider } = await lookup());
      if (record && record.status === 'left') throw new HttpError(403, 'Your membership is no longer active.');
      associate = await assoc.classify({ zwid: t.zwid, record, rider });
    }
    const name = (rider && rider.name) || t.name;
    if (!name) throw new HttpError(403, 'Your Zwift ID is not in the club roster yet. Ask a moderator.');
    if (associate) await assoc.noteFirstSeen(t.zwid, name);
    await appOpen.note(t.zwid);
    ssoRedirect(res, `sso=${signToken('member', { zwid: t.zwid, name, ...(associate ? { assoc: true } : {}) })}`);
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    ssoRedirect(res, `sso_error=${encodeURIComponent(e.message)}`);
  }
}

// "Your season": one rider's ZRL, TTT, social-ride and ride-cover record in a single answer, for the card on their profile.
async function handleMeSeason(req, res){
  const member = memberFromRequest(req);
  if (!member) return sendJSON(res, 401, { error: 'Sign in with your cryogen.team account.' });
  sendJSON(res, 200, await seasonOf(member));
}

// A rider's own season recap, shared to the club channel only when they press the button (once a day).
async function handleMeSeasonShare(req, res){
  const member = memberFromRequest(req);
  if (!member) return sendJSON(res, 401, { error: 'Sign in with your cryogen.team account.' });
  if (!process.env.DISCORD_WEBHOOK_PUBLIC) return sendJSON(res, 409, { error: 'The club channel is not set up yet.' });
  const [fresh] = await redis([['HSETNX', 'cg:season:shared', `${member.zwid}:${new Date().toISOString().slice(0, 10)}`, '1']]);
  if (!fresh) return sendJSON(res, 429, { error: 'You already shared your season today.' });
  const d = await seasonOf(member), lines = [];
  if (d.zrl && d.zrl.placed) lines.push(`🚀 ZRL: picked for ${d.zrl.picked} of ${d.zrl.races} races${d.zrl.podiums ? `, ${d.zrl.podiums} podium${d.zrl.podiums === 1 ? '' : 's'}` : ''}`);
  if (d.ttt && d.ttt.weeks) lines.push(`🏁 TTT: ${d.ttt.weeks} week${d.ttt.weeks === 1 ? '' : 's'} raced${d.ttt.podiums ? `, ${d.ttt.podiums} podium${d.ttt.podiums === 1 ? '' : 's'}` : ''}`);
  if (d.rides && d.rides.attended) lines.push(`🚴 ${d.rides.attended} social ride${d.rides.attended === 1 ? '' : 's'}`);
  if (d.cover && d.cover.past) lines.push(`🧭 Ride cover: ${d.cover.led} led, ${d.cover.swept} swept`);
  if (!lines.length) { await redis([['HDEL', 'cg:season:shared', `${member.zwid}:${new Date().toISOString().slice(0, 10)}`]]); return sendJSON(res, 409, { error: 'There is nothing to share yet: race, ride or lead a ride first.' }); }
  const ok = await discord('public', { content: `⭐ **${discordEscape(member.name)}'s season**\n${lines.join('\n')}${d.highlights.length ? '\n' + d.highlights.join(' · ') : ''}` });
  sendJSON(res, 200, { ok });
}

async function seasonOf(member){
  const now = Date.now(), today = new Date(now).toISOString().slice(0, 10);
  const names = new Set([member.name.toLowerCase()]);
  const part = async (label, fn) => { try { return await fn(); } catch (e) { console.error(`Season ${label}:`, e.message); return null; } };

  const zrlPart = await part('zrl', async () => {
    const data = await zrl.load();
    if (!data.round) return null;
    const my = zrl.myZrl(data, member, data.weekly, await zrl.loadResults());
    if (!my.team && !my.captainOf.length) return { round: data.round.name, placed: false };
    const past = my.weeks.filter(w => w.date <= today), picked = past.filter(w => w.picked);
    const scored = picked.filter(w => w.result && w.result.pts !== null);
    return { round: data.round.name, placed: true, team: my.team && my.team.name, races: past.length, picked: picked.length, answered: my.weeks.filter(w => w.mine).length, yes: my.weeks.filter(w => w.mine === 'yes').length,
      weeks: my.weeks.length, points: scored.reduce((n, w) => n + w.result.pts, 0), podiums: picked.filter(w => w.result && w.result.pos && w.result.pos <= 3).length };
  });

  const tttPart = await part('ttt', async () => {
    const [data, seasons] = await Promise.all([loadTtt(), loadSeasons()]);
    const choices = seasonChoices(seasons, data.archive), choice = choices[choices.length - 1];
    const ids = data.archive.filter(id => inSeason(id, choice)).slice(0, SEASON_MAX_WEEKS);
    const snaps = ids.length ? (await redis(ids.map(id => ['HGET', TTT_KEYS.archive, id]))).map(x => (x ? JSON.parse(x) : null)) : [];
    if (data.week && inSeason(data.week.date, choice) && Object.keys(data.week.results || {}).length) snaps.unshift({ week: data.week, signups: data.signups, assign: data.assign });
    const me = (seasonSummary(snaps, true).everyRider || []).find(r => names.has(r.name.toLowerCase()));
    return { season: choice.name, weeks: me ? me.weeks : 0, captain: me ? me.captain : 0, podiums: me ? me.podiums : 0 };
  });

  const ridesPart = await part('rides', async () => {
    const [rsvpRaw, rideRaw] = await redis([['HGETALL', KEYS.rsvps], ['HGETALL', KEYS.rides]]);
    const dates = new Map();
    for (let i = 0; i < (rideRaw || []).length; i += 2) { try { dates.set(rideRaw[i], JSON.parse(rideRaw[i + 1]).date); } catch (e) { /* skip */ } }
    let total = 0, past = 0;
    // Waitlisted riders have not joined the ride, so they are not counted.
    const rideMap = new Map();
    for (let i = 0; i < (rideRaw || []).length; i += 2) { try { rideMap.set(rideRaw[i], JSON.parse(rideRaw[i + 1])); } catch (e) { /* skip */ } }
    const flat = []; for (let i = 0; i < (rsvpRaw || []).length; i += 2) flat.push([rsvpRaw[i], rsvpRaw[i + 1]]);
    for (const e of ridecap.goingEntries(flat, rideMap)) {
      if (!names.has(e.name)) continue;
      total++;
      const d = dates.get(e.rideId);
      if (d && d < today) past++;
    }
    return { rsvps: total, attended: past };
  });

  const coverPart = await part('cover', () => cover.statsFor(member.zwid, now));
    const distancePart = await part('distance', async () => { const acts = await zwiftLink.activitiesOf(member.zwid).catch(() => []); let m = 0, up = 0; for (const a of acts) { m += Number(a.m) || 0; up += Number(a.up) || 0; } return { distanceKm: Math.round(m / 100) / 10, climbingM: Math.round(up) }; });

  const highlights = [];
  if (zrlPart && zrlPart.races >= 2 && zrlPart.picked === zrlPart.races) highlights.push('🏁 Raced every ZRL race so far');
  if (zrlPart && zrlPart.weeks && zrlPart.answered === zrlPart.weeks) highlights.push('✅ Answered availability for every ZRL race');
  if (zrlPart && zrlPart.podiums) highlights.push(`🥇 ${zrlPart.podiums} ZRL podium${zrlPart.podiums === 1 ? '' : 's'} with your team`);
  if (tttPart && tttPart.podiums) highlights.push(`🥇 ${tttPart.podiums} TTT podium${tttPart.podiums === 1 ? '' : 's'}`);
  if (coverPart && coverPart.past >= 5) highlights.push('🧭 Ride-cover regular');
  if (ridesPart && ridesPart.attended >= 10) highlights.push('🚴 Regular on the social rides');
  return { name: member.name, zrl: zrlPart, ttt: tttPart, rides: ridesPart, cover: coverPart, highlights, distanceKm: distancePart ? distancePart.distanceKm : 0, climbingM: distancePart ? distancePart.climbingM : 0 };
}
// A rider's fastest TTT time this season, from the team results of the weeks
// they rode. Times are stored per team as "24:31" or "1:02:05" (parseResults);
// the fastest is the smallest, and it is reported with the week it came from
// because courses differ week to week.
async function tttBestTime(member){
  try {
    const [data, seasons] = await Promise.all([loadTtt(), loadSeasons()]);
    const choices = seasonChoices(seasons, data.archive), choice = choices[choices.length - 1];
    if (!choice) return null;
    const ids = data.archive.filter(id => inSeason(id, choice)).slice(0, SEASON_MAX_WEEKS);
    const snaps = ids.length ? (await redis(ids.map(id => ['HGET', TTT_KEYS.archive, id]))).map(x => (x ? JSON.parse(x) : null)) : [];
    if (data.week && inSeason(data.week.date, choice) && Object.keys(data.week.results || {}).length) snaps.unshift({ week: data.week, signups: data.signups, assign: data.assign });
    const name = String(member.name || '').toLowerCase();
    let best = null;
    for (const w of seasonSummary(snaps).weeks){
      for (const t of w.teams || []){
        if (!(t.riders || []).some(n => String(n).toLowerCase() === name)) continue;
        const seconds = personalBest.parseTttTime(t.result && t.result.time);
        if (seconds == null) continue;
        if (!best || seconds < best.seconds) best = { seconds, time: t.result.time, date: w.date, title: w.title, team: t.name };
      }
    }
    return best;
  } catch (e) { console.error('TTT best time:', e.message); return null; }
}

async function handleMe(req, res){
  const member = memberFromRequest(req);
  if (!member) return sendJSON(res, 401, { error: 'Not signed in as a member.' });
  const { members } = await fetchRoster();
  const record = members && uniqueMembers(members).find(m => String(m.zwift_id) === member.zwid);
  const associate = member.assoc && await assoc.stillAssociate(member.zwid);
  sendJSON(res, 200, { zwid: member.zwid, name: member.name, tier: record && normTier(record.tier), status: record && record.status, associate: !!associate });
}

// ── "Is everything working?" ───────────────────────────────
// Runs the real thing for each service the club relies on, one step at a time, and says what each gave back. It posts one short line to
// the admin channel and contacts Discord, Google and the database; it sends nothing to riders and writes no club data.
async function selfCheck(){
  const steps = [];
  const step = async (id, label, fn) => {
    const started = Date.now();
    try { const [status, detail] = await withTimeout(Promise.resolve().then(fn), 10000); steps.push({ id, label, status, detail, ms: Date.now() - started }); }
    catch (e) { steps.push({ id, label, status: 'fail', detail: String(e.message || e).slice(0, 200), ms: Date.now() - started }); }
  };
  await step('db', 'Database', async () => { await redis([['GET', TTT_KEYS.week]]); return ['ok', 'Answered.']; });
  await step('admin', 'Admin channel post', async () => {
    if (!(DISCORD_HOOKS.admin || []).some(k => process.env[k])) return ['fail', 'DISCORD_WEBHOOK_ADMIN is not set.'];
    const ok = await discord('admin', { content: '🧪 Self-check from the dashboard: if you can read this, the admin channel works.' }, { noQueue: true });
    return ok ? ['ok', 'Posted (look for the 🧪 message in Discord).'] : ['fail', 'Discord did not accept the post. The webhook may be deleted or wrong.'];
  });
  await step('bot', 'Discord bot sign-in', async () => {
    if (!process.env.DISCORD_BOT_TOKEN) return ['skip', 'No bot token: reminders go to the channel only.'];
    const r = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bot ${process.env.DISCORD_BOT_TOKEN}`, 'User-Agent': 'cryogen-proxy/2.0' }, signal: AbortSignal.timeout(8000) });
    return r.ok ? ['ok', 'The bot token is accepted.'] : ['fail', `Discord answered ${r.status}: the bot token is wrong or was reset.`];
  });
  await step('buttons', 'Discord buttons key', async () => {
    const k = process.env.DISCORD_PUBLIC_KEY || '';
    if (!k) return ['skip', 'Not set: the Yes / Maybe / No buttons are off.'];
    return /^[0-9a-f]{64}$/i.test(k.trim()) ? ['ok', 'The key looks right. The Developer Portal does the real check when you save the endpoint URL.'] : ['fail', 'The key should be 64 letters and numbers (copy "Public Key" from General Information).'];
  });
  await step('push', 'Push notifications', async () => {
    if (!push.configured()) return ['skip', 'Not switched on (VAPID keys).'];
    const [n] = await redis([['HLEN', push.KEY]]);
    return ['ok', `Keys are valid; ${n} device${n === 1 ? '' : 's'} registered.`];
  });
  await step('sheets', 'Google sign-in', async () => {
    const st = gsheets.status();
    if (!st.configured) return ['skip', st.error || 'GOOGLE_SERVICE_ACCOUNT_JSON is not set.'];
    await gsheets.accessToken();
    return ['ok', `Google accepted ${st.email}. Share each sheet with that address.`];
  });
  await step('backup', 'Backup copy restores', async () => {
    const v = await backup.verify(Date.now(), true);
    return v.ok ? ['ok', `The copy ${v.id} was read back correctly.`] : ['fail', (v.problems || []).join(' ') || 'The test restore failed.'];
  });
  await step('assistant', 'Assistant key', async () => process.env.ANTHROPIC_API_KEY ? ['ok', 'Set (not called, to save cost).'] : ['skip', 'Not set: the assistant is off.']);
  return { at: new Date().toISOString(), steps, ok: steps.every(x => x.status !== 'fail'), failing: steps.filter(x => x.status === 'fail').length };
}

// ── System health (admin) ──────────────────────────────────
// Reports what is configured and reachable, never any secret values. Nothing here posts to
// Discord or calls the (rate-limited) club roster source.
const withTimeout = (promise, ms = 8000) => {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};
const ago = ms => { const m = Math.max(0, Math.round(ms / 60000)); return m < 90 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
const ukWhen = ms => `${new Date(ms).toLocaleString('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} UK`;
const wpAuth = () => (process.env.WP_API_USER && process.env.WP_API_APP_PASSWORD ? `${process.env.WP_API_USER}:${process.env.WP_API_APP_PASSWORD}` : null);

let healthCache = { at: 0, body: null };
let raceCache = null;
let liveBoardCache = null;
async function healthChecks(){
  const run = (id, label, fn) => withTimeout(Promise.resolve().then(fn))
    .then(([status, detail]) => ({ id, label, status, detail }))
    .catch(e => ({ id, label, status: 'fail', detail: e.message }));
  return Promise.all([
    run('usage', 'Daily usage', async () => {
      const [raw, aiRaw] = await redis([['HGETALL', USAGE_KEY], ['HGETALL', 'cg:ai:usage']]);
      const day = usageDay(), get = k => Number(pairs(raw).find(([f]) => f === `${day}:${k}`)?.[1]) || 0;
      const r = get('redis') + usage.redis, d = get('discord') + usage.discord, limit = REDIS_DAILY_LIMIT();
      const ai = k => Number(pairs(aiRaw).find(([f]) => f === `${day}:${k}`)?.[1]) || 0;
      const monthly = (Number(pairs(raw).find(([f]) => f === `m:${day.slice(0, 7)}`)?.[1]) || 0) + usage.redis, mLimit = REDIS_MONTHLY_LIMIT(), mPct = Math.round(monthly / mLimit * 100);
      if (monthly >= mLimit * 0.7) return [monthly >= mLimit * 0.9 ? 'fail' : 'warn', `${mPct}% of this month's storage plan is used (about ${monthly.toLocaleString('en-GB')} of ${mLimit.toLocaleString('en-GB')} commands; counts are a floor). When it runs out, pages show saved data and nothing new saves: upgrade the Upstash plan or cut what is polling.`];
      const detail = `Today so far: about ${r} storage commands (alert at ${Math.round(limit * 0.8)} of ${limit}), ${d} Discord posts; this month about ${mPct}% of the plan. Counts are a floor.${ai('calls') ? ` AI today: ${ai('calls')} answers, ${ai('in')} tokens in, ${ai('out')} tokens out.` : ''}`;
      return [r >= limit * 0.8 ? 'warn' : 'ok', r >= limit * 0.8 ? `${detail} Close to the daily limit: check the Upstash plan or what is polling.` : detail];
    }),
    run('outbox', 'Discord messages waiting to send', async () => {
      const [n] = await redis([['HLEN', OUTBOX_KEY]]);
      return n ? ['warn', `${n} message${n === 1 ? ' is' : 's are'} waiting to be retried (Discord was busy or refused them). They are retried every 15 minutes for a day.`] : ['ok', 'None waiting.'];
    }),
    run('storage', 'Shared storage (Redis)', async () => {
      const started = Date.now();
      await redis([['GET', TTT_KEYS.week]]);
      const cfg = redisConfig(), where = process.env.REDIS_URL && (!cfg || process.env.REDIS_PREFER_TCP === '1') ? process.env.REDIS_URL : cfg && cfg.base;
      let host = ''; try { host = new URL(where).hostname.split('.')[0]; } catch (e) { /* no name to show */ }
      return ['ok', `Reachable (${Date.now() - started} ms)${host ? `; database: ${host}` : ''}`];
    }),
    run('members', 'WordPress member records', async () => {
      const auth = wpAuth();
      if (!auth) return ['warn', 'Not configured (WP_API_USER / WP_API_APP_PASSWORD): everyone shows as active and member edits are unavailable.'];
      const list = await wpGet('/members', auth);
      const unique = uniqueMembers(list);
      return ['ok', `${unique.length} members read; ${list.length - unique.length} duplicate or placeholder rows ignored.`];
    }),
    run('roster', 'Club roster (ZwiftRacing.app)', async () => {
      const [raw] = await redis([['GET', RIDERS_KEY]]);
      if (!raw) return ['warn', 'No saved copy yet. It is fetched the first time someone opens the dashboard.'];
      const saved = JSON.parse(raw);
      const age = Date.now() - saved.at;
      return [age > 24 * 3600 * 1000 ? 'warn' : 'ok', `${saved.riders.length} riders; shared copy refreshed ${ago(age)}.`];
    }),
    // Google's sheet endpoint is sometimes slow for a few seconds. The check gets two short tries inside its own time limit, and a slow
    // answer after a recent good one is a warning (it passes again by itself), not a failure.
    run('sheet', 'Google Sheet (TEAM LIST)', async () => {
      const tab = SHEET_TABS['ttt-sheet'], half = Math.min(sheetTimeoutMs(), 3500);
      let body, last;
      for (let i = 0; i < 2 && body === undefined; i++) {
        try { body = await fetchTab(tab, 1, SHEET_ID, half); } catch (e) { last = e; }
      }
      if (body === undefined) {
        const [saved] = await redis([['GET', 'cg:health:sheet-ok']]).catch(() => [null]);
        const age = saved ? Date.now() - Number(saved) : Infinity;
        if (last && last.status === 504 && age < 24 * 3600 * 1000) return ['warn', `Google Sheets is slow to answer right now. It last answered ${ago(age)}; this clears by itself.`];
        throw last;
      }
      await redis([['SET', 'cg:health:sheet-ok', String(Date.now())]]).catch(() => {});
      return ['ok', `Reachable; ${parseGviz(body).rows.length} rows.`];
    }),
    run('discord', 'Discord webhooks', async () => {
      const pub = Boolean(process.env.DISCORD_WEBHOOK_PUBLIC), adm = Boolean(process.env.DISCORD_WEBHOOK_ADMIN);
      const zp = Boolean(process.env.DISCORD_WEBHOOK_ZRL_PUBLIC), za = Boolean(process.env.DISCORD_WEBHOOK_ZRL_ADMIN);
      const zrl = `ZRL club channel: ${zp ? 'own channel' : pub ? 'shares the TTT club channel' : 'NOT set'} · ZRL admin channel: ${za ? 'own channel' : adm ? 'shares the TTT admin channel' : 'NOT set'}`;
      return [pub && adm ? 'ok' : 'warn', `Club channel: ${pub ? 'set' : 'NOT set'} · Admin channel: ${adm ? 'set' : 'NOT set'} · ${zrl}. (Not tested here, to avoid posting.)`];
    }),
    run('week', 'TTT week', async () => {
      const { week } = await loadTtt();
      if (!week) return ['warn', 'No TTT week is running.'];
      const sch = scheduleFor(week);
      const state = `${week.title}: sign-ups ${week.open ? 'open' : 'closed'}${week.published ? ', line-ups published' : ''}.`;
      if (week.open && !sch.closesAt) return ['warn', `${state} No close time is set, so it won't close by itself.`];
      return ['ok', `${state}${week.open && sch.closesAt ? ` Closes ${ukWhen(sch.closesAt)}.` : ''} Next week starts ${ukWhen(sch.nextWeekAt)}.`];
    }),
    run('zrl', 'ZRL round', async () => zrl.healthRow(await zrl.load())),
    run('backup', 'Backups', async () => backup.healthRow()),
    run('cover', 'Ride cover (leaders and sweepers)', async () => cover.healthRow(await cover.load())),
    run('ladder', 'Zwift Club Ladder', async () => ladder.healthRow()),
    run('drs', 'DIRT Racing Series', async () => drs.healthRow()),
    run('assoc', 'Associate members', async () => assoc.healthRow()),
    run('sheetsync', 'Google Sheet sync', () => sheetSync.healthRow()),
    run('comms', 'Discord messages (Comms)', async () => {
      const auth = wpAuth();   // member records only: this check never calls the rate-limited roster source
      const [s, list, auto] = await Promise.all([comms.stats(), auth ? wpGet('/members', auth).catch(() => null) : null, comms.getSettings()]);
      const total = list ? uniqueMembers(list).filter(m => m.status === 'active').length : null;
      const bot = !!process.env.DISCORD_BOT_TOKEN, parts = [`${s.linked}${total === null ? '' : ` of ${total}`} members have a Discord ID saved (${s.verified} verified)`, bot ? 'direct messages on' : 'direct messages off (no bot token)', comms.oauthOn() ? 'sign in with Discord on' : 'sign in with Discord off', auto.autoNudge ? 'automatic reminders on' : 'automatic reminders off'];
      return [bot || !auto.autoNudge ? 'ok' : 'warn', `${parts.join(' · ')}.`];
    }),
    run('cron', 'Scheduled runs (GitHub workflow)', async () => {
      if (!process.env.CRON_SECRET) return ['fail', 'CRON_SECRET is not set, so reminders, closing and rollover only run when someone opens the TTT page.'];
      const [last] = await redis([['GET', CRON_LAST_KEY]]);
      if (!last) return ['warn', 'CRON_SECRET is set but no scheduled run has been recorded yet (the workflow runs every 15 minutes).'];
      const age = Date.now() - Date.parse(last);
      const [bad] = await redis([['GET', CRON_FAILED_KEY]]);
      if (bad) { const b = JSON.parse(bad); return ['fail', `Last scheduled run ${ago(age)}, but ${b.failed.map(f => `the ${f.job} job failed (${f.error})`).join('; ')}.`]; }
      if (age <= 45 * 60000) return ['ok', `Last scheduled run ${ago(age)}.`];
      // GitHub's own schedule often runs hours apart, so a gap alone is a warning; a day of silence is a failure.
      return [age <= 26 * 3600000 ? 'warn' : 'fail', `Last scheduled run ${ago(age)}. Expected every 15 minutes: without a QStash schedule (see README) the TTT only runs on time when someone opens the page.`];
    }),
    run('wpsync', 'Member sync from cryogen.team', async () => {
      if (!process.env.WP_SYNC_SECRET) return ['warn', 'WP_SYNC_SECRET is not set, so edits made on cryogen.team take up to 5 minutes to show here.'];
      const at = await membersChangedAt();
      return ['ok', at ? `On. Last member change seen ${new Date(at).toISOString()}.` : 'On. No member change has been received yet.'];
    }),
    run('signin', 'Member sign-in (cryogen.team)', async () => process.env.WP_SSO_SECRET
      ? ['ok', 'On. Riders can sign in with their cryogen.team account.']
      : ['warn', 'WP_SSO_SECRET is not set, so the sign-in button is hidden.']),
    run('guests', 'Guest sign-ups', async () => memberLoginRequired()
      ? ['ok', 'Blocked: only signed-in members and staff can sign up, withdraw or RSVP.']
      : ['info', 'Allowed: anyone using the name-picker can sign up as anyone. Set REQUIRE_MEMBER_LOGIN=1 to block this.']),
    run('staff', 'Staff passwords and sessions', async () => {
      const missing = ['ADMIN_PASSWORD', 'MOD_PASSWORD'].filter(k => !process.env[k]);
      if (missing.length) return ['fail', `${missing.join(' and ')} not set, so that login is unavailable.`];
      return process.env.SESSION_SECRET
        ? ['ok', 'Both passwords set; sessions use SESSION_SECRET.']
        : ['info', 'Both passwords set. SESSION_SECRET is not set, so sessions are derived from the passwords (changing a password signs everyone out).'];
    }),
    run('deploy', 'Deployment', async () => ['info', `${process.env.VERCEL_ENV || 'local'}${process.env.VERCEL_GIT_COMMIT_SHA ? `, commit ${process.env.VERCEL_GIT_COMMIT_SHA.slice(0, 7)}` : ''}.`]),
  ]);
}

// ── Sheet proxy ────────────────────────────────────────────
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;

function gvizCell(cell){
  if (!cell || cell.v == null) return '';
  // Dates arrive as "Date(2026,9,16)" with a zero-based month; return YYYY-MM-DD.
  const d = typeof cell.v === 'string' && /^Date\((\d+),(\d+),(\d+)\)$/.exec(cell.v);
  if (d) return `${d[1]}-${String(+d[2] + 1).padStart(2, '0')}-${String(d[3]).padStart(2, '0')}`;
  return cell.f != null ? String(cell.f) : String(cell.v);
}

function parseGviz(textBody){
  const start = textBody.indexOf('{');
  const end = textBody.lastIndexOf('}');
  if (start < 0 || end < start) throw new HttpError(502, 'Unexpected response from Google Sheets.');
  const data = JSON.parse(textBody.slice(start, end + 1));
  if (data.status === 'error'){
    const msg = (data.errors || []).map(e => e.detailed_message || e.message).join('; ');
    throw new HttpError(502, `Google Sheets: ${msg || 'error'}`);
  }
  const cols = data.table.cols;
  let rows = data.table.rows.map(r => cols.map((c, i) => gvizCell((r.c || [])[i])));
  let headers = cols.map(c => (c.label || '').trim().replace(/^#(REF!|N\/A|VALUE!|NAME\?|ERROR!)$/, ''));
  // If Google didn't detect a usable header row (e.g. a laid-out sheet with titles a few rows
  // down and other blocks further right), take the leftmost block of filled columns, use its
  // first row with at least 3 filled cells as the headers, and keep only those columns.
  if (headers.filter(Boolean).length < 2 && rows.length){
    const used = cols.map((c, i) => rows.some(r => r[i] !== ''));
    const start = used.indexOf(true);
    let end = start;
    while (end + 1 < used.length && used[end + 1]) end++;
    const inBlock = i => i >= start && i <= end;
    const at = start < 0 ? -1 : rows.findIndex(r => r.filter((v, i) => inBlock(i) && v !== '').length >= 3);
    if (at >= 0){
      const keepCols = rows[at].map((v, i) => (inBlock(i) && v !== '' ? i : -1)).filter(i => i >= 0);
      headers = keepCols.map(i => rows[at][i]);
      rows = rows.slice(at + 1).map(r => keepCols.map(i => r[i]));
    }
  }
  headers = headers.map((h, i) => h || `Column ${i + 1}`);
  // This data is public, so never pass on email columns or email-looking values, nor the
  // personal columns (gender, free-text comments) that the dashboard doesn't use.
  const keep = headers.map((h, i) => !/e-?mail|^\s*(gender|sex|comments?|notes?)\s*$/i.test(h) && !rows.some(r => EMAIL_RE.test(r[i])));
  headers = headers.filter((h, i) => keep[i]);
  rows = rows
    .filter(r => r.some(v => v !== ''))
    .map(r => Object.fromEntries(r.filter((v, i) => keep[i]).map((v, i) => [headers[i], v])));
  return { headers, rows };
}

// Google can be slow; without a limit the request would hang until Vercel cuts the function off with no message.
const sheetTimeoutMs = () => Number(process.env.SHEET_TIMEOUT_MS) || 6000;

async function fetchTab(tab, headerRows = 1, sheetId = SHEET_ID, timeoutMs = sheetTimeoutMs()){
  const sheetUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?tqx=out:json&headers=${headerRows}&sheet=${encodeURIComponent(tab)}`;
  let r, body;
  try {
    r = await fetch(sheetUrl, { headers: { 'User-Agent': 'cryogen-proxy/2.0' }, signal: AbortSignal.timeout(timeoutMs) });
    body = await r.text();
  } catch (e) {
    if (e && e.name === 'TimeoutError') throw new HttpError(504, 'Google Sheets did not answer in time. Try again in a moment.');
    throw new HttpError(502, 'Google Sheets could not be reached.');
  }
  if (!r.ok) throw new HttpError(502, `Google Sheets returned ${r.status} for tab "${tab}".`);
  if (/^\s*</.test(body)) throw new HttpError(502, 'The Google Sheet is not shared publicly ("Anyone with the link can view").');
  return body;
}

// Every cell of a tab as plain strings (no header row), for tabs laid out as a board rather than a table.
// Google answers an unknown tab name with the first tab, so a wrong name cannot be told apart from the first
// tab here: callers check that what came back is the layout they expect.
async function fetchGrid(tab, sheetId = SHEET_ID){
  const body = await fetchTab(tab, 0, sheetId);
  const table = JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1)).table || {};
  return (table.rows || []).map(r => (r.c || []).map(c => (c && c.v !== null && c.v !== undefined ? String(c.v) : (c && c.f) || '').trim()));
}

async function handleSheet(endpoint, res){
  const tab = SHEET_TABS[endpoint];
  // Google silently returns the first tab when the named one doesn't exist. Detect that by
  // comparing with what a tab name that can't exist returns.
  const [body, fallback] = await Promise.all([fetchTab(tab), fetchTab(`__no_such_tab_${Date.now()}`)]);
  const columns = b => JSON.stringify(JSON.parse(b.slice(b.indexOf('{'), b.lastIndexOf('}') + 1)).table?.cols || null);
  const cols = columns(body);
  if (cols !== 'null' && cols === columns(fallback)){
    throw new HttpError(404, `The Google Sheet has no tab named "${tab}".`);
  }
  const { headers, rows } = parseGviz(body);
  const updated = new Date().toISOString();
  sendJSON(res, 200, { headers, rows, updated });
}

// ── Static files (local dev and Hostinger; Vercel serves public/ itself) ──
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
// The same headers vercel.json gives every page, so the app behaves the same on Hostinger.
const STATIC_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()' };
const COMPRESSIBLE = /^(text\/|application\/(javascript|json|xml|manifest\+json)|image\/svg)/;
const zlib = require('zlib');
// Pages and scripts are re-checked on every visit (cheap with an ETag); pictures and vendored libraries are kept a week. Script URLs carry
// ?v=<shell version> (see public/sw.js) because the Hostinger CDN overrides this header with max-age=604800 for .js files: the version in
// the URL, not this header, is what gets a new deploy past that cache. The query string never reaches here (pathname only), so a
// versioned script is served exactly like the plain one.
function cacheFor(rel){
  if (/\.(html|json|webmanifest|txt|xml)$/.test(rel) || rel === '/sw.js') return 'no-cache';
  if (/^\/vendor\/|\.(png|jpe?g|webp|svg|ico|woff2)$/.test(rel)) return 'public, max-age=604800';
  if (/\.(js|mjs|css)$/.test(rel)) return 'no-cache';
  return 'no-cache';
}

function serveStatic(req, res, reqPath){
  const rel = reqPath === '/' ? '/index.html' : reqPath;
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel));
  let st = null;
  try { if (filePath.startsWith(PUBLIC_DIR + path.sep)) st = fs.statSync(filePath); } catch (e) { st = null; }
  if (!st || !st.isFile()) return sendJSON(res, 404, { error: 'Not found' });
  const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = { ...STATIC_HEADERS, 'Content-Type': type, 'Cache-Control': cacheFor(rel), ETag: etag, Vary: 'Accept-Encoding' };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
  const accept = String(req.headers['accept-encoding'] || '');
  const enc = COMPRESSIBLE.test(type) && st.size > 1024 ? (/\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : '') : '';
  if (enc) headers['Content-Encoding'] = enc; else headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  if (!enc) return stream.pipe(res);
  stream.pipe(enc === 'br' ? zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }) : zlib.createGzip({ level: 6 })).pipe(res);
}

// What search engines and AI tools read first. They are made from SITE_URL so each copy of the app names its own address.
const CRAWL_PAGES = [['/', 'Member portal: sign in, sign up for races and rides'], ['/club.html', 'Public season tables, results and next races'], ['/join.html', 'Join Team CRYO-GEN'], ['/live.html', 'Race-day board: what is racing next and where the teams stand']];
function crawlFile(pathname){
  if (pathname === '/robots.txt') return ['text/plain; charset=utf-8', ['User-agent: *', 'Allow: /', 'Disallow: /api/', '', '# AI assistants and answer engines are welcome to read the public pages.', ...['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'CCBot'].flatMap(b => [`User-agent: ${b}`, 'Allow: /', 'Disallow: /api/', '']), `Sitemap: ${SITE_ORIGIN}/sitemap.xml`, ''].join('\n')];
  if (pathname === '/sitemap.xml') return ['application/xml; charset=utf-8', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${CRAWL_PAGES.map(([p]) => `  <url><loc>${SITE_ORIGIN}${p}</loc><changefreq>${p === '/club.html' || p === '/live.html' ? 'daily' : 'weekly'}</changefreq></url>`).join('\n')}\n</urlset>\n`];
  if (pathname === '/llms.txt') return ['text/plain; charset=utf-8', `# Team CRYO-GEN\n\n> Team CRYO-GEN is a friendly Zwift cycling club. Members race the Zwift Racing League (ZRL), weekly team time trials (TTT), a club Ladder and a DIRT series, and ride together on weekly social rides. This site is the club's member app and its public results pages.\n\n## Public pages\n\n${CRAWL_PAGES.map(([p, d]) => `- [${d.split(':')[0]}](${SITE_ORIGIN}${p}): ${d}`).join('\n')}\n\n## Notes\n\n- Rider names and personal details are only shown to signed-in members; the public pages show team totals and results.\n- New riders can ask to join through the join page; a club volunteer replies.\n`];
  return null;
}

// ── ZRL (Zwift Racing League) ──────────────────────────────
// Round sign-up, time-zone demand and team setup live in lib/zrl.js (not in api/, where every file becomes a public function).
const areasLib = require('../lib/areas');
const staff = require('../lib/staff')({ redis, HttpError, requireRole, text, cleanAreas: areasLib.clean, onChange: u => volunteerAreas.forget(u) });   // personal staff accounts

// What the automation changed, with an undo (lib/autolog.js).
const autoLog = require('../lib/autolog')({ redis, HttpError, requireRole });
const wtrlSched = require('../lib/wtrlsched')({ redis });
const zrl = require('../lib/zrl')({
  wtrlSched,
  staffNameOf: req => String((sessionFromRequest(req) || {}).staffName || ''),
  autoLog, notify: (...a) => comms.notify(...a),   // comms is created further down
  redis, HttpError, text, requireRole, roleFromRequest, memberFromRequest, identify, discord, discordEscape, fetchRoster,
  validDate, ukTime, ukLabel, teamId, fetchGrid, zrlSheetId: process.env.ZRL_SHEET_ID || ZRL_SHEET_DEFAULT, siteUrl: SITE_URL,
  coverHonours: (since, now) => cover.honours(since, now),   // ride cover is created further down
});

// Ride cover (lib/cover.js): leaders and sweepers for the weekly social rides.
const whatsapp = require('../lib/whatsapp')({ redis, HttpError, requireRole, roleFromRequest });
const chatChannels = require('../lib/chatchannels')({ redis, HttpError, requireRole, roleFromRequest });
const cover = require('../lib/cover')({
  whatsapp: { send: async (t, x) => (await Promise.all([whatsapp.send(t, x), chatChannels.send(t, x)])).some(Boolean) },   // WhatsApp, Slack and Telegram, each only if switched on
  redis, HttpError, text, requireRole, roleFromRequest, memberFromRequest, discord, discordEscape, teamId, siteUrl: SITE_URL,
  dm: (...a) => comms.notify(...a),
});
async function handleCover(coverRoute, req, res){
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  const result = await coverRoute(req, body, parseRequestUrl(req).query);
  if (req.method === 'POST') await zrl.logChange(req, parseRequestUrl(req).pathname, { ...body, rows: undefined }, { staffOnly: false }).catch(e => console.error('Log:', e.message));
  sendJSON(res, 200, result);
}

// One event's finishers from ZwiftRacing.app (the organizer key stays on the server). Returns { results: [{ riderId, position, ... }], time, title }.
// The API allows one results request a minute, so callers ask once per event and treat a 404 as "not published yet".
async function fetchZrResults(id){
  if (!zrKeySet()) throw new HttpError(503, 'ZWIFTRACING_API_KEY is not set in Hostinger yet.');
  if (!/^\d{1,12}$/.test(String(id || ''))) throw new HttpError(400, 'The event id is a number (the end of the Zwift event link).');
  let r, data;
  try {
    r = await zrFetch(`https://api.zwiftracing.app/api/public/results/${id}`, { signal: AbortSignal.timeout(8000) });
    try { data = JSON.parse(await r.text()); } catch (e) { data = null; }
  } catch (e) {
    throw new HttpError(e && e.name === 'TimeoutError' ? 504 : 502, e && e.name === 'TimeoutError' ? 'ZwiftRacing.app did not answer in time.' : 'ZwiftRacing.app could not be reached.');
  }
  if (r.status === 429) throw new HttpError(429, `ZwiftRacing.app allows one results request a minute. Try again${data && data.retryAfter ? ` in ${data.retryAfter} seconds` : ' in a minute'}.`);
  if (r.status === 401) throw new HttpError(502, 'ZwiftRacing.app did not accept the key (401).');
  if (!r.ok || !data || !Array.isArray(data.results)) throw new HttpError(404, 'ZwiftRacing.app has no results for that event id yet.');
  return data;
}

// Club results (lib/clubresults.js): ZwiftRacing.app event results for CRYO-GEN riders, from staff-added links and the Ladder / DIRT calendar.
const clubResults = require('../lib/clubresults')({ redis, HttpError, requireRole, roleFromRequest, memberFromRequest, fetchZrResults, discord, discordEscape, siteUrl: SITE_URL,
  clubRiders: async () => new Map((await fetchRoster()).riders.map(r => [String(r.riderId), r.name])),
  moreEvents: () => zrl.eventLinks(),
  isCaptain: async zwid => { const { round } = await zrl.load(); return !!(round && round.teams.some(t => t.captain === String(zwid))); } });

// Zwift Club Ladder (lib/ladder.js): the 5v5 head-to-head ladder, roster of 15, three-rank line-ups.
const notices = require('../lib/notices')({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest });   // 📌 club notices on Home, with a Got it
const partners = require('../lib/partners')({ redis, HttpError, memberFromRequest, notify: (...a) => comms.notify(...a), rodeThisWeek: async () => (await rideOn.allStreaks()).filter(x => x.thisWeek).map(x => x.name), siteUrl: SITE_URL });   // 🚴‍♂️ ride partners
const mentoring = require('../lib/mentoring')({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, notify: (...a) => comms.notify(...a), siteUrl: SITE_URL });   // 🧭 member mentoring
const slots = require('../lib/slots')({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest });   // 📅 book a session
const rideIdeas = require('../lib/rideideas')({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest });   // 💡 ride ideas board
const rideGoal = require('../lib/ridegoal')({ redis, HttpError, memberFromRequest });   // 🎯 monthly ride goal
const rideCheckin = require('../lib/ridecheckin')({ redis, HttpError, requireRole, memberFromRequest });   // 📍 ride check-in
const paceMatch = require('../lib/pacematch')({ HttpError, memberFromRequest, fetchRoster });   // ⚡ is this ride for me?
const personalBest = require('../lib/personalbest')({ redis, HttpError, memberFromRequest, fetchRoster, tttBest: m => tttBestTime(m) });   // 🏆 personal records
const polls = require('../lib/polls')({ redis, HttpError, requireRole, memberFromRequest });   // 🗳️ club polls: staff ask, members vote
const ridePhotos = require('../lib/ridephotos')({ redis, HttpError, requireRole, memberFromRequest, loadState });   // 📸 photos on a ride, by riders who were on it
const rideOn = require('../lib/rideon')({ redis, HttpError, memberFromRequest, loadState, rsvpZwidKey: KEYS.rsvpZwid, notify: (...a) => comms.notify(...a) });   // 💪 Ride On: members cheer the riders they shared a social ride with
const ladder = require('../lib/ladder')({
  autoLog, notify: (...a) => comms.notify(...a), fetchZrResults, redis, HttpError, text, requireRole, roleFromRequest, memberFromRequest, discord, discordEscape, getRiders: async () => (await fetchRoster()).riders, siteUrl: SITE_URL,
});
async function handleLadder(ladderRoute, req, res){
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  const result = await ladderRoute(req, body, parseRequestUrl(req).query);
  if (req.method === 'POST') await zrl.logChange(req, parseRequestUrl(req).pathname, body, { staffOnly: true }).catch(e => console.error('Log:', e.message));
  sendJSON(res, 200, result);
}

// DIRT Racing Series (lib/drs.js): a squad of eight in a vELO division, a fixed Tuesday calendar, the best four finishers score.
const drs = require('../lib/drs')({
  autoLog, notify: (...a) => comms.notify(...a), fetchZrResults, redis, HttpError, text, requireRole, roleFromRequest, memberFromRequest, discord, discordEscape, siteUrl: SITE_URL,
  // Raw vELO ratings from the club roster the dashboard already caches: no ZwiftRacing.app calls of its own, so no rate limits to respect.
  getRatings: async () => Object.fromEntries((await fetchRoster()).riders.map(r => [String(r.riderId), { name: r.name, rating: Math.round((r.race && r.race.current && r.race.current.rating) || 0), cat: (r.race && r.race.current && r.race.current.mixed && r.race.current.mixed.category) || '' }])),
});
async function handleDrs(drsRoute, req, res){
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  const result = await drsRoute(req, body, parseRequestUrl(req).query);
  if (req.method === 'POST') await zrl.logChange(req, parseRequestUrl(req).pathname, body, { staffOnly: true }).catch(e => console.error('Log:', e.message));
  sendJSON(res, 200, result);
}

// Associate members (lib/assoc.js): a limited sign-in with a route to full membership.
async function wpSaveMember(zwiftId, changes){
  const auth = process.env.WP_API_USER && process.env.WP_API_APP_PASSWORD ? `${process.env.WP_API_USER}:${process.env.WP_API_APP_PASSWORD}` : null;
  if (!auth) return false;
  const record = uniqueMembers(await wpGet('/members', auth)).find(m => String(m.zwift_id) === String(zwiftId));
  if (!record) return false;
  const r = await fetch(`${WP_API}/members/${encodeURIComponent(record.id ?? zwiftId)}`, {
    method: 'PATCH',
    headers: { 'User-Agent': 'cryogen-proxy/2.0', Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(auth).toString('base64')}` },
    body: JSON.stringify(changes),
  });
  if (!r.ok) throw new HttpError(502, `WordPress refused the change (${r.status}).`);
  await markMembersChanged();
  return true;
}
const appOpen = require('../lib/appopen')({ redis, requireRole, members: async () => {
  const { members } = await fetchRoster(); const db = members && uniqueMembers(members);
  return (db || []).map(m => ({ zwid: m.zwift_id, name: m.name, status: m.status, tier: normTier(m.tier), joined: m.created_at ? String(m.created_at).replace(' ', 'T') : '' }));
} });
const assoc = require('../lib/assoc')({
  redis, HttpError, text, requireRole, memberFromRequest, discord, discordEscape, siteUrl: SITE_URL,
  // What an associate has done: social rides joined (RSVPs under their name) and team events (a TTT or ZRL sign-up).
  activityOf: async (zwid, name) => {
    const [rsvps, rideRaw, last, zrlSignup] = await redis([['HGETALL', KEYS.rsvps], ['HGETALL', KEYS.rides], ['HGET', TTT_KEYS.last, zwid], ['HGET', zrl.KEYS.signups, zwid]]);
    const mine = String(name || '').toLowerCase();
    // Only rides they are actually going on count towards the checklist, not a waitlist place.
    const rideMap = new Map();
    for (let i = 0; i < (rideRaw || []).length; i += 2) { try { rideMap.set(rideRaw[i], JSON.parse(rideRaw[i + 1])); } catch (e) { /* skip */ } }
    const flat = []; for (let i = 0; i < (rsvps || []).length; i += 2) flat.push([rsvps[i], rsvps[i + 1]]);
    const n = ridecap.goingEntries(flat, rideMap).filter(e => e.name === mine).length;
    return { rsvps: n, teamEvents: (last ? 1 : 0) + (zrlSignup ? 1 : 0) };
  },
  inClub: async zwid => { try { return (await fetchRoster()).riders.some(r => String(r.riderId) === String(zwid)); } catch (e) { return false; } },
  setWpTier: zwid => wpSaveMember(zwid, { tier: 'full' }),
  // The website's view of a rider: 'full', 'associate', or null when it holds no record. Throws when the member list is not available, so nothing is approved blind.
  notify: (z, t, o) => comms.notify(z, t, o),
  wpTierOf: async zwid => { const { members } = await fetchRoster(); if (!Array.isArray(members)) throw new HttpError(503, 'The website member list is not reachable right now. Try again in a minute.'); const m = uniqueMembers(members).find(x => String(x.zwift_id) === String(zwid)); return m ? (normTier(m.tier) === 'full' ? 'full' : 'associate') : null; },
  discordLinked: zwid => comms.linkedVerified(zwid),
  rosterMembers: async () => (await fetchRoster()).members,
});
// What a signed-in associate may call: the weekly TTT and ZRL sign-up, the other race sign-ups and the social-ride RSVPs, plus what the pages
// read and their own upgrade journey. Everything else answers "for full members".
const ASSOCIATE_ALLOWED = new Set(['GET /api/cevents', 'POST /api/cevents/signup', 'GET /api/results', 'GET /api/results/leaderboard', 'GET /api/me/results', 'GET /api/me', 'GET /api/me/details', 'POST /api/me/prefs', 'POST /api/me/request', 'GET /api/access/me', 'POST /api/feedback', 'GET /api/me/referral', 'GET /api/state', 'GET /api/roster', 'GET /api/proxy',
  'GET /api/ttt', 'GET /api/ttt/mine', 'GET /api/ttt/season', 'GET /api/ttt/archive', 'POST /api/ttt/signup', 'POST /api/ttt/withdraw', 'POST /api/ttt/repeat',
  'GET /api/zrl', 'GET /api/zrl/mine', 'GET /api/zrl/standings', 'GET /api/zrl/links', 'GET /api/feed', 'GET /api/streams', 'POST /api/zrl/signup', 'POST /api/zrl/withdraw', 'POST /api/zrl/availability',
  'POST /api/signups', 'POST /api/rsvps', 'POST /api/rsvps/cancel', 'POST /api/rsvps/guest', 'POST /api/rsvps/guest/remove', 'GET /api/polls', 'POST /api/polls/vote', 'GET /api/people/card', 'GET /api/me/pace', 'GET /api/me/checkin', 'POST /api/me/checkin', 'GET /api/me/ridegoal', 'POST /api/me/ridegoal', 'GET /api/rideideas', 'POST /api/rideideas', 'POST /api/rideideas/vote', 'POST /api/rideideas/remove', 'GET /api/notices', 'POST /api/notices/ack', 'GET /api/rides/rideon', 'GET /api/rides/club-streak', 'POST /api/rides/rideon', 'GET /api/rides/photos', 'POST /api/rides/photos', 'POST /api/rides/photos/remove',
  'GET /api/me/week', 'GET /api/club-calendar', 'POST /api/club-calendar/going', 'GET /api/me/tz', 'POST /api/me/tz', 'GET /api/me/calendar', 'POST /api/me/calendar', 'POST /api/me/calendar/remove', 'GET /api/spotlight', 'GET /api/racepath', 'POST /api/racepath/tick', 'GET /api/push/status', 'POST /api/push/subscribe', 'POST /api/push/unsubscribe', 'GET /api/me/quiet', 'GET /api/me/notify', 'POST /api/me/notify', 'POST /api/me/quiet', 'GET /api/me/away', 'POST /api/me/away', 'GET /api/me/discord', 'GET /api/me/discord/start', 'POST /api/me/discord', 'POST /api/me/discord/verify', 'POST /api/me/discord/prefs', 'POST /api/me/discord/remove', 'POST /api/me/discord/test', 'GET /api/assoc/status', 'POST /api/assoc/discord', 'POST /api/assoc/request', 'GET /api/me/signups', 'POST /api/me/signups', 'POST /api/me/zrl-details']);
async function handleAssoc(assocRoute, req, res){
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  const result = await assocRoute(req, body, parseRequestUrl(req).query);
  if (req.method === 'POST') await zrl.logChange(req, parseRequestUrl(req).pathname, body, { staffOnly: false }).catch(e => console.error('Log:', e.message));
  sendJSON(res, 200, result);
}

// Staff messages to Discord (lib/comms.js): everyone in the club channel, or chosen members by DM (with a bot) or @mention.
const push = require('../lib/webpush')({ redis, HttpError, requireRole, memberFromRequest, siteUrl: SITE_URL,
  staffIdFromRequest: req => { const x = sessionFromRequest(req); return x && ['admin', 'mod'].includes(x.role) ? `staff:${x.owner ? 'owner' : x.role}:${String(x.staffName || '').toLowerCase().slice(0, 30)}` : ''; } });   // riders and staff devices
const comms = require('../lib/comms')({ onAway: (...a) => rsvp.markAway(...a),
  push,
  buttonsFor: (series, id) => discordInteractions.buttons(series, id),   // created just below
  redis, HttpError, text, requireRole, roleFromRequest, memberFromRequest, discord,
  templates: req => commsTemplates.build(req),
  nudges: now => commsTemplates.nudges(now),
  siteUrl: SITE_URL,
  signReply: (zwid, a) => signToken('push-reply', { zwid: String(zwid), series: String(a.series), id: String(a.id) }, 24 * 3600000),
  signState: payload => signToken('discord-state', payload),
  readState: token => { const sess = sessionFromRequest({ headers: { authorization: `Bearer ${token}` } }); return sess && sess.role === 'discord-state' ? sess : null; },
  candidates: async () => {
    const out = new Map();
    try {
      const { riders, members } = await fetchRoster();
      for (const r of riders) out.set(String(r.riderId), r.name);
      for (const m of uniqueMembers(members || [])) if (m.name) out.set(String(m.zwift_id), m.name);
    } catch (e) { /* nothing to match against */ }
    return [...out].map(([zwid, name]) => ({ zwid, name }));
  },
  namesFor: async zwids => {
    const out = {};
    try {
      const { riders, members } = await fetchRoster();
      for (const r of riders) out[String(r.riderId)] = r.name;
      for (const m of uniqueMembers(members || [])) out[String(m.zwift_id)] = m.name || out[String(m.zwift_id)];
    } catch (e) { /* ids are shown instead */ }
    return Object.fromEntries(zwids.map(z => [z, out[z] || z]));
  },
});
// The ready-made reminders in Comms (lib/comms-templates.js), worked out from the live data.
const activeMembers = async () => {
  const { riders, members } = await fetchRoster();
  const db = members && uniqueMembers(members);
  return db ? db.filter(m => m.status === 'active').map(m => String(m.zwift_id)) : riders.map(r => String(r.riderId));
};
const commsTemplates = require('../lib/comms-templates')({
  zrl, ladder, drs, activeMembers, siteUrl: SITE_URL,
  assocList: req => assoc.routes['GET /api/assoc/list'](req),
  reach: async () => { const [ids, s] = await Promise.all([activeMembers(), comms.stats()]); return { members: ids.length, ...s }; },
  tttCandidates: async () => {
    const data = await loadTtt();
    if (!data.week || !data.week.open) return { open: false };
    const [last] = await redis([['HKEYS', TTT_KEYS.last]]);
    const have = new Set(data.signups.map(s => s.zwid).filter(Boolean)), active = new Set(await activeMembers());
    return { open: true, title: data.week.title, zwids: (last || []).filter(k => /^\d+$/.test(k) && !have.has(k) && active.has(k)) };
  },
});
// Discord sends a rider back here after "Sign in with Discord"; we link the account and return them to the page.
async function handleDiscordCallback(req, res){
  const outcome = await comms.callback(parseRequestUrl(req).query).catch(() => 'failed');
  res.writeHead(302, { Location: `/#discord=${outcome}`, 'Cache-Control': 'no-store' });
  res.end();
}
// The Discord import posts whole member lists (a few hundred KB), so those two routes read a larger body, and only for staff.
const COMMS_BIG_BODY = new Set(['/api/comms/import', '/api/comms/discord-match']);
async function handleComms(route, req, res){
  const big = req.method === 'POST' && COMMS_BIG_BODY.has(parseRequestUrl(req).pathname);
  if (big) requireRole(req, ['admin', 'mod']);
  const body = req.method === 'POST' ? await readJSONBody(req, big ? 800000 : 20000) : {};
  const result = await route(req, body, parseRequestUrl(req).query);
  if (req.method === 'POST' && !parseRequestUrl(req).pathname.startsWith('/api/me/')) await zrl.logChange(req, parseRequestUrl(req).pathname, { audience: body.audience, count: Array.isArray(body.zwids) ? body.zwids.length : undefined }, { staffOnly: true }).catch(e => console.error('Log:', e.message));
  sendJSON(res, 200, result);
}

// The staff rider profile (lib/profile.js): teams across the club, Discord link, and staff notes and details.
const profile = require('../lib/profile')({ redis, HttpError, requireRole, memberFromRequest, text, zrl, ladder, drs, comms, tttArchive: TTT_KEYS.archive });
// One sign-up page for every race series: what the app already knows about the rider fills the form in, and what is missing is flagged.
const regionsOf = zone => /^(Europe|Africa|Atlantic)\//.test(zone || '') ? ['eu'] : /^America\//.test(zone || '') ? ['am'] : /^(Asia|Australia|Pacific|Indian)\//.test(zone || '') ? ['ap'] : [];
const signupHub = require('../lib/signuphub')({ redis, HttpError, requireRole, memberFromRequest, sessionFromRequest, regionsOf,
  inTeam: async (id, zwid) => { const key = id === 'ladder' ? 'cg:ladder:roster' : 'cg:drs:squad'; const [keys] = await redis([['HKEYS', key]]); return (keys || []).some(k => k === String(zwid) || String(k).endsWith('|' + zwid)); },
  asMember: (z, n) => asMember(z, n),
  details: async m => {
    const [links, [tz], zd] = await Promise.all([comms.loadLinks().catch(() => ({})), redis([['HGET', profile.KEYS.tz, m.zwid]]), zrl.load().catch(() => ({ signups: [] }))]);
    let zone = ''; try { zone = (JSON.parse(tz) || {}).zone || ''; } catch (e) { /* not set */ }
    const own = (zd.signups || []).find(x => x.zwid === m.zwid), t = await loadTtt().catch(() => null), last = t && t.week ? await lastSettings(t, m, t.week).catch(() => null) : null;
    let cat = (own && own.cat) || (last && last.cat) || '';
    if (!cat) { const zp = await zwiftLink.profileOf(m.zwid).catch(() => null); if (zp && /^[A-E]$/.test(zp.category || '')) cat = zp.category; }   // nobody has set one: use the category Zwift recommends
    return { discord: !!links[m.zwid], zone, cat };
  },
  series: {
    zrl: {
      async state(m) {
        const d = await zrl.load(); if (!d.round) return { open: false, signedUp: false, note: 'No ZRL round is open yet.' };
        const own = d.signups.find(x => x.zwid === m.zwid);
        return { open: !!d.round.open, signedUp: !!(own && own.in), declined: !!(own && !own.in), ...(own && own.in && d.round.open ? { mine: { captain: !!own.captain, comments: own.comments || '', preferred: own.preferred || '' }, teams: (d.round.teams || []).map(t => ({ id: t.id, name: t.name })) } : {}), note: d.round.open ? (own && own.in ? `You are in (${own.regions.map(zrl.regionName).join(', ') || 'no time zone'}).` : 'Sign-ups are open.') : 'ZRL sign-ups are closed.', regions: zrl.REGIONS };
      },
      async signUp(req, m, d, body) {
        const zd = await zrl.load(), own = zd.signups.find(x => x.zwid === m.zwid), regions = (Array.isArray(body.regions) && body.regions.length ? body.regions : own && own.regions && own.regions.length ? own.regions : regionsOf(d.zone));
        if (!regions.length) throw new HttpError(400, 'Pick the time zone(s) you can race in (or set your time zone in My Profile).');
        await zrl.routes['POST /api/zrl/signup'](req, { in: true, regions, cat: own && own.cat || d.cat, preferred: own && own.preferred, also: own && own.also, captain: own && own.captain, comments: own && own.comments });
      },
      // The optional extras after the tap: preferred team, happy to captain, a comment. Everything else stays as it was.
      async details(req, m, d, body) {
        const zd = await zrl.load(), own = zd.signups.find(x => x.zwid === m.zwid);
        if (!own || !own.in) throw new HttpError(409, 'Sign up for ZRL first.');
        await zrl.routes['POST /api/zrl/signup'](req, { in: true, regions: own.regions, cat: own.cat || d.cat, preferred: body.preferred !== undefined ? String(body.preferred || '') : own.preferred, also: own.also, captain: body.captain !== undefined ? body.captain === true : own.captain, comments: body.comments !== undefined ? String(body.comments || '').slice(0, 300) : own.comments, zftp: own.zftp, zmap: own.zmap });
      },
      withdraw: (req) => zrl.routes['POST /api/zrl/withdraw'](req, {}),
    },
    ttt: {
      async state(m) {
        const d = await loadTtt(); if (!d.week) return { open: false, signedUp: false, note: 'No TTT week is open yet.' };
        const own = d.signups.find(x => x.zwid === m.zwid && x.available !== false);
        return { open: !!d.week.open, signedUp: !!own, note: d.week.open ? (own ? `You are in for ${d.week.title}.` : 'Sign-ups are open.') : 'TTT sign-ups are closed this week.' };
      },
      async signUp(req, m, d) {
        const t = await loadTtt(), last = t.week ? await lastSettings(t, m, t.week) : null;
        if (last) return TTT_ROUTES['POST /api/ttt/repeat'](req);   // the same settings as last time
        await TTT_ROUTES['POST /api/ttt/signup'](req, { name: m.name, zwid: m.zwid, cat: d.cat, available: true });
      },
      withdraw: (req) => TTT_ROUTES['POST /api/ttt/withdraw'](req, {}),
    },
  } });
async function handleProfile(route, req, res){
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  const result = await route(req, body, parseRequestUrl(req).query);
  if (req.method === 'POST' && !parseRequestUrl(req).pathname.startsWith('/api/me/')) await zrl.logChange(req, parseRequestUrl(req).pathname, { zwid: body.zwid }, { staffOnly: true }).catch(e => console.error('Log:', e.message));
  sendJSON(res, 200, result);
}

// Duplicate and inactive members (lib/tidy.js): finds them; staff act with the member tools that already exist.
const tidy = require('../lib/tidy')({ requireRole, fetchRoster, normTier });

// Google Sheet sync (lib/sheetsync.js, lib/gsheets.js): the sheets pulled into the app (the sheet wins) and the app's teams pushed to a mirror tab it owns.
const gsheets = require('../lib/gsheets')();
const syncReq = () => ({ headers: { authorization: `Bearer ${signToken('admin')}` } });   // the sync acts as staff, inside this process only
async function tttMirrorRows(){
  const head = ['Team', 'Level', 'Zone', 'Rider', 'Zwift ID', 'Cat', 'Volunteer captain', 'Double up'];
  const data = await loadTtt();
  if (!data.week) return [head];
  const rows = [head], placed = new Set();
  for (const t of data.week.teams) {
    const riders = data.signups.filter(s => (data.assign[s.name.toLowerCase()] || []).includes(t.id)).sort((a, b) => (b.captain === true) - (a.captain === true) || a.name.localeCompare(b.name));
    riders.forEach(s => placed.add(s.name.toLowerCase()));
    if (!riders.length) rows.push([t.name, t.level || '', t.zone || '', '', '', '', '', '']);
    for (const s of riders) rows.push([t.name, t.level || '', t.zone || '', s.name, s.zwid || '', s.cat || '', s.captain ? 'Yes' : '', s.doubleUp ? 'Yes' : '']);
  }
  for (const s of data.signups.filter(x => x.available && !placed.has(x.name.toLowerCase())).sort((a, b) => a.name.localeCompare(b.name))) rows.push(['— Not in a team —', '', '', s.name, s.zwid || '', s.cat || '', s.captain ? 'Yes' : '', s.doubleUp ? 'Yes' : '']);
  return rows;
}
async function tttPull(sheetId){
  if (!(await loadTtt()).week) throw new HttpError(409, 'There is no TTT week yet, so there is nothing to sync into.');
  const a = await TTT_ROUTES['POST /api/ttt/import-sheet'](syncReq(), { apply: true, sheetId });
  const b = await TTT_ROUTES['POST /api/ttt/import-board'](syncReq(), { apply: true, overwrite: true, prune: true, sheetId });
  return { signups: a.imported, placed: b.board.placed, removed: b.board.pruned, created: b.board.created, skipped: b.board.skipped.length };
}
const LADDER_SHEET_DEFAULT = '1HYsatRxKkPtV78uIpiZsl1bwboiRMtWtViFeqDPgOUY', DRS_SHEET_DEFAULT = '1AjxdWtxzwAhnksxHZCiZf9Fjkk-TFKJtKaAJgaOCOxA';   // the club's Ladder and DIRT Series workbooks
const boardSync = require('../lib/boardsync')({
  redis, HttpError, fetchGrid, parseBoard: zrl.parseBoard, ladder, drs,
  riderNames: async () => { try { return (await fetchRoster()).riders.map(r => [String(r.riderId), r.name]); } catch (e) { return []; } },
});
// The register tab for each series (lib/signupregister.js): who is signed up, read from and written to the app through the same sign-up page code
// the riders use, so the sheet follows exactly the same rules (closed rounds, Ladder zMAP, time zones).
const REG_REGIONS = ['eu', 'am', 'ap'];
const regNames = async () => { try { return new Map((await fetchRoster()).riders.map(r => [String(r.riderId), r.name])); } catch (e) { return new Map(); } };
const regApply = id => async (zwid, name, wantIn, detail) => {
  const nm = name || (await regNames()).get(String(zwid)) || `Rider ${zwid}`;
  const body = wantIn ? (id === 'zrl' ? { regions: String(detail || '').split(',').filter(Boolean) } : id === 'ladder' ? { zmap: Number(detail) } : {}) : { out: true };
  if (wantIn && id === 'zrl' && !body.regions.length) delete body.regions;
  await signupHub.actAs({ zwid: String(zwid), name: nm }, id, body);
};
const REGISTER = {
  ttt: { tab: 'CRYO-GEN Sign-ups TTT', scope: async () => { const d = await loadTtt(); return d.week ? String(d.week.id || d.week.date || '') : ''; },
    read: async () => { const d = await loadTtt(); return new Map((d.week ? d.signups : []).filter(x => x.available !== false && /^\d{4,9}$/.test(String(x.zwid || ''))).map(x => [String(x.zwid), { name: x.name, detail: '' }])); },
    apply: regApply('ttt') },
  zrl: { tab: 'CRYO-GEN Sign-ups ZRL', scope: async () => { const d = await zrl.load(); return d.round ? String(d.round.id || d.round.name || '') : ''; },
    norm: v => [...new Set(String(v || '').toLowerCase().split(/[\s,;/]+/).filter(x => REG_REGIONS.includes(x)))].sort().join(','),
    read: async () => { const d = await zrl.load(); return new Map((d.signups || []).filter(x => x.in && /^\d{4,9}$/.test(String(x.zwid || ''))).map(x => [String(x.zwid), { name: x.name, detail: [...(x.regions || [])].sort().join(',') }])); },
    apply: regApply('zrl') },
  ladder: { tab: 'CRYO-GEN Sign-ups Ladder', norm: v => (Number(v) > 0 ? String(Math.round(Number(v) * 100) / 100) : ''),
    read: async () => { const [h] = await redis([['HGETALL', 'cg:interest:ladder']]); const m = new Map(); for (let i = 0; i + 1 < (h || []).length; i += 2) { let e = {}; try { e = JSON.parse(h[i + 1]); } catch (x) { /* skip */ } if (/^\d{4,9}$/.test(h[i])) m.set(h[i], { name: e.name || '', detail: e.zmap ? String(e.zmap) : '' }); } return m; },
    apply: regApply('ladder') },
  drs: { tab: 'CRYO-GEN Sign-ups DIRT',
    read: async () => { const [h] = await redis([['HGETALL', 'cg:interest:drs']]); const m = new Map(); for (let i = 0; i + 1 < (h || []).length; i += 2) { let e = {}; try { e = JSON.parse(h[i + 1]); } catch (x) { /* skip */ } if (/^\d{4,9}$/.test(h[i])) m.set(h[i], { name: e.name || '', detail: '' }); } return m; },
    apply: async (zwid, name, wantIn) => regApply('dirt')(zwid, name, wantIn, '') },
};
const sheetSync = require('../lib/sheetsync')({
  redis, HttpError, requireRole, roleFromRequest, gsheets, discord,
  series: {
    ttt: { label: 'TTT', mirrorTab: 'CRYO-GEN App TTT', pullTab: SHEET_TABS['ttt-sheet'], sheetId: () => SHEET_ID, rows: tttMirrorRows, pull: tttPull, register: REGISTER.ttt },
    zrl: { label: 'ZRL', mirrorTab: 'CRYO-GEN App ZRL', pullTab: 'TEAM LIST', sheetId: () => process.env.ZRL_SHEET_ID || ZRL_SHEET_DEFAULT, rows: () => zrl.mirrorRows(), register: REGISTER.zrl,
      pull: async sheetId => (await zrl.routes['POST /api/zrl/sync-board'](syncReq(), { tab: 'TEAM LIST', sheet: sheetId })).sync },
    // The Ladder and the DIRT Series each have their own workbook (LADDER_SHEET_ID, DRS_SHEET_ID).
    ladder: { label: 'Ladder', mirrorTab: 'CRYO-GEN App Ladder', pullTab: 'TEAM LIST', sheetId: () => process.env.LADDER_SHEET_ID || LADDER_SHEET_DEFAULT, rows: () => ladder.mirrorRows(), register: REGISTER.ladder, pull: sheetId => boardSync.ladderPull(sheetId) },
    drs: { label: 'DIRT Series', mirrorTab: 'CRYO-GEN App DIRT', pullTab: 'Team List', sheetId: () => process.env.DRS_SHEET_ID || DRS_SHEET_DEFAULT, rows: () => drs.mirrorRows(), register: REGISTER.drs, pull: sheetId => boardSync.drsPull(sheetId) },
  },
});
// Member of the month (lib/spotlight.js): suggestions for staff, one pick, a Home card and one Discord post.
// Race Ready path (lib/racepath.js): the step between social riding and racing, worked out from rides, the checklist and practice races.
const racePathKey = n => String(n || '').replace(/\s+/g, ' ').trim().toLowerCase();
const racePathFacts = (r, teams, z) => ({ raced: !!(r && r.race && Number(r.race.finishes) > 0), onTeam: teams.has(String(z)), cat: !!(r && ((r.race && r.race.current && r.race.current.mixed && r.race.current.mixed.category) || r.zpCategory)) });
const racePath = require('../lib/racepath')({ redis, HttpError, requireRole, memberFromRequest, siteUrl: SITE_URL, discord, discordEscape, notify: (...a) => comms.notify(...a),
  rideCount: async name => (await rideOn.rideTotals()).get(racePathKey(name)) || 0,
  raceFacts: async z => { const [{ riders }, teams] = await Promise.all([fetchRoster(), onboarding.teamSets()]); return racePathFacts((riders || []).find(x => String(x.riderId) === String(z)), teams, z); },
  practiceDone: z => customEvents.practiceDone(z),
  // Everyone at once: one look at the shared data for the staff counts and the promotion check.
  snapshot: async () => { const [totals, { riders }, teams, practice] = await Promise.all([rideOn.rideTotals(), fetchRoster(), onboarding.teamSets(), customEvents.practiceCounts()]), byId = new Map((riders || []).map(r => [String(r.riderId), r]));
    return { rideCount: n => totals.get(racePathKey(n)) || 0, raceFacts: z => racePathFacts(byId.get(String(z)), teams, z), practiceDone: z => practice.get(String(z)) || 0 }; },
  members: async () => { const { riders, members } = await fetchRoster(), db = members && uniqueMembers(members); return db ? db.filter(m => m.status === 'active').map(m => ({ zwid: String(m.zwift_id), name: m.name })) : (riders || []).map(r => ({ zwid: String(r.riderId), name: r.name })); },
  mentorFor: z => mentoring.suggest(z) });
const spotlight = require('../lib/spotlight')({ redis, HttpError, requireRole, memberFromRequest, siteUrl: SITE_URL, discord, discordEscape, monthFacts: (ym, now) => rideOn.monthFacts(ym, now), dutiesIn: (ym, now) => cover.dutiesIn(ym, now) });
// "Needs you": everything waiting on a person, gathered from the parts of the app that already know (lib/needsyou.js).
const needsYou = require('../lib/needsyou')({
  redis, HttpError, requireRole, roleFromRequest, siteUrl: SITE_URL, discord: async (ch, m) => { chatChannels.send('staff', m.content).catch(() => false); return discord(ch, m); }, pushStaff: p => push.sendStaff(p),
  sources: [
    { id: 'sync', label: 'Google Sheet sync', tab: 'control', urgent: true, list: async () => {
      const v = await sheetSync.routes['GET /api/sync'](syncReq()), out = [];
      for (const [id, s] of Object.entries(v.series || {})) for (const k of ['pull', 'push', 'register']) { const x = (s.state || {})[k]; if (x && x.ok === false) out.push({ id: `${id}-${k}`, text: `${s.label}: ${k === 'register' ? 'sign-up' : k} sync failed (${x.error || 'unknown'})` }); }
      return out; } },
    { id: 'bugs', label: 'Reports from riders', tab: 'control', urgent: true, list: async () => (await feedback.routes['GET /api/feedback'](syncReq())).items.filter(x => x.status === 'open' && x.kind === 'bug' && x.priority === 'high').map(x => ({ id: x.id, text: `Bug: ${x.summary}` })) },
    { id: 'feedback', label: 'Questions and requests', tab: 'control', list: async () => (await feedback.routes['GET /api/feedback'](syncReq())).items.filter(x => x.status === 'open' && !(x.kind === 'bug' && x.priority === 'high')).map(x => ({ id: x.id, text: `${x.kind === 'request' ? 'Request' : x.kind === 'question' ? 'Question' : 'Bug'}: ${x.summary}` })) },
    { id: 'teamchange', label: 'Team change requests', tab: 'zrl', list: async () => ((await teamChange.routes['GET /api/team-changes'](syncReq())).requests || []).map(r => ({ id: r.id, text: r.text || r.summary || `${r.name || 'A rider'} asked to change team` })) },
    { id: 'onboarding', label: 'New riders stuck on set-up', tab: 'members', list: async () => ((await onboarding.routes['GET /api/onboarding'](syncReq())).members || []).filter(m => !m.complete && m.days >= 3).map(m => ({ id: String(m.zwid), text: `${m.name} (${m.days} days in)` })) },
    { id: 'triage', label: 'Replies to look at', tab: 'aidesk', list: async () => (await aiops.routes['GET /api/aiops/triage'](syncReq())).items.filter(x => x.status !== 'done').map(x => ({ id: x.id, text: x.summary || x.subject || x.text || 'A reply to read' })) },
    { id: 'systems', label: 'Systems', tab: 'control', list: async () => ((await controlRoom.routes['GET /api/control'](syncReq(), null, {})).systems || []).filter(x => x.level === 'bad' || x.level === 'warn').map(x => ({ id: x.name, text: `${x.name}: ${x.detail}` })) },
  ],
});
async function handleSync(route, req, res){
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  const result = await route(req, body);
  if (req.method === 'POST' && !parseRequestUrl(req).pathname.endsWith('/auto')) await zrl.logChange(req, parseRequestUrl(req).pathname, { series: body.series, direction: body.direction }, { staffOnly: true }).catch(e => console.error('Log:', e.message));
  sendJSON(res, 200, result);
}

// The public club page (public/club.html): season tables, results and next races, with no rider names, no private links and nothing about people.
// Off until an administrator turns it on; while it is off the address answers 404.
const PUBLIC_KEY = 'cg:public:settings';
let publicRidesCache = null;
let publicCache = null;
const publicOn = async () => { try { return !!JSON.parse((await redis([['GET', PUBLIC_KEY]]))[0] || 'null').on; } catch (e) { return false; } };
async function publicClub(now = Date.now()){
  const staff = syncReq(), out = { name: 'CRYO-GEN', generated: new Date(now).toISOString(), ladder: [], drs: [], next: [] };
  const day = ms => new Date(ms).toISOString().slice(0, 10);
  try {
    for (const t of (await ladder.view(staff, undefined, now)).teams) {
      const v = await ladder.view(staff, t.id, now), rec = v.record;
      out.ladder.push({ team: t.name, rung: (v.meta && v.meta.rung) || null, played: rec.played, won: rec.won, lost: rec.lost, pointsFor: rec.pointsFor, pointsAgainst: rec.pointsAgainst,
        recent: v.matches.filter(m => m.status === 'played' && m.result).slice(0, 5).map(m => ({ opponent: m.opponent, date: m.at ? day(m.at) : '', won: m.result.won, score: `${m.result.ourPoints}-${m.result.theirPoints}` })) });
      for (const m of v.matches) if (m.status === 'scheduled' && m.at && m.at > now) out.next.push({ series: 'Ladder', title: `${t.name} v ${m.opponent}`, at: m.at });
    }
  } catch (e) { /* a series that cannot be read is left out */ }
  try {
    for (const t of (await drs.view(staff, undefined, now)).teams) {
      const v = await drs.view(staff, t.id, now); if (!v.season) continue;
      out.drs.push({ team: t.name, division: v.season.division, season: v.season.name, played: v.record.played, teamPoints: v.record.teamPoints,
        stages: v.stages.map(s => ({ n: s.n, date: s.date, type: v.types[s.type] || s.type, route: s.route || '', played: s.status === 'played', teamPoints: s.result ? s.result.teamPoints : null })) });
      for (const s of v.stages) if (s.status === 'upcoming' && s.startMs > now) out.next.push({ series: 'DIRT Series', title: `${t.name} · stage ${s.n}${s.route ? ' · ' + s.route : ''}`, at: s.startMs });
    }
  } catch (e) { /* ditto */ }
  try {
    const z = await zrl.load();
    if (z.round) {
      out.zrl = { round: z.round.name, start: z.round.start, weeks: z.round.weeks, teams: z.round.teams.filter(t => z.signups.some(x => x.in && (z.assign[x.key] || []).includes(t.id))).map(t => ({ name: t.name, division: t.division || '', league: t.league || '' })) };
      for (let i = 0; i < z.round.weeks; i++) { const ms = Date.parse(`${z.round.start}T00:00:00Z`) + i * 7 * 86400000; if (ms > now - 86400000) out.next.push({ series: 'ZRL', title: `${z.round.name} · race ${i + 1}`, at: ms, dayOnly: true }); }
    }
  } catch (e) { /* ditto */ }
  try {
    const t = await loadTtt();
    if (t.week && t.week.date && Date.parse(`${t.week.date}T00:00:00Z`) > now - 86400000) { out.ttt = { title: t.week.title || 'Weekly TTT', date: t.week.date }; out.next.push({ series: 'TTT', title: t.week.title || 'Weekly TTT', at: Date.parse(`${t.week.date}T00:00:00Z`), dayOnly: true }); }
  } catch (e) { /* ditto */ }
  // The club wall: the club's accent and the top three of each ZRL division (team names and points only).
  try { const th = await clubTheme.get(now); out.accent = th.accent || ''; out.welcome = th.welcome || ''; } catch (e) { /* the default look */ }
  try {
    const st = await zrl.routes['GET /api/zrl/standings'](staff);
    out.podium = (st.groups || []).slice(0, 4).map(g => ({ division: g.name, top: g.teams.filter(t => t.rank <= 3 && t.total > 0).slice(0, 3).map(t => ({ rank: t.rank, team: t.name.replace(/^CRYO-GEN\s+/, ''), points: t.total })) })).filter(g => g.top.length);
  } catch (e) { /* no standings yet */ }
  // Recent club results for the public page: the race, how many of ours finished, and the club's best place in category. No rider names.
  try { out.results = (await clubResults.list(6)).filter(e => e.riders.length).map(e => { const best = e.riders.reduce((b, r) => { const p = r.catPos || r.pos; return p && (!b || p < b.p) ? { p, cat: r.cat } : b; }, null); return { title: e.title, date: e.time ? new Date(e.time * 1000).toISOString().slice(0, 10) : '', riders: e.riders.length, podiums: e.riders.filter(r => (r.catPos || r.pos) && (r.catPos || r.pos) <= 3).length, best: best ? best.p : null, bestCat: best ? best.cat : '' }; }); } catch (e) { out.results = []; }
  out.next = out.next.filter(x => x.at < now + 21 * 86400000).sort((a, b) => a.at - b.at).slice(0, 12).map(x => ({ ...x, date: day(x.at), at: x.dayOnly ? null : x.at }));
  return out;
}

// "Ask the club" (lib/assistant.js): plain words to a short plan from a fixed menu, shown to staff and run only when they confirm. Needs ANTHROPIC_API_KEY.
const assistant = require('../lib/assistant')({ redis, HttpError, requireRole, adminReq: () => syncReq(), zrl, ladder, drs, autoLog });

const lifecycle = require('../lib/lifecycle')({ redis, requireRole, tidy, notify: (...a) => comms.notify(...a), siteUrl: SITE_URL, captainsOf: z => zrl.captainsOf(z) });   // members who have gone quiet
const projection = require('../lib/projection')({ requireRole, adminReq: () => syncReq(), zrl, ladder, drs });   // the season outlook

// New-member onboarding (lib/onboarding.js): what each recent joiner still has to do, and two friendly messages for those who can be messaged.
const onboarding = require('../lib/onboarding')({
  redis, HttpError, requireRole, memberFromRequest, activeMembers, fetchRoster, siteUrl: SITE_URL, notify: (...a) => comms.notify(...a), verifiedLinks: () => comms.verifiedLinks(),
  // Everyone who is on a team or has signed up somewhere right now: ZRL sign-ups, the Ladder rosters, DIRT squads and this week's TTT.
  teamSets: async () => {
    const [zs, lr, ds, ts] = await redis([['HGETALL', zrl.KEYS.signups], ['HGETALL', ladder.KEYS.roster], ['HGETALL', drs.KEYS.squad], ['HGETALL', TTT_KEYS.signups]]);
    const out = new Set(), vals = raw => { const o = []; for (let i = 0; i < (raw || []).length; i += 2) { try { o.push([raw[i], JSON.parse(raw[i + 1])]); } catch (e) { /* skip */ } } return o; };
    for (const [, v] of vals(zs)) if (v.zwid && v.in !== false) out.add(String(v.zwid));
    for (const [f, v] of vals(lr)) out.add(String((v && v.zwid) || f.split('|').pop()));
    for (const [f, v] of vals(ds)) out.add(String((v && v.zwid) || f.split('|').pop()));
    for (const [, v] of vals(ts)) if (v.zwid && v.available !== false) out.add(String(v.zwid));
    return out;
  },
});
const firstRide = require('../lib/firstride')({ scan: now => onboarding.scan(now), loadState, rodeEver: async () => (await rideOn.allStreaks()).map(x => x.name), notify: (...a) => comms.notify(...a), siteUrl: SITE_URL });   // 🚲 one friendly nudge towards the first social ride

// Yes / Maybe / No buttons under Discord reminders (lib/discord-interactions.js): Discord posts each tap, signed, to /api/discord/interactions.
// The answer is saved by the same route a rider's own tap in the dashboard uses, as that rider (a member token made here, inside this process only).
const answerAvailability = async (zwid, series, id, status) => {
  const req = { headers: { authorization: `Bearer ${signToken('member', { zwid, name: zwid })}` } };
  if (series === 'zrl') { const [week, team] = id.split(':'); await zrl.routes['POST /api/zrl/availability'](req, { week: Number(week), team, status }); }
  else if (series === 'ladder') await ladder.routes['POST /api/ladder/availability'](req, { match: id, status });
  else await drs.routes['POST /api/drs/availability'](req, { stage: id, status });
};
// Who a Discord slash command is from, as the rider the rest of the app knows (their name matters: TTT sign-ups are matched by name).
const memberByZwid = async zwid => { const { riders } = await fetchRoster(); const r = riders.find(x => String(x.riderId) === String(zwid)); return { zwid: String(zwid), name: (r && r.name) || String(zwid) }; };
const reachSync = require('../lib/reachsync')({
  once: async k => { const [r] = await redis([['SET', `cg:reach:alert:${k}`, '1', 'NX', 'EX', 86400]]).catch(() => [null]); return !!r; },   // at most one alert a day for each kind
  alert: async text => {
    const bot = (process.env.DISCORD_BOT_TOKEN || '').trim(), ch = (process.env.DISCORD_ADMIN_CHANNEL_ID || '').trim();
    if (!bot || !ch) return;
    await fetch(`https://discord.com/api/v10/channels/${ch}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bot ${bot}`, 'User-Agent': 'cryogen-proxy/2.0' }, body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(5000) });
  } });
const signupApprovals = require('../lib/signup-approvals')({ redis, wpBase: () => WP_API, wpAuth: () => wpAuth(), esc: t => discordEscape(t) });
const discordInteractions = require('../lib/discord-interactions')({
  zwidOfDiscord: id => comms.zwidOfDiscord(id),
  answer: answerAvailability,
  // "I'll lead" / "I'll sweep": saved by the same route a rider's own tap in the dashboard uses (so approval and back-up rules still apply).
  signupAction: (uid, choice, by) => signupApprovals.decide(uid, choice, by),   // Full / Associate / Decline under a new sign-up
  lineupAction: (zwid, week, team, action) => raceWeek.lineupAction(zwid, week, team, action),   // the captain's tap on a proposed line-up
  coverClaim: async (zwid, seriesId, date, kind) => {
    const m = await memberByZwid(zwid), role = kind === 'lead' ? 'leader' : 'sweeper';
    await cover.routes['POST /api/cover/volunteer'](asMember(zwid, m.name), { series: seriesId, date, role });
    const title = ((await cover.load()).series || []).find(x => x.id === seriesId);
    return { title: (title && title.title) || 'the ride', date, role: kind === 'lead' ? 'Leader' : 'Sweeper' };
  },
  commands: {
    week: async zwid => (await myweek.build(asMember(zwid, (await memberByZwid(zwid)).name))).items,
    recap: async zwid => recap.build(await memberByZwid(zwid)),
    badges: async zwid => { const m = await memberByZwid(zwid), [s, roster] = await Promise.all([seasonOf(m).catch(() => null), fetchRoster().catch(() => ({ riders: [] }))]); return badges.badgesFrom(s, (roster.riders || []).find(x => String(x.riderId) === m.zwid)); },
    // The soonest request that is still waiting for an answer, saved as if the rider had tapped the button in the dashboard.
    answer: async (zwid, status) => {
      const m = await memberByZwid(zwid), item = (await myweek.build(asMember(zwid, m.name))).items.find(u => u.state === 'todo' && u.avail);
      if (!item) return null;
      const a = item.avail;
      await answerAvailability(zwid, a.series || 'zrl', a.series ? a.id : `${a.week}:${a.team}`, status);
      return { title: item.title, date: item.date };
    },
  },
});
function readRawBody(req, limit = 20000){
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > limit){ reject(new HttpError(413, 'request too large')); req.destroy(); } });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

// The go-live checklist (lib/golive.js): what is on, what is half set up, and the next step for each.
const trend = require('../lib/trend')({ redis, HttpError, requireRole, memberFromRequest, fetchRoster, activeMembers, keys: { rides: KEYS.rides, rsvps: KEYS.rsvps },
  // What the staff pages chart: how much needs attention, how many riders are racing and how many have no team yet.
  staffMetrics: async () => {
    const out = {};
    try { out.attention = ((await week.build(syncReq(), Date.now(), 'admin')).attention || []).length; } catch (e) { /* left out */ }
    try { const z = await zrl.load(); if (z.round) { const racing = z.signups.filter(x => x.in), ids = new Set(z.round.teams.map(t => t.id)); out.racing = racing.length; out.unplaced = racing.filter(x => !teamsOfAssign(z.assign[x.key]).some(i => ids.has(i))).length; out.teams = z.round.teams.length; } } catch (e) { /* ditto */ }
    return out;
  } });
const privacy = require('../lib/privacy')({ redis, HttpError, requireRole, memberFromRequest, staffNameOf: req => String((sessionFromRequest(req) || {}).staffName || ''), discord, siteUrl: SITE_URL });
const clientErrors = require('../lib/clienterrors')({ redis, HttpError, requireRole, discord, counter, clientIp });
const reach = require('../lib/reach')({ redis, HttpError, memberFromRequest, activeMembers, verifiedLinks: () => comms.verifiedLinks(), pushKey: push.KEY, discord, siteUrl: SITE_URL });
const zrlHelper = require('../lib/zrlhelper')({ HttpError, requireRole, zrl, reach, notify: (...a) => comms.notify(...a), siteUrl: SITE_URL });
const clubstats = require('../lib/clubstats')({ redis, HttpError, requireRole, tidy, trend, reach });
const teamsOfAssign = v => (Array.isArray(v) ? v : String(v || '').split(',')).filter(Boolean);
const support = require('../lib/support')({ redis, HttpError, requireRole, staffNameOf: req => String((sessionFromRequest(req) || {}).staffName || ''), fetchRoster });
const ai = require('../lib/ai')({ redis, HttpError, support });
const avatars = require('../lib/avatars')({ redis, HttpError, memberFromRequest, roleFromRequest, supporters: () => support.activeIds() });
const fairplay = require('../lib/fairplay')({ redis, HttpError, requireRole, staffNameOf: req => String((sessionFromRequest(req) || {}).staffName || ''), fetchRoster, activeMembers, discord, siteUrl: SITE_URL });
const caselog = require('../lib/caselog')({ redis, HttpError, requireRole, staffNameOf: req => String((sessionFromRequest(req) || {}).staffName || ''), fetchRoster });
const fitAnalysis = require('../lib/fitanalysis');
const investigations = require('../lib/investigations')({ redis, HttpError, requireRole, staffNameOf: req => String((sessionFromRequest(req) || {}).staffName || ''), fetchRoster, analyse: fitAnalysis.analyse, reweigh: fitAnalysis.reweigh, profile: { routes: { 'GET /api/profile': (...a) => profile.routes['GET /api/profile'](...a) } }, zrl, ai });
const createChallengesPublic = (rows, ym) => require('../lib/challenges').publicView(rows, ym);
const challenges = require('../lib/challenges')({ redis, HttpError, memberFromRequest, requireRole, roleFromRequest, fetchRoster, season: m => seasonOf(m) });
const badges = require('../lib/badges')({ HttpError, memberFromRequest, season: m => seasonOf(m), fetchRoster, challengeFinishes: m => challenges.finishedCount(m) });
const wrapped = require('../lib/wrapped')({ redis, HttpError, memberFromRequest, season: m => seasonOf(m), fetchRoster, badgesFrom: badges.badgesFrom, discord, discordEscape });
const recap = require('../lib/recap')({ redis, HttpError, memberFromRequest, fetchRoster, zrl, discord, discordEscape });
// Email (lib/mail.js): addresses are the WordPress user accounts' emails, matched to members by name.
async function fetchWpUsers(){
  const auth = wpAuth(); if (!auth) throw new HttpError(409, 'The WordPress connection is not set up (WP_API_USER / WP_API_APP_PASSWORD).');
  const out = [];
  for (let page = 1; page <= 30; page++){
    const r = await fetch(`${wpSite()}/wp-json/wp/v2/users?context=edit&per_page=100&page=${page}&_fields=id,name,email,slug`, { headers: { Authorization: `Basic ${Buffer.from(auth).toString('base64')}`, Accept: 'application/json', 'User-Agent': 'cryogen-proxy/2.0' }, signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!r) throw new HttpError(502, 'WordPress could not be reached.');
    if (r.status === 400 && page > 1) break;   // WordPress answers 400 past the last page
    if (r.status === 401 || r.status === 403){
      // Some WordPress sites (a security plugin, or the host) block the standard users list even for an administrator. A tiny site-owned endpoint
      // (docs/EMAIL-SETUP.md has the snippet) is the way round it: tried here before giving up.
      const alt = await fetch(`${wpSite()}/wp-json/cryogen/v1/user-emails`, { headers: { Authorization: `Basic ${Buffer.from(auth).toString('base64')}`, Accept: 'application/json', 'User-Agent': 'cryogen-proxy/2.0' }, signal: AbortSignal.timeout(20000) }).then(x => x.ok ? x.json() : null).catch(() => null);
      if (Array.isArray(alt)) return alt.map(u => ({ id: u.id, name: u.name, email: u.email }));
      // Say what WordPress actually answered and which account the app is logged in as, so the fix is obvious.
      const why = await r.json().catch(() => ({})), hdr = { Authorization: `Basic ${Buffer.from(auth).toString('base64')}`, Accept: 'application/json', 'User-Agent': 'cryogen-proxy/2.0' };
      const me = await fetch(`${wpSite()}/wp-json/wp/v2/users/me?context=edit&_fields=slug,roles`, { headers: hdr, signal: AbortSignal.timeout(10000) }).then(x => x.ok ? x.json() : { status: x.status }).catch(() => null);
      const who = me && me.slug ? `The app is logged in to WordPress as "${me.slug}" with role ${(me.roles || []).join(', ') || 'none'}.` : me && me.status ? `WordPress did not accept the app's login at all (HTTP ${me.status}): check WP_API_USER is the login name and WP_API_APP_PASSWORD is a current Application Password.` : 'Could not check which account the app logs in as.';
      throw new HttpError(409, `The WordPress API user is not allowed to list users and their emails (it needs the Administrator role, or the list_users permission). ${who} WordPress said: ${String(why.code || r.status)}${why.message ? ' - ' + String(why.message).slice(0, 160) : ''}. If the account is an administrator, a security plugin is blocking the users list: add the small snippet in docs/EMAIL-SETUP.md (section 2).`);
    }
    if (!r.ok) throw new HttpError(502, `WordPress answered HTTP ${r.status}.`);
    const list = await r.json(); out.push(...list); if (list.length < 100) break;
  }
  return out;
}
const mailSegments = async name => {
  if (name === 'zrl'){ const z = await zrl.load(); return new Set(z.signups.filter(x => x.in).map(x => String(x.key))); }
  if (name === 'captains'){ const z = await zrl.load(); return new Set(((z.round && z.round.teams) || []).map(t => t.captain).filter(Boolean).map(String)); }
  if (name === 'new') return new Set((await onboarding.scan()).filter(m => m.days <= 30).map(m => String(m.zwid)));
  if (name === 'quiet') return new Set((await lifecycle.quiet()).map(m => String(m.zwid)));
  if (name === 'nodiscord'){ const l = await comms.loadLinks(); return new Set((await fetchRoster()).riders.map(r => String(r.riderId)).filter(z => !l[z])); }
  if (name.startsWith('cat:')){ const c = name.slice(4); return new Set((await fetchRoster()).riders.filter(r => r.zpCategory === c).map(r => String(r.riderId))); }
  return new Set();
};
// Mail pacing: MAIL_PACE_MS overrides the gap between campaign sends; '0' turns pacing off (tests), unset/invalid uses lib/mail's paced default.
const mail = require('../lib/mail')({ sleep: ms => new Promise(r => setTimeout(r, process.env.MAIL_PACE_MS === '0' ? 0 : ms)), paceMs: process.env.MAIL_PACE_MS === '0' ? 0 : (Number(process.env.MAIL_PACE_MS) || undefined), links: async () => (await welcome.settings()).links, redis, HttpError, requireRole, staffNameOf: req => String((sessionFromRequest(req) || {}).staffName || ''), mailer: require('../lib/mailer').createMailer(), ai, fetchRoster, activeMembers,
  wpUsers: fetchWpUsers, segmentsOf: mailSegments, publicClub: now => publicClub(now), lifecycle, onboarding, discord, secret: () => tokenSecret(), siteUrl: SITE_URL });
const zpTeam = require('../lib/zpteam')({ redis, HttpError, requireRole, fetchRoster, uniqueMembers, normTier, mail, comms, logChange: (...a) => zrl.logChange(...a) });   // members not on the ZwiftPower team, and a nudge to join
const discordRoles = require('../lib/discordroles')({ redis, HttpError, requireRole, fetchRoster, uniqueMembers, normTier, comms, logChange: (...a) => zrl.logChange(...a), discord });   // Discord Full / Associate roles follow the membership level
const adaptiveCoach = require('../lib/adaptivecoach')({ redis, HttpError, memberFromRequest });   // optional Intervals.icu aggregates for opted-in coach riders; key sealed, never staff-visible
const oura = require('../lib/oura')({ redis, HttpError, memberFromRequest,   // optional Oura (Daily scope only) readiness/sleep aggregates for opted-in coach riders; tokens sealed, never staff-visible; off until OURA_CLIENT_ID/OURA_CLIENT_SECRET are set
  signState: payload => signToken('oura-state', payload, 10 * 60 * 1000),
  readState: token => { const sess = sessionFromRequest({ headers: { authorization: `Bearer ${token}` } }); return sess && sess.role === 'oura-state' ? sess : null; } });
const strava = require('../lib/strava')({ redis, HttpError, memberFromRequest,   // a member's own Strava rides only; off until STRAVA_CLIENT_ID/STRAVA_CLIENT_SECRET are set
  signState: payload => signToken('strava-state', payload, 10 * 60 * 1000),
  readState: token => { const sess = sessionFromRequest({ headers: { authorization: `Bearer ${token}` } }); return sess && sess.role === 'strava-state' ? sess : null; },
  notify: (zwid, text, opts) => comms.notify(zwid, text, opts) });
const wearables = require('../lib/wearables')({ redis, HttpError, memberFromRequest,   // Garmin (partner-gated) + Whoop/Polar/Huawei OAuth + Apple Health Shortcut + Android Health Connect intake; aggregates only, HRV never stored; off until GARMIN_*/WHOOP_*/POLAR_*/HUAWEI_* (+ CADENCE_* twins) set
  customers: { byToken: t => cadenceCustomers.byToken(t) },
  signState: payload => signToken('garmin-state', payload, 10 * 60 * 1000),
  readState: token => { const sess = sessionFromRequest({ headers: { authorization: `Bearer ${token}` } }); return sess && sess.role === 'garmin-state' ? sess : null; } });
const coachOura = { aggregates: async zwid => {   // coach context: Oura + Garmin/Whoop/Polar/Huawei/Apple/Health Connect + Zwift aggregates, each optional and separately consented
  const [o, w, z] = await Promise.all([oura.aggregates(zwid).catch(() => null), wearables.aggregatesFor('club', zwid).catch(() => null),
    zwiftLink.aggregates('club', zwid).catch(() => null)]);   // zwiftLink is defined below; only called after start-up
  if (!o && !w && !z) return null; return { ...(o || {}), ...(w || {}), ...(z ? { zwift: z } : {}) }; } };
const coach = require('../lib/coach')({ redis, HttpError, memberFromRequest, fetchRoster, support, myweek: { build: req => myweek.build(req) }, analyse: fitAnalysis.analyse,
  clubData: () => publicClub(Date.now()), seasonOf: m => seasonOf(m), adaptive: adaptiveCoach, oura: coachOura });
// The AI messages that go to riders on their own (Monday plans, race-day briefings) and the AI drafts for the staff.
const asMember = (zwid, name) => ({ headers: { authorization: `Bearer ${signToken('member', { zwid, name })}` } });
// Publishing to the cryogen.team website with the same WordPress login the member records use (the standard WordPress posts endpoint).
const wpSite = () => process.env.WP_SITE_URL || new URL(WP_API).origin;
const studio = require('../lib/studio')({ rideTotals: () => rideOn.rideTotals(), promotedRacers: () => racePath.promoted(), whatsapp, sendMail: m => require('../lib/mailer').createMailer().send(m), redis, HttpError, requireRole, memberFromRequest, staffNameOf: req => String((sessionFromRequest(req) || {}).staffName || ''), ai, fetchRoster, zrl, ladder, drs, adminReq: () => syncReq(), publicClub: now => publicClub(now), discord, siteUrl: SITE_URL,
  weekInfo: async now => { const w = await week.build(syncReq(), now, 'admin').catch(() => ({ newMembers: [] })); return { newMembers: (w.newMembers || []).length }; },
  wp: { ready: () => !!wpAuth(), me: async () => { const r = await fetch(`${wpSite()}/wp-json/wp/v2/users/me?context=edit`, { headers: { Authorization: `Basic ${Buffer.from(wpAuth()).toString('base64')}` }, signal: AbortSignal.timeout(15000) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${r.status} ${String(d.message || '').slice(0, 120)}`.trim()); return d; }, post: async body => {
    const r = await fetch(`${wpSite()}/wp-json/wp/v2/posts`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Basic ${Buffer.from(wpAuth()).toString('base64')}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${r.status} ${String(d.message || '').slice(0, 120)}`.trim()); return d;
  } } });
const aiplans = require('../lib/aiplans')({ redis, HttpError, memberFromRequest, ai, coach, support, notify: (...a) => comms.notify(...a), live: { events: (...a) => live.events(...a) }, adminReq: () => syncReq(), fetchRoster, siteUrl: SITE_URL, coachSystem: coach.SYSTEM, asMember, adaptive: adaptiveCoach });
const customEvents = require('../lib/customevents')({ roster: fetchRoster, hub: signupHub, sessionFor: memberSessionFor, signLink: (p, ttl) => signToken('eventlink', p, ttl || 30 * 60 * 1000), readLink: t => { const s = sessionFromRequest({ headers: { authorization: `Bearer ${t}` } }); return s && s.role === 'eventlink' ? s : null; },
  memberByEmail: async email => { const d = await mail.directory(); for (const [z, v] of d.byZwid) if (v.email === email) return { zwid: z, name: d.names.get(z) || z }; return null; }, redis, HttpError, requireRole, memberFromRequest, roleFromRequest, ai, discord, siteUrl: SITE_URL, mail, notify: (...a) => comms.notify(...a), readToken: t => mail.readToken(t), tokenFor: (z, e) => mail.tokenFor(z, e),
  hashIp: ip => require('crypto').createHash('sha256').update(`${ip}:${process.env.SESSION_SECRET || process.env.ADMIN_PASSWORD || 'cg'}`).digest('hex').slice(0, 16) });   // special events: sign-up and AI help
const aiStaff = require('../lib/aistaff')({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, ai, zrl, lifecycle: { quiet: () => lifecycle.quiet() }, discord, publicClub: now => publicClub(now), fetchRoster, siteUrl: SITE_URL, comms, mail,
  // The facts the weekly report is written from: counts and titles, no rider names.
  digest: async now => {
    const w = await week.build(syncReq(), now, 'admin').catch(() => ({ attention: [], newMembers: [] })), out = { week: new Date(now).toISOString().slice(0, 10), needsAttention: (w.attention || []).length, attentionTitles: (w.attention || []).slice(0, 8).map(a => a.title), newMembers: (w.newMembers || []).length, upcoming: (w.upcoming || []).slice(0, 8).map(u => `${u.kind}: ${u.title}`) };
    try { const z = await zrl.load(); if (z.round) { const racing = z.signups.filter(x => x.in), ids = new Set(z.round.teams.map(t => t.id)); out.zrl = { round: z.round.name, teams: z.round.teams.length, racing: racing.length, unplaced: racing.filter(x => !(z.assign[x.key] || []).some(i => ids.has(i))).length }; } } catch (e) { /* left out */ }
    try { out.quiet = (await lifecycle.quiet()).length; } catch (e) { out.quiet = 0; }
    try { out.supporters = (await support.activeIds()).length; const mo = await support.month(now); out.aiCostThisMonth = mo.cost; } catch (e) { out.supporters = 0; }
    return out;
  } });
// The AI desk: radio, smart line-ups, staff Q&A, churn radar, team reports by email, reply triage (lib/aiops.js).
const aiops = require('../lib/aiops')({ redis, HttpError, requireRole, staffNameOf: req => String((sessionFromRequest(req) || {}).staffName || ''), ai, zrl, tidy, fetchRoster, publicClub: now => publicClub(now), digest: aiStaff.digest, discord, mail, notify: (...a) => comms.notify(...a), buttons: (series, id) => discordInteractions.buttons(series, id), joinList: () => join.list(), siteUrl: SITE_URL });
const rsvp = require('../lib/rsvp')({ redis, zrl, readToken: t => mail.readToken(t), siteUrl: SITE_URL });   // one-tap availability from an email
const join = require('../lib/join')({ links: async () => (await welcome.settings()).links, redis, HttpError, requireRole, discord, mail, ai, siteUrl: SITE_URL,
  memberFromRequest,
  refCode: z => `${z}-${require('crypto').createHmac('sha256', tokenSecret()).update('ref:' + z).digest('hex').slice(0, 8)}`,   // a rider's invitation code
  verifyRef: c => { const m = /^(\d{1,12})-([0-9a-f]{8})$/.exec(String(c)); if (!m) return null; const want = require('crypto').createHmac('sha256', tokenSecret()).update('ref:' + m[1]).digest('hex').slice(0, 8); return want === m[2] ? m[1] : null; },
  nameOf: async z => { try { const { riders } = await fetchRoster(); const r = (riders || []).find(x => String(x.riderId) === String(z)); return (r && r.name) || String(z); } catch (e) { return String(z); } },
  // A first look at a new rider: their category and rating from the racing data, and the ZRL teams that still have places.
  lookup: async zwid => { const { riders } = await fetchRoster(); const r = (riders || []).find(x => String(x.riderId) === String(zwid)); return r ? { category: r.zpCategory || '', vELO: r.race && r.race.current ? Math.round(r.race.current.rating) : 0 } : null; },
  teamsWithSpace: async () => { const z = await zrl.load(); if (!z.round) return []; const size = z.round.rosterSize || 8; return z.round.teams.map(t => ({ name: t.name, grade: t.grade || '', places: size - z.signups.filter(x => x.in && (z.assign[x.key] || []).includes(t.id)).length })).filter(t => t.places > 0).sort((a, b) => b.places - a.places); },
  nextEvents: async () => ((await publicClub()).next || []).map(n => ({ series: n.series, title: n.title, date: n.at ? new Date(n.at).toISOString().slice(0, 10) : (n.date || '') })), hashIp: ip => require('crypto').createHash('sha256').update(`${ip}:${process.env.SESSION_SECRET || process.env.ADMIN_PASSWORD || 'cg'}`).digest('hex').slice(0, 16) });   // the public join queue
const progress = require('../lib/progress')({ redis, HttpError, requireRole, mail, seasonOf, ai, siteUrl: SITE_URL, eligible: async z => (await access.typeOf(z, await assoc.stillAssociate(z))).type === 'racing' });   // monthly rider progress cards
const raceWeek = require('../lib/raceweek')({ redis, HttpError, requireRole, zrl, aiops, mail, discord, siteUrl: SITE_URL, notify: (...a) => comms.notify(...a), lineupButtons: (week, team) => discordInteractions.lineupButtons(week, team),
  applyLineup: async (zwid, team, week, zwids) => { const m = await memberByZwid(zwid); await zrl.routes['POST /api/zrl/lineup'](asMember(zwid, m.name), { team, week, zwids }); } });   // race week on autopilot
const engagement = require('../lib/engagement')({ redis, requireRole, tidy, zrl, aiops });   // retention picture for the committee
const housekeeping = require('../lib/housekeeping')({ redis });   // weekly tidy-up of finished data
const costs = require('../lib/costs')({ redis, requireRole, support, mail, discord, usageKey: USAGE_KEY });   // usage against budgets
const autoResults = require('../lib/autoresults')({ redis, HttpError, requireRole, zrl, asStaff: () => syncReq(), discord, siteUrl: SITE_URL });   // results read from a table address
const feedback = require('../lib/feedback')({ redis, HttpError, requireRole, roleFromRequest, memberFromRequest, ai, discord, siteUrl: SITE_URL });   // the "Something wrong?" button
const captainPage = require('../lib/captain')({ HttpError, memberFromRequest, zrl, aiops, adaptive: adaptiveCoach });   // the captain's page
// An email to the owner's address (ALERT_EMAIL) for the problems that need a person: it goes through the club's own email service, so it is skipped when that is the thing that is down.
const alertEmail = async (subject, body) => { const to = String(process.env.ALERT_EMAIL || '').trim(); if (!to) return false; try { await mail.sendDirect({ to, name: 'CRYO-GEN admin', subject, body }); return true; } catch (e) { return false; } };
const controlRoom = require('../lib/controlroom')({ alertEmail, redis, requireRole, zrl, aiops, mail, join, costs, housekeeping, pushStaff: p => push.sendStaff(p), gsheets, ai, backup: { healthRow: now => backup.healthRow(now) }, discord, siteUrl: SITE_URL });   // race day and system health
const liveCheck = require('../lib/livecheck')({ redis, HttpError, requireRole, mail, discord, notify: (...a) => comms.notify(...a), aiops, controlRoom, ai, siteUrl: SITE_URL });   // the go-live check list
const cadenceCustomers = require('../lib/cadenceCustomers')({ redis, HttpError, requireRole, sendMail: m => mail.sendDirect(m) });   // Cadence customers by email: pay first, own gated dashboard, freeze on cancel (Slice A4)
const stripeSupport = require('../lib/stripe')({ redis, HttpError, memberFromRequest, support, discord, siteUrl: SITE_URL, cadenceCustomers });   // supporter payments (off until the Stripe keys are set)
const audit = require('../lib/audit')({ redis, requireRole });
const access = require('../lib/access')({ redis, HttpError, requireRole, sessionFromRequest, memberFromRequest, zrl, tidy, fetchRoster });   // who may do what (levels, member types, owner-only list)   // who did what, for admins
// A member's own preferences and requests; "wants to leave" can be applied by an administrator in one click (status -> left in the WordPress member record).
async function wpSetMemberStatus(zwid, status){
  const auth = wpAuth(); if (!auth) throw new HttpError(503, 'WordPress member records are not configured on the server.');
  const rec = uniqueMembers(await wpGet('/members', auth)).find(m => String(m.zwift_id) === String(zwid)); if (!rec) throw new HttpError(404, 'This rider has no member record in WordPress.');
  const r = await fetch(`${WP_API}/members/${encodeURIComponent(rec.id ?? zwid)}`, { method: 'PATCH', headers: { 'User-Agent': 'cryogen-proxy/2.0', Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Basic ${Buffer.from(auth).toString('base64')}` }, body: JSON.stringify(memberChanges({ status })) });
  if (!r.ok) throw new HttpError(502, `WordPress refused the change (${r.status}).`);
  const after = uniqueMembers(await wpGet('/members', auth)).find(m => String(m.zwift_id) === String(zwid)); await markMembersChanged();
  if (!after || String(after.status) !== String(status)) throw new HttpError(502, 'WordPress accepted the request but did not keep the change: check the member record.');
}
const wpPublishPost = async body => { const r = await fetch(`${wpSite()}/wp-json/wp/v2/posts`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Basic ${Buffer.from(wpAuth()).toString('base64')}`, 'User-Agent': 'cryogen-proxy/2.0' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`WordPress refused the post (${r.status} ${String(d.message || '').slice(0, 120)})`); return d; };
const selfService = require('../lib/selfservice')({ redis, HttpError, requireRole, memberFromRequest, mail, access, discord, setMemberStatus: wpSetMemberStatus, siteUrl: SITE_URL, security: () => ({ lostPasswordUrl: `${wpSite()}/wp-login.php?action=lostpassword`, profileUrl: `${wpSite()}/wp-admin/profile.php` }) });   // "My details"
const volunteerAreas = areasLib({ staff, sessionFromRequest, requireRole });   // limited moderators: which areas a volunteer may act in
const authsec = require('../lib/authsec')({ redis, HttpError, requireRole, sessionFromRequest, signToken, staff, mail, audit, counter, peek, clientIp, siteUrl: SITE_URL });   // authenticator codes, recovery codes, forgotten passwords
const seasonPlan = require('../lib/seasonplan')({ redis, HttpError, memberFromRequest, fetchRoster, notify: (...a) => comms.notify(...a) });   // season-long plans from the rider's FTP
const wpSync = require('../lib/wpsync')({ redis, HttpError, requireRole, join, wpSite, wpAuth, discord });   // create a WordPress account for a join request (owner switch)
const offboard = require('../lib/offboard')({ HttpError, requireRole, setMemberStatus: wpSetMemberStatus, mail, privacy, discord, siteUrl: SITE_URL });   // mark a member as left in one action
const healthDigest = require('../lib/healthdigest')({ redis, HttpError, requireRole, overview: f => controlRoom.overview(f), extra: async () => {   // the error budget: jobs that are failing now, and the pages that threw errors for riders and staff
  const out = [], [raw] = await redis([['HGETALL', CRON_FAILING_KEY]]); for (let i = 0; i < (raw || []).length; i += 2) out.push(`The ${raw[i]} job has been failing since ${String(raw[i + 1]).slice(0, 10)}.`);
  const errs = (await clientErrors.routes['GET /api/staff/client-errors'](syncReq())).errors || [], week = errs.filter(e => Date.now() - Date.parse(e.last) < 7 * 86400000);
  if (week.length) out.push(`${week.length} kind${week.length === 1 ? '' : 's'} of browser error ${week.length === 1 ? 'was' : 'were'} seen this week (${week.reduce((n, e) => n + (e.count || 1), 0)} times). Most recent: ${String(week[0].message || '').slice(0, 90)}.`);
  return out.length ? out : ['None: no failing jobs and no browser errors this week.'];
}, to: () => String(process.env.ALERT_EMAIL || '').trim(), send: m => mail.sendDirect({ ...m, name: 'CRYO-GEN admin' }), siteUrl: SITE_URL });   // the weekly email to the owner
const teamChange = require('../lib/teamchange')({ redis, HttpError, memberFromRequest, isStaff: req => ['admin', 'mod'].includes(roleFromRequest(req)), zrl, assign: b => zrl.routes['POST /api/zrl/assign'](syncReq(), b), notify: (...a) => comms.notify(...a), discord, siteUrl: SITE_URL });   // riders ask to move team, captains approve
const welcome = require('../lib/welcome')({ redis, HttpError, requireRole, memberFromRequest, isStaff: req => ['admin', 'mod'].includes(roleFromRequest(req)), verifiedLinks: () => comms.verifiedLinks(), teamSets: () => onboarding.teamSets(), notify: (...a) => comms.notify(...a), discordOauth: () => comms.oauthOn(), nameOf: async z => { try { const { riders } = await fetchRoster(); const r = (riders || []).find(x => String(x.riderId) === String(z)); return (r && r.name) || String(z); } catch (e) { return String(z); } }, discord, siteUrl: SITE_URL });   // the new-member Get set up step
const captainWeekly = require('../lib/captainweekly')({ redis, zrl, notify: (...a) => comms.notify(...a), siteUrl: SITE_URL });   // Sunday evening: each captain hears who has not answered
const navUse = require('../lib/navuse')({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest });   // anonymous tally of the Home buttons
const wpProbe = require('../lib/wpprobe')({ redis, HttpError, requireRole, wpApi: WP_API, wpAuth });   // read-only look at what the member plugin offers
const siteFeed = require('../lib/sitefeed')({ redis, HttpError, requireRole, zrl, wpPost: wpPublishPost, discord, siteUrl: SITE_URL });   // standings posted to the website
const launch = require('../lib/launch')({ redis, requireRole, discord, siteUrl: SITE_URL, state: {   // the launch plan and the weekly "what needs fixing"
  ownerSet: () => !!process.env.OWNER_PASSWORD, security: async () => ({ ...(await authsec.status()), welcomeLinks: Object.values((await welcome.settings()).links).every(Boolean) }), wpConnected: () => !!wpAuth(), checks: () => liveCheck.results(), radio: async () => (await aiops.settings()).radio,
  autoresults: () => autoResults.settings(), raceweek: () => raceWeek.settings(), sitefeed: () => siteFeed.settings(), wpsync: () => wpSync.settings(),
  joinsSeen: async () => (await join.list()).length > 0, systems: () => controlRoom.systemsCached(), feedback: () => feedback.list(),
  errors: async () => (await clientErrors.routes['GET /api/staff/client-errors'](syncReq())).errors, requests: async () => (await selfService.routes['GET /api/requests'](syncReq())).requests,
  lastErrors: async () => { const out = [], a = (await autoResults.routes['GET /api/autoresults'](syncReq())).last, f = (await siteFeed.routes['GET /api/sitefeed'](syncReq())).last; if (a && a.ok === false) out.push({ area: 'Automatic results', text: a.note, where: 'Control room → Results' }); if (f && f.error) out.push({ area: 'Website standings', text: f.error, where: 'Control room → Website' }); return out; } } });
const clubTheme = require('../lib/clubtheme')({ redis, HttpError, requireRole });
const community = require('../lib/community')({ redis, HttpError, requireRole, memberFromRequest });   // newcomer buddies, anniversaries, the records board
const rideDay = require('../lib/rideday')({ redis, HttpError, requireRole, memberFromRequest, ridesKey: KEYS.rides });   // post-ride ratings and the leader's checklist
const shoutouts = require('../lib/shoutouts')({ redis, HttpError, requireRole, memberFromRequest, roster: fetchRoster });   // riders thanking each other
const zwiftLink = require('../lib/zwiftlink')({ redis, HttpError, requireRole, memberFromRequest, customers: cadenceCustomers, siteUrl: SITE_URL,   // riders connect their Zwift account; Zwift tells the app when they finish an activity
  signState: payload => signToken('zwiftlink-state', payload),
  readState: token => { const sess = sessionFromRequest({ headers: { authorization: `Bearer ${token}` } }); return sess && sess.role === 'zwiftlink-state' ? sess : null; } });
const rides = require('../lib/rides')({ redis, HttpError, memberFromRequest });   // recent rides, ride streaks, power trends and the opt-in club board, all from Zwift Link data
const people = require('../lib/people')({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, roster: fetchRoster, wpUsers: fetchWpUsers, loadLinks: () => comms.loadLinks(), siteUrl: SITE_URL });   // 👥 people directory, search and cards
const intervals = require('../lib/intervals')({ redis, HttpError, siteUrl: SITE_URL, isStaff: req => ['admin', 'mod'].includes(roleFromRequest(req)),   // Cadence customers connect their Intervals.icu account (OAuth); the app reads their training and wellness
  onConnect: (email, athleteId) => cadenceCustomers.setAthlete(email, athleteId),
  signState: payload => signToken('intervals-state', payload),
  readState: token => { const sess = sessionFromRequest({ headers: { authorization: `Bearer ${token}` } }); return sess && sess.role === 'intervals-state' ? sess : null; } });
const cadenceDaily = require('../lib/cadenceDaily')({ redis, HttpError, requireRole,   // Cadence pilot: daily Intervals.icu fetch + day computation for one customer
  tokenFor: id => intervals.storedToken(id), lastAthlete: () => intervals.lastAthlete() });
const cadenceNote = require('../lib/cadenceNote')({ redis, HttpError, requireRole, daily: cadenceDaily,   // Slice A3: coaching-note generation for the computed days
  callClaude: (...a) => coach.call(...a) });
// Slice A5: Cadence customer API over cadenceCustomers (A4) and cadenceNote (A3).
const cadenceCallClaude = typeof coach.call === 'function' ? (messages, maxTokens, system) => coach.call(messages, maxTokens, system) : null;
const cadenceOura = require('../lib/cadenceOura')({ redis, HttpError, customers: cadenceCustomers });   // Cadence Oura OAuth (separate Oura app: CADENCE_OURA_CLIENT_ID/SECRET); daily readiness/sleep aggregates only
const cadenceApi = require('../lib/cadenceApi')({ redis, HttpError, requireRole, env: process.env,
                                                   customers: cadenceCustomers, daily: cadenceDaily, note: cadenceNote, oura: cadenceOura, wearables, zwift: zwiftLink, callClaude: cadenceCallClaude });
const finder = require('../lib/finder')({ redis, HttpError, requireRole, memberFromRequest, roster: fetchRoster, ridesKey: KEYS.rides, rsvpsKey: KEYS.rsvps });   // staff search and who's riding
const tableViews = require('../lib/tableviews')({ redis, HttpError, requireRole });
const feed = require('../lib/feed')({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest });
const clubDigest = require('../lib/clubdigest')({ redis, clubResults, feed, rideOnWeek: now => rideOn.week(now), extra: () => community.weekLine(), post: text => discord('public', { content: `📰 **CRYO-GEN week**\n${discordEscape(text)}` }) });   // one line of club news in the bell every Monday
const streams = require('../lib/streams')({ redis, HttpError, memberFromRequest, roleFromRequest, teamsOf: async () => {
  const d = await zrl.load(); if (!d.round || !d.round.published) return {};   // team names only once the rosters are out
  const names = Object.fromEntries((d.round.teams || []).map(t => [t.id, t.name])); const out = {};
  for (const [k, ids] of Object.entries(d.assign || {})) if (/^\d+$/.test(k)) out[k] = (ids || []).map(i => names[i]).filter(Boolean);
  return out;
} });
const history = require('../lib/history')({ redis, requireRole, xlsx: require('../lib/xlsx'), keys: { zrl: zrl.KEYS, ladder: ladder.KEYS, drs: drs.KEYS } });
const staging = require('../lib/staging')({ requireRole, zrl, asStaff: syncReq });
const golive = require('../lib/golive')({
  requireRole,
  gather: async () => {
    const [checks, ids, stats, devices, users, settings, sync, lt, dt] = await Promise.all([
      healthChecks().catch(() => []), activeMembers().catch(() => []), comms.stats().catch(() => ({ verified: 0 })), redis([['HLEN', push.KEY]]).then(r => Number(r[0]) || 0).catch(() => 0),
      redis([['HLEN', staff.KEY]]).then(r => Number(r[0]) || 0).catch(() => 0), comms.getSettings().catch(() => ({})), sheetSync.load().catch(() => ({ settings: {} })),
      ladder.view(syncReq(), undefined).catch(() => null), drs.view(syncReq(), undefined).catch(() => null)]);
    const row = id => checks.find(c => c.id === id) || {}, links = await redis([['HGETALL', comms.KEYS.links]]).then(r => r[0] || []).catch(() => []), verifiedIds = new Set(), pushIds = new Set((await redis([['HKEYS', push.KEY]]).catch(() => [[]]))[0] || []);
    for (let i = 0; i < links.length; i += 2) { try { if (JSON.parse(links[i + 1]).verified) verifiedIds.add(links[i]); } catch (e) { /* skip */ } }
    const teams = []; for (const t of (lt ? lt.teams : [])) teams.push(['ladder', t.id]); for (const t of (dt ? dt.teams : [])) teams.push(['drs', t.id]);
    let named = 0, total = 0;   // teams that are in use (a ladder team with riders, a DIRT team with a season) and how many have a captain
    for (const [kind, id] of teams) {
      try {
        const v = kind === 'ladder' ? await ladder.view(syncReq(), id) : await drs.view(syncReq(), id);
        if (kind === 'ladder' ? !v.roster.length : !v.season) continue;
        total++; if ((kind === 'ladder' ? v.meta.captains : v.season.captains || []).length) named++;
      } catch (e) { /* skip */ }
    }
    return { env: process.env, redis: row('db').status !== 'fail', cron: ['ok', 'info'].includes(row('cron').status) ? 'ok' : 'todo', cronDetail: row('cron').detail || '', backup: row('backup').status === 'ok' && !/FAILED/.test(row('backup').detail || '') ? 'ok' : 'todo', backupDetail: row('backup').detail || '',
      members: ids.length, verified: ids.filter(z => verifiedIds.has(z)).length, reachable: ids.filter(z => verifiedIds.has(z) || pushIds.has(z)).length, push: { configured: push.configured(), devices },
      auto: !!settings.autoNudge, staffAccounts: users, captains: { total, named }, google: !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON || !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON_B64, sync: Object.values(sync.settings || {}).some(s => s.push || s.pull),
      digest: await redis([['GET', DIGEST_KEYS.settings]]).then(r => { try { return JSON.parse(r[0] || 'null').on === true; } catch (e) { return false; } }).catch(() => false), publicPage: await publicOn() };
  },
});

// The morning digest for the admin channel: what needs attention, what is on today and tomorrow, and what the automation did, once a day after 07:00 UK.
const DIGEST_KEYS = { settings: 'cg:digest:settings', sent: 'cg:digest:sent' };
async function runDigest(now = Date.now()){
  const [raw] = await redis([['GET', DIGEST_KEYS.settings]]);
  let on = false; try { on = !!(raw && JSON.parse(raw).on === true); } catch (e) { /* off */ }   // off until an administrator turns it on
  if (!on) return [];
  const uk = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hourCycle: 'h23', hour: 'numeric' }).format(new Date(now));
  if (Number(uk) < Number(process.env.DIGEST_FROM_HOUR || 7)) return [];   // the env var exists so tests do not depend on the time of day
  const day = new Date(now).toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const w = await week.build(syncReq(), now, 'admin');
  const urgent = w.attention.filter(a => a.level === 'fail' || a.level === 'warn'), todo = w.attention.filter(a => a.level === 'todo');
  const soon = w.upcoming.filter(u => u.atMs <= now + 36 * 3600000 && u.atMs >= now - 3 * 3600000);
  const did = (await autoLog.list()).filter(e => Date.parse(e.ts) >= now - 24 * 3600000 && !e.undone);
  if (!urgent.length && !todo.length && !soon.length && !did.length) return [];
  const [claimed] = await redis([['HSETNX', DIGEST_KEYS.sent, day, new Date(now).toISOString()]]);
  if (!claimed) return [];
  const lines = [`☀️ **Good morning: the club today, ${new Date(now).toLocaleDateString('en-GB', { timeZone: 'Europe/London', weekday: 'long', day: 'numeric', month: 'long' })}**`];
  if (urgent.length) lines.push(`**Needs attention (${urgent.length}${todo.length ? `, and ${todo.length} to do` : ''})**\n${urgent.slice(0, 8).map(a => `${a.level === 'fail' ? '🔴' : '🟡'} ${discordEscape(a.title)}: ${discordEscape(a.detail)}`).join('\n')}${urgent.length > 8 ? `\n…and ${urgent.length - 8} more` : ''}`);
  else if (todo.length) lines.push(`**To do (${todo.length})**\n${todo.slice(0, 5).map(a => `⚪ ${discordEscape(a.title)}`).join('\n')}`);
  else lines.push('✅ Nothing needs attention.');
  if (soon.length) lines.push(`**On today and tomorrow**\n${soon.slice(0, 8).map(u => `• ${discordEscape(u.kind)}: ${discordEscape(u.title)}${u.timed ? ` at ${new Date(u.atMs).toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} UK` : ''}`).join('\n')}`);
  if (did.length) lines.push(`**The automation did ${did.length} thing${did.length === 1 ? '' : 's'} in the last day**\n${did.slice(0, 5).map(e => `🤖 ${discordEscape(e.series)}: ${discordEscape(e.summary)}`).join('\n')}\nUndo any of it on This week.`);
  lines.push(`${SITE_URL} → 📌 This week`);
  await discord('admin', { content: lines.join('\n\n').slice(0, 1900) });
  return ['digest'];
}

// Race day (lib/live.js): what is on now, who is in the pen, and the message twenty minutes before a start.
const live = require('../lib/live')({ discord, discordEscape, siteUrl: SITE_URL, adminReq: () => syncReq(), redis, HttpError, requireRole, roleFromRequest, memberFromRequest, ladder, drs, zrl, notify: (...a) => comms.notify(...a) });
const cockpit = require('../lib/cockpit')({ redis, HttpError, memberFromRequest, zrl, live, adminReq: () => syncReq(), fetchRoster, reach, notify: (...a) => comms.notify(...a), siteUrl: SITE_URL });

// The staff "This week" page (lib/week.js): what needs attention and what is coming up, read from the modules above.
const week = require('../lib/week')({
  onboarding, requireRole, healthChecks, loadTtt, loadState, zrl, cover, ladder, drs,
  assocList: req => assoc.routes['GET /api/assoc/list'](req),
});

// The rider's "My week" card (lib/myweek.js): their own next seven days.
const myweek = require('../lib/myweek')({
  memberFromRequest, HttpError, loadTtt, myTttStatus, loadState, zrl, cover, ladder, drs,
  isAssociate: member => Promise.resolve(member.assoc === true && assoc.stillAssociate(member.zwid)),
});
const weekPush = require('../lib/weekpush')({ redis, HttpError, requireRole, myweek, comms, siteUrl: SITE_URL, recentResults: z => clubResults.mine(z), rosterNames: async () => { const r = await fetchRoster(); return new Map(uniqueMembers(r.members || []).filter(m => m.status === 'active').map(m => [String(m.zwift_id), m.name])); } });   // "your week" by Discord, weekly

// The club calendar (lib/clubcal.js): the next four weeks of TTT, ZRL, weekly rides and RSVP rides for everyone signed in.
const clubCal = require('../lib/clubcal')({ redis, memberFromRequest, isStaff: req => ['admin', 'mod'].includes(roleFromRequest(req)), HttpError, loadTtt, loadState, zrl, cover });

// The rider's private calendar feed (lib/calendar.js): their next four weeks as a subscribable .ics.
const calendar = require('../lib/calendar')({
  redis, HttpError, memberFromRequest, myweek, siteUrl: SITE_URL,
  signMember: m => signToken('member', { zwid: m.zwid, name: m.name, ...(m.assoc ? { assoc: true } : {}) }),
});
async function handleCalendar(route, req, res){
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  sendJSON(res, 200, await route(req, body));
}

// Daily copies of the ZRL and TTT data, kept in Redis (lib/backup.js); admins can download or restore them.
const backup = require('../lib/backup')({ redis, HttpError, requireRole, zrlKeys: zrl.KEYS, tttKeys: TTT_KEYS, ladderKeys: ladder.KEYS, coverKeys: cover.KEYS, drsKeys: drs.KEYS, assocKeys: assoc.KEYS, commsKeys: comms.KEYS, calendarKeys: calendar.KEYS, profileKeys: profile.KEYS, syncKeys: sheetSync.KEYS, extraHashes: [onboarding.KEY, live.KEY] });
async function handleBackup(route, req, res){
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  const result = await route(req, body, parseRequestUrl(req).query);
  if (req.method === 'POST') await zrl.logChange(req, parseRequestUrl(req).pathname.replace('/api/admin/', '/api/zrl/'), { id: body.id }).catch(e => console.error('ZRL log:', e.message));   // backing up and restoring are worth a line
  sendJSON(res, 200, result);
}

async function handleZrl(zrlRoute, req, res){
  if (req.method === 'GET') await zrl.runSchedule().catch(e => console.error('ZRL schedule:', e.message));
  const body = req.method === 'POST' ? await readJSONBody(req) : {};
  const result = await zrlRoute(req, body, parseRequestUrl(req).query);
  // A ZRL race checked by staff also goes into the club results (fetched on the next scheduled run).
  if (parseRequestUrl(req).pathname === '/api/zrl/event-check' && result && result.event && result.event.id) await clubResults.queue(String(result.event.id), 'ZRL').catch(() => {});
  if (req.method === 'POST') await zrl.logChange(req, parseRequestUrl(req).pathname, body).catch(e => console.error('ZRL log:', e.message));
  // Whatever changed (an import, a move, a rider ticking the star), teams with riders and no captain get their first volunteer.
  if (req.method === 'POST') await zrl.afterChange().catch(e => console.error('ZRL captains:', e.message));
  sendJSON(res, 200, result || zrl.view(await zrl.load(), req));
}

// ── Router ─────────────────────────────────────────────────
async function route(req, res){
  const parsed = parseRequestUrl(req);
  const pathname = parsed.pathname || '/';
  const origin = req.headers.origin;
  // Slice A5: cadenceclub.coach may call the Cadence paths cross-origin
  // (sign-up checkout, customer history/coach, Intervals connect). Exactly
  // that one origin (CADENCE_ORIGIN) on exactly those paths; sendJSON then
  // answers with that origin so the Cadence site can read the reply. Every
  // other cross-origin write is refused exactly as before.
  const cadenceCors = cadenceOrigin.allowedOrigin(origin, pathname, process.env);
  if (cadenceCors) res._corsOrigin = cadenceCors;
  if (pathname.startsWith('/api/')) await volunteerAreas.attach(req, pathname).catch(() => {});

  if (origin && origin !== SITE_ORIGIN && !cadenceCors && !['GET', 'HEAD'].includes(req.method)) {
    throw new HttpError(403, 'Requests from this origin are not allowed.');
  }

  if (req.method === 'OPTIONS'){
    res.writeHead(204, {
      'Access-Control-Allow-Origin': cadenceCors || SITE_ORIGIN,
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
      'Access-Control-Max-Age': '600',
      'Vary': 'Origin'
    });
    return res.end();
  }

  // Writes by anyone who is not staff are capped per connection per minute (stops a script flooding sign-ups, RSVPs or storage).
  if (req.method === 'POST' && pathname !== '/api/login' && pathname !== '/api/cron/tick' && pathname !== '/api/wp/members-changed' && pathname !== '/api/wp/reach-sync' && pathname !== '/api/client-error' && pathname !== '/api/mail/unsubscribe' && pathname !== '/api/mail/inbound' && pathname !== '/api/rsvp' && !/^\/api\/auth\/(2fa|forgot|reset|totp\/setup|totp\/enable)$/.test(pathname) && pathname !== '/api/stripe/webhook' && pathname !== '/api/join' && pathname !== '/api/public/event/answer' && !roleFromRequest(req)){
    if (await counter(`cg:rl:w:${clientIp(req)}:${Math.floor(Date.now() / 60000)}`, 120) > writesPerMinute()) throw new HttpError(429, 'Too many requests. Please slow down and try again in a minute.');
  }

  // A signed-in associate reaches only the routes above; staff approval lifts it at once, even mid-session.
  const sess = sessionFromRequest(req);
  // A personal login or the owner's session ends at once when the password changed, the account was removed, or "sign out everywhere" was pressed.
  if (sess && pathname.startsWith('/api/') && await authsec.revoked(sess)) return sendJSON(res, 401, { error: 'You were signed out. Please sign in again.' });
  // Someone who signed in with a temporary password may only choose a new one.
  if (sess && sess.mc === 1 && pathname.startsWith('/api/') && !['/api/auth/security', '/api/auth/password', '/api/access/me', '/api/login'].includes(pathname)) return sendJSON(res, 403, { error: 'Choose a new password first.', mustChange: true });
  // The owner-only list (backups and erasure, money, access, the switches): an Administrator who is not the owner is refused in one place.
  if (access.ownerOnly(req.method, pathname)){
    if (!roleFromRequest(req)) return sendJSON(res, 401, { error: 'Please log in again.' });
    if (!access.isOwner(req)) return sendJSON(res, 403, { error: 'Only the owner can do this.' });
  }
  if (sess && sess.role === 'member' && sess.assoc === true && pathname.startsWith('/api/') && !['/api/login', '/api/auth/wp', '/api/auth/status', '/api/cron/tick'].includes(pathname)
      && !ASSOCIATE_ALLOWED.has(`${req.method} ${pathname}`) && await assoc.stillAssociate(sess.zwid)){
    return sendJSON(res, 403, { error: 'That is for full members. Request full membership from your profile to unlock it.', associate: true });
  }

  if (pathname === '/api/login' && req.method === 'POST') return handleLogin(req, res);
  if (pathname === '/api/wp/members-changed' && req.method === 'POST') return handleWpMembersChanged(req, res);
  if (pathname === '/api/wp/signup-pending' && req.method === 'POST') return handleWpSignupPending(req, res);
  if (pathname === '/api/wp/reach-sync' && req.method === 'POST') return handleWpReachSync(req, res);
  if (pathname === '/api/wp/admin-summary' && req.method === 'GET') return handleWpAdminSummary(req, res);
  if (pathname === '/api/wp/zwift-profiles' && req.method === 'GET') return handleWpZwiftProfiles(req, res);
  if (pathname === '/api/wp/streaks' && req.method === 'GET') return handleWpStreaks(req, res);
  if (pathname === '/api/wp/discord-roles' && req.method === 'GET') return handleWpDiscordRoles(req, res);
  const wpStrava = /^\/api\/wp\/strava\/(\d{1,12})$/.exec(pathname);
  if (wpStrava && req.method === 'GET') return handleWpStrava(req, res, wpStrava[1]);
  const wpCover = /^\/api\/wp\/ride-cover\/(\d{1,12})$/.exec(pathname);
  if (wpCover && req.method === 'GET') return handleWpRideCover(req, res, wpCover[1]);
  const wpMember = /^\/api\/wp\/member-summary\/(\d{1,12})$/.exec(pathname);
  if (wpMember && req.method === 'GET') return handleWpMemberSummary(req, res, wpMember[1]);
  if (pathname === '/api/roster' && req.method === 'GET') return handleRoster(req, res);
  if (pathname === '/api/auth/status' && req.method === 'GET'){
    return sendJSON(res, 200, { sso: Boolean(process.env.WP_SSO_SECRET), url: WP_SSO_LOGIN_URL, lostPasswordUrl: `${wpSite()}/wp-login.php?action=lostpassword`, requireLogin: memberLoginRequired(), staging: process.env.STAGING === '1' });
  }
  if (pathname === '/api/auth/wp' && req.method === 'GET') return handleWpSso(req, res, parsed.query.t);
  if (pathname === '/api/me' && req.method === 'GET') return handleMe(req, res);
  if (pathname === '/api/me/season' && req.method === 'GET') return handleMeSeason(req, res);
  if (pathname === '/api/me/season/share' && req.method === 'POST') return handleMeSeasonShare(req, res);
  if (pathname === '/api/health' && req.method === 'GET'){
    requireRole(req, ['admin']);
    // The status dot in the header asks with ?cached=1 so an open tab does not re-run every check (dozens of storage reads) every few minutes;
    // the health panel itself always gets fresh checks.
    const cachedOk = parseRequestUrl(req).query.cached === '1' && healthCache.at > Date.now() - 600000;
    if (!cachedOk) healthCache = { at: Date.now(), body: { checked: new Date().toISOString(), checks: await healthChecks() } };
    return sendJSON(res, 200, healthCache.body);
  }
  const memberMatch = /^\/api\/members\/(\d+)$/.exec(pathname);
  if (pathname === '/api/members/bulk' && req.method === 'POST') return handleMemberBulk(req, res);
  const tidyRoute = tidy.routes[`${req.method} ${pathname}`];
  if (tidyRoute) return sendJSON(res, 200, await tidyRoute(req));
  if (memberMatch && req.method === 'POST') return handleMemberUpdate(req, res, memberMatch[1]);
  if (pathname === '/api/cron/tick' && (req.method === 'POST' || req.method === 'GET')) return handleCron(req, res);
  // The nightly off-site copy (.github/workflows/backup-export.yml): the same snapshot an administrator can download, fetched with the cron secret by GitHub, encrypted there
  // and kept as a workflow artifact, so a restore never depends on one vendor.
  if (pathname === '/api/cron/backup-export' && req.method === 'POST'){
    const secret = process.env.CRON_SECRET; if (!secret) return sendJSON(res, 503, { error: 'CRON_SECRET is not set' });
    if (!passwordMatches((/^Bearer (.+)$/.exec(req.headers.authorization || '') || [])[1] || '', secret)) return sendJSON(res, 401, { error: 'unauthorized' });
    const snap = await backup.snapshot(); await redis([['SET', 'cg:backup:offsite', JSON.stringify({ at: new Date().toISOString(), keys: Object.keys(snap.data || {}).length })]]);
    return sendJSON(res, 200, snap);
  }
  // A check of the deployed app for the post-deploy smoke test (.github/workflows/smoke.yml): same secret as the cron call; tells the admin channel when it fails.
  if (pathname === '/api/smoke' && (req.method === 'POST' || req.method === 'GET')){
    const secret = process.env.CRON_SECRET; if (!secret) return sendJSON(res, 503, { error: 'CRON_SECRET is not set' });
    if (!passwordMatches((/^Bearer (.+)$/.exec(req.headers.authorization || '') || [])[1] || '', secret)) return sendJSON(res, 401, { error: 'unauthorized' });
    const checks = []; const check = async (name, fn) => { try { const d = await fn(); checks.push({ name, ok: true, detail: String(d || 'ok').slice(0, 480) }); } catch (e){ checks.push({ name, ok: false, detail: String(e.message || e).slice(0, 600) }); } };
    await check('Storage', async () => { await redis([['GET', 'cg:smoke:ping']]); return 'answered'; });
    await check('Systems', async () => { const rows = await controlRoom.systems(), bad = rows.filter(x => smokeAlert.blocksDeploy(x)); if (bad.length) throw new Error(bad.map(x => `${x.name}: ${x.detail}`).join('; ')); const held = rows.filter(x => x.level === 'bad'); return held.length ? `mailbox limit, not a failed deploy: ${held.map(x => x.name).join(', ')}` : 'none red'; });
    await check('Monthly PDF', async () => { const b = await aiops.monthlyPdf(Date.now()); if (b.subarray(0, 5).toString() !== '%PDF-') throw new Error('not a PDF'); return `${b.length} bytes`; });
    await check('Public race data', async () => { const d = await controlRoom.publicRace(); if (!('teams' in d)) throw new Error('no teams field'); return 'ok'; });
    await check('Sign-in', async () => { const r = await authsec.selfCheck(); if (r.unreadable.length) throw new Error(`${r.unreadable.length} authenticator(s) can no longer be opened: was AUTH_ENC_KEY changed?`); if (!r.levels.admin || !r.levels.mod) throw new Error(`${!r.levels.admin ? 'Administrator' : 'Moderator'} sign-in is not set up (password missing)`); return `${r.authenticators} authenticator(s) readable; owner ${r.levels.owner ? 'set' : 'not set'}`; });
    await check('Static pages', async () => { const fs = require('fs'), path = require('path'); for (const f of ['index.html', 'join.html', 'race.html', 'js/app.js', 'js/control.js']) if (!fs.existsSync(path.join(__dirname, '..', 'public', f))) throw new Error(`${f} is missing`); return 'present'; });
    const ok = checks.every(c => c.ok);
    if (!ok) {
      // The workflow retries three times and every deploy re-runs this, so alert once per hour for the same
      // set of failing checks (names only: details like a paused-send subject change between retries).
      let alert = true;
      try {
        const [lastRaw] = await redis([['GET', 'cg:smoke:alert']]);
        const last = lastRaw ? JSON.parse(lastRaw) : null;
        alert = smokeAlert.shouldAlert(last, checks, Date.now());
        if (alert) await redis([['SET', 'cg:smoke:alert', JSON.stringify({ sig: smokeAlert.signature(checks), at: Date.now() })]]);
      } catch (e) { /* storage trouble is itself a failing check above; still alert */ }
      if (alert) await push.sendStaff({ title: 'CRYO-GEN: post-deploy check failed', body: checks.filter(c => !c.ok).map(c => c.name).join(', '), url: SITE_URL }).catch(() => {});
      if (alert) await discord('admin', { content: `🚨 **Post-deploy check failed:**\n${checks.filter(c => !c.ok).map(c => `- ${c.name}: ${c.detail}`).join('\n')}\n${SITE_URL}` }).catch(() => {});
    }
    return sendJSON(res, ok ? 200 : 503, { ok, checks });
  }

  const dataRoute = DATA_ROUTES[`${req.method} ${pathname}`];
  if (dataRoute) return handleData(dataRoute, req, res);

  const tttRoute = TTT_ROUTES[`${req.method} ${pathname}`];
  if (tttRoute) return handleTtt(tttRoute, req, res);

  const zrlRoute = zrl.routes[`${req.method} ${pathname}`];
  if (zrlRoute) return handleZrl(zrlRoute, req, res);

  const myWeekRoute = myweek.routes[`${req.method} ${pathname}`];
  if (myWeekRoute) return sendJSON(res, 200, await myWeekRoute(req, undefined, parseRequestUrl(req).query));

  const clubCalRoute = clubCal.routes[`${req.method} ${pathname}`];
  if (clubCalRoute) return sendJSON(res, 200, await clubCalRoute(req, req.method === 'POST' ? await readJSONBody(req) : {}));

  if (pathname === '/api/discord/callback' && req.method === 'GET') return handleDiscordCallback(req, res);
  if (pathname === '/api/zwiftlink/callback' && req.method === 'GET'){
    const outcome = await zwiftLink.callback(parsed.query).catch(() => 'failed');
    res.writeHead(302, { Location: `/#zwiftlink=${outcome}`, 'Cache-Control': 'no-store' }); return res.end();
  }
  if (pathname === '/api/intervals/connect' && req.method === 'GET'){
    if (!intervals.configured()) return sendJSON(res, 503, { error: 'Intervals.icu is not configured yet.' });
    res.writeHead(302, { Location: intervals.connectUrl(), 'Cache-Control': 'no-store' }); return res.end();
  }
  if (pathname === '/api/cadence/connect' && req.method === 'GET'){   // a paid Cadence customer connects Intervals.icu; their access token says who they are
    const customer = await cadenceCustomers.byToken(parsed.query.token).catch(() => null);
    if (!customer) return sendJSON(res, 401, { error: 'That link is not valid. Request a new one.' });
    if (!intervals.configured()) return sendJSON(res, 503, { error: 'Intervals.icu is not configured yet.' });
    res.writeHead(302, { Location: intervals.connectUrl({ email: customer.email }), 'Cache-Control': 'no-store' }); return res.end();
  }
  if (pathname === '/api/intervals/callback' && req.method === 'GET'){
    const outcome = await intervals.callback(parsed.query).catch(() => 'failed');
    res.writeHead(302, { Location: `/#intervals=${outcome}`, 'Cache-Control': 'no-store' }); return res.end();
  }
  if (pathname === '/api/cadence/oura/connect' && req.method === 'GET'){   // a Cadence subscriber connects Oura; their token link says who they are, consent=1 is their tick
    const customer = await cadenceCustomers.byToken(parsed.query.token).catch(() => null);
    if (!customer) return sendJSON(res, 401, { error: 'That Cadence link is not valid. Open the link from your welcome email.' });
    try {
      res.writeHead(302, { Location: await cadenceOura.connectUrl(customer, parsed.query), 'Cache-Control': 'no-store' }); return res.end();
    } catch (e) {
      return sendJSON(res, e.status || 502, { error: e.message || 'Oura connect did not finish. Please try again.' });
    }
  }
  if (pathname === '/api/cadence/oura/callback' && req.method === 'GET'){   // reached via the cadenceclub.coach/api/oura/callback .htaccess bridge
    const outcome = await cadenceOura.callback(parsed.query).catch(() => 'failed');
    const cadenceSite = String(process.env.CADENCE_SITE_URL || 'https://cadenceclub.coach').replace(/\/+$/, '');
    res.writeHead(302, { Location: `${cadenceSite}/dashboard.html?oura=${outcome}`, 'Cache-Control': 'no-store' }); return res.end();
  }
  if ((pathname === '/api/cadence/zwiftlink/connect' || pathname === '/api/cadence/zwift/connect') && req.method === 'GET'){   // Cadence subscriber connects Zwift Link; consent=1 is their tick
    const customer = await cadenceCustomers.byToken(parsed.query.token).catch(() => null);
    if (!customer) return sendJSON(res, 401, { error: 'That Cadence link is not valid. Open the link from your welcome email.' });
    if (!['active', 'trialing'].includes(String(customer.status || '').toLowerCase())) return sendJSON(res, 403, { error: 'Your Cadence subscription is not active, so Zwift cannot be connected. You can still disconnect.' });
    try {
      const out = await zwiftLink.coachConnect('cadence', zwiftLink.cadenceOwner(customer.email), parsed.query.consent === '1');
      const cadenceSite = String(process.env.CADENCE_SITE_URL || 'https://cadenceclub.coach').replace(/\/+$/, '');
      res.writeHead(302, { Location: out.authorizeUrl || `${cadenceSite}/dashboard.html?zwift=ok`, 'Cache-Control': 'no-store' }); return res.end();
    } catch (e) { return sendJSON(res, e.status || 502, { error: e.message || 'Zwift connect did not finish. Please try again.' }); }
  }
  if ((pathname === '/api/cadence/zwiftlink/callback' || pathname === '/api/cadence/zwift/callback') && req.method === 'GET'){   // via cadenceclub.coach/api/zwift/callback bridge
    const outcome = await zwiftLink.callback(parsed.query).catch(() => 'failed');
    const cadenceSite = String(process.env.CADENCE_SITE_URL || 'https://cadenceclub.coach').replace(/\/+$/, '');
    res.writeHead(302, { Location: `${cadenceSite}/dashboard.html?zwift=${outcome}`, 'Cache-Control': 'no-store' }); return res.end();
  }
  if (pathname === '/api/cadence/garmin/connect' && req.method === 'GET'){   // Cadence subscriber connects Garmin; consent=1 is their tick
    const customer = await cadenceCustomers.byToken(parsed.query.token).catch(() => null);
    if (!customer) return sendJSON(res, 401, { error: 'That Cadence link is not valid. Open the link from your welcome email.' });
    if (!['active', 'trialing'].includes(String(customer.status || '').toLowerCase())) return sendJSON(res, 403, { error: 'Your Cadence subscription is not active, so Garmin cannot be connected. You can still disconnect.' });
    try {
      const out = await wearables.garminConnect('cadence', wearables.cadenceOwner(customer.email), parsed.query.consent === '1');
      res.writeHead(302, { Location: out.authorizeUrl, 'Cache-Control': 'no-store' }); return res.end();
    } catch (e) { return sendJSON(res, e.status || 502, { error: e.message || 'Garmin connect did not finish. Please try again.' }); }
  }
  if (pathname === '/api/cadence/garmin/callback' && req.method === 'GET'){   // via cadenceclub.coach/api/garmin/callback bridge
    const outcome = await wearables.garminCallback('cadence', parsed.query).catch(() => 'failed');
    const cadenceSite = String(process.env.CADENCE_SITE_URL || 'https://cadenceclub.coach').replace(/\/+$/, '');
    res.writeHead(302, { Location: `${cadenceSite}/dashboard.html?garmin=${outcome}`, 'Cache-Control': 'no-store' }); return res.end();
  }
  for (const prov of ['whoop', 'polar', 'huawei']){   // Whoop/Polar/Huawei: Cadence connect+callback (via cadenceclub.coach bridge) and club callback
    const label = prov === 'whoop' ? 'Whoop' : prov === 'polar' ? 'Polar' : 'Huawei Health';
    if (pathname === `/api/cadence/${prov}/connect` && req.method === 'GET'){
      const customer = await cadenceCustomers.byToken(parsed.query.token).catch(() => null);
      if (!customer) return sendJSON(res, 401, { error: 'That Cadence link is not valid. Open the link from your welcome email.' });
      if (!['active', 'trialing'].includes(String(customer.status || '').toLowerCase())) return sendJSON(res, 403, { error: `Your Cadence subscription is not active, so ${label} cannot be connected. You can still disconnect.` });
      try {
        const out = await wearables.providerConnect('cadence', prov, wearables.cadenceOwner(customer.email), parsed.query.consent === '1');
        res.writeHead(302, { Location: out.authorizeUrl, 'Cache-Control': 'no-store' }); return res.end();
      } catch (e) { return sendJSON(res, e.status || 502, { error: e.message || `${label} connect did not finish. Please try again.` }); }
    }
    if (pathname === `/api/cadence/${prov}/callback` && req.method === 'GET'){   // via cadenceclub.coach/api/<prov>/callback bridge
      const outcome = await wearables.providerCallback('cadence', prov, parsed.query).catch(() => 'failed');
      const cadenceSite = String(process.env.CADENCE_SITE_URL || 'https://cadenceclub.coach').replace(/\/+$/, '');
      res.writeHead(302, { Location: `${cadenceSite}/dashboard.html?${prov}=${outcome}`, 'Cache-Control': 'no-store' }); return res.end();
    }
    if (pathname === `/api/${prov}/callback` && req.method === 'GET'){   // the club app's registered callback
      const outcome = await wearables.providerCallback('club', prov, parsed.query).catch(() => 'failed');
      res.writeHead(302, { Location: `/#${prov}=${outcome}`, 'Cache-Control': 'no-store' }); return res.end();
    }
  }
  if (pathname === '/api/garmin/callback' && req.method === 'GET'){   // the club Garmin app's registered callback
    const outcome = await wearables.garminCallback('club', parsed.query).catch(() => 'failed');
    res.writeHead(302, { Location: `/#garmin=${outcome}`, 'Cache-Control': 'no-store' }); return res.end();
  }
  if (pathname === '/api/oura/callback' && req.method === 'GET'){   // the club Oura app's exact whitelisted callback
    const outcome = await oura.callback(parsed.query).catch(() => 'failed');
    res.writeHead(302, { Location: `/#oura=${outcome}`, 'Cache-Control': 'no-store' }); return res.end();
  }
  if (pathname === '/api/strava/callback' && req.method === 'GET'){   // the club Strava app's exact whitelisted callback
    const outcome = await strava.callback(parsed.query).catch(() => 'failed');
    res.writeHead(302, { Location: `/#strava=${outcome}`, 'Cache-Control': 'no-store' }); return res.end();
  }
  if (pathname === '/api/strava/webhook' && req.method === 'GET'){   // Strava's one-time check when the push subscription is created
    const challenge = strava.webhookHandshake(parsed.query);
    if (!challenge) return sendJSON(res, 403, { error: 'That Strava check was not accepted.' });
    return sendJSON(res, 200, challenge);
  }
  if (pathname === '/api/strava/webhook' && req.method === 'POST'){   // a ride changed, or the member revoked the app on Strava
    let body = {}; try { body = JSON.parse(await readRawBody(req)); } catch (e) { /* not JSON: ignored */ }
    await strava.webhookEvent(body).catch(() => {});
    return sendJSON(res, 200, { ok: true });
  }
  if (pathname === '/api/zwiftlink/webhook' && req.method === 'POST'){   // from Zwift's servers; always answers fast
    let j = {}; try { j = JSON.parse(await readRawBody(req)); } catch (e) { /* not JSON: ignored below */ }
    const out = await zwiftLink.webhook(j, parsed.query.k).catch(() => ({ status: 500 }));
    if (out.status === 204) { res.writeHead(204); return res.end(); }
    return sendJSON(res, out.status, { ok: false });
  }

  if (pathname === '/api/public/rides' && req.method === 'GET'){   // upcoming social rides for the website: titles, dates, times and counts only
    if (!await publicOn()) return sendJSON(res, 404, { error: 'Not found' });
    if (!publicRidesCache || Date.now() - publicRidesCache.at > 60000) publicRidesCache = { at: Date.now(), data: { rides: require('../lib/publicrides').upcoming(await loadState(), new Date().toISOString().slice(0, 10)) } };
    return sendJSON(res, 200, publicRidesCache.data);
  }
  if (pathname === '/api/public/club' && req.method === 'GET'){
    if (!await publicOn()) return sendJSON(res, 404, { error: 'Not found' });
    // Anyone can ask for this page, so the answer is made at most once a minute per server instance.
    if (!publicCache || Date.now() - publicCache.at > 60000) publicCache = { at: Date.now(), data: await publicClub() };
    return sendJSON(res, 200, publicCache.data);
  }
  // The open race page (public/race.html): team results and the radio's words only; the same on/off switch as the club page, answered at most every 20 seconds.
  if (pathname === '/api/public/race' && req.method === 'GET'){
    if (!await publicOn()) return sendJSON(res, 404, { error: 'Not found' });
    if (!raceCache || Date.now() - raceCache.at > 20000) raceCache = { at: Date.now(), data: await controlRoom.publicRace() };
    res.setHeader('Access-Control-Allow-Origin', '*');   // so the club's WordPress site can show it (public/embed.js)
    return sendJSON(res, 200, raceCache.data);
  }
  // A certificate for one team, as a PDF download for staff.
  if (pathname === '/api/aiops/certificate.pdf' && req.method === 'GET'){
    requireRole(req, ['admin', 'mod']);
    const pdf = await aiops.certificatePdf(String(parsed.query.team || ''));
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="cryogen-team-certificate.pdf"', 'Cache-Control': 'no-store' }); return res.end(pdf);
  }
  // The monthly club report, as a PDF download for staff.
  if (pathname === '/api/aiops/report.pdf' && req.method === 'GET'){
    requireRole(req, ['admin', 'mod']);
    const pdf = await aiops.monthlyPdf(Date.now());
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="cryogen-club-report-${new Date().toISOString().slice(0, 7)}.pdf"`, 'Cache-Control': 'no-store' }); return res.end(pdf);
  }
  // The race-day board: the same on/off switch as the public club page, answered at most every 20 seconds per server instance (it is open on screens).
  if (pathname === '/api/public/live' && req.method === 'GET'){
    if (!await publicOn()) return sendJSON(res, 404, { error: 'Not found' });
    if (!liveBoardCache || Date.now() - liveBoardCache.at > 20000){
      const board = require('../lib/liveboard').publicLive(await live.events(syncReq()).catch(() => []), Date.now());
      let leaders = []; try { leaders = (publicCache && Date.now() - publicCache.at < 60000 ? publicCache.data : await publicClub()).podium || []; } catch (e) { /* the board still shows the races */ }
      liveBoardCache = { at: Date.now(), data: { ...board, leaders } };
    }
    return sendJSON(res, 200, liveBoardCache.data);
  }
  if (pathname === '/api/public/settings'){
    const role = requireRole(req, ['admin', 'mod']);
    if (req.method === 'POST'){ requireRole(req, ['admin']); const b = await readJSONBody(req); await redis([['SET', PUBLIC_KEY, JSON.stringify({ on: b.on === true })]]); publicCache = null; return sendJSON(res, 200, { on: b.on === true, canChange: true }); }
    return sendJSON(res, 200, { on: await publicOn(), canChange: role === 'admin' });
  }
  const calFeed = /^\/api\/cal\/([A-Za-z0-9_-]+)\.ics$/.exec(pathname);
  if (calFeed && req.method === 'GET'){
    const ics = await calendar.feed(calFeed[1]);
    res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="cryogen.ics"', 'Cache-Control': 'private, max-age=900', 'Content-Length': Buffer.byteLength(ics) });
    return res.end(ics);
  }
  const calRoute = calendar.routes[`${req.method} ${pathname}`];
  if (calRoute) return handleCalendar(calRoute, req, res);

  const chatRoute = chatChannels.routes[`${req.method} ${pathname}`];
  if (chatRoute) return handleSync(chatRoute, req, res);
  const waRoute = whatsapp.routes[`${req.method} ${pathname}`];
  if (waRoute) return handleSync(waRoute, req, res);
  const pathRoute = racePath.routes[`${req.method} ${pathname}`];
  if (pathRoute) return handleSync(pathRoute, req, res);
  const spotRoute = spotlight.routes[`${req.method} ${pathname}`];
  if (spotRoute) return handleSync(spotRoute, req, res);
  const needsRoute = needsYou[`${req.method} ${pathname}`];
  if (needsRoute) return handleSync(needsRoute, req, res);
  const syncRoute = sheetSync.routes[`${req.method} ${pathname}`];
  if (syncRoute) return handleSync(syncRoute, req, res);
  const profileRoute = profile.routes[`${req.method} ${pathname}`];
  if (profileRoute) return handleProfile(profileRoute, req, res);

  const commsRoute = comms.routes[`${req.method} ${pathname}`];
  if (commsRoute) return handleComms(commsRoute, req, res);

  // A studio picture: an unguessable address, so a social platform (or Zapier) can fetch it. Nothing else here is public.
  const imgMatch = /^\/api\/studio\/img\/([0-9a-f]{24})\.png$/.exec(pathname);
  if (imgMatch && req.method === 'GET'){
    const png = await studio.getImage(imgMatch[1]);
    if (!png) return sendJSON(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' }); return res.end(png);
  }
  if (pathname === '/api/ping' && req.method === 'GET'){   // for an uptime check: is the app up and is its database answering
    let last = null, failedRaw = null, running = null, resultRaw = null;
    try { [last, failedRaw, running, resultRaw] = await redis([['GET', CRON_LAST_KEY], ['GET', CRON_FAILED_KEY], ['GET', CRON_RUNNING_KEY], ['GET', 'cg:cron:lastresult']]); } catch (e) { return sendJSON(res, 503, { ok: false, redis: false }); }
    // The recorded result of the last scheduled tick, so the workflow and the uptime check can judge the tick by what it recorded
    // rather than by an HTTP response the hosting edge may have cut off (see handleCron).
    let failed = null;
    if (failedRaw){ try { const p = JSON.parse(failedRaw); failed = Array.isArray(p.failed) ? p.failed : null; } catch (e) { failed = null; } }
    let result = null;
    if (resultRaw){ try { result = JSON.parse(resultRaw); } catch (e) { result = null; } }
    return sendJSON(res, 200, { ok: true, redis: true, at: new Date().toISOString(), cron: { last, failed, running: running || null, result } });
  }
  // Unsubscribe links in emails: a page with two buttons (nothing happens on opening it, so a mail scanner cannot unsubscribe anyone), then the choice.
  if (pathname === '/api/mail/inbound' && req.method === 'POST'){
    let j = {}; try { j = JSON.parse(await readRawBody(req)); } catch (e) { /* empty */ }
    return sendJSON(res, 200, await aiops.inbound(req.headers['x-inbound-secret'] || parsed.query.s, j));
  }
  // Stripe tells the app about supporter subscriptions: the signature over the exact bytes is checked before anything is read.
  if (pathname === '/api/stripe/webhook' && req.method === 'POST'){
    try { return sendJSON(res, 200, await stripeSupport.webhook(await readRawBody(req), req.headers['stripe-signature'])); }
    catch (e){ return sendJSON(res, e.status || 400, { error: e.message }); }
  }
  // One-tap availability (from the email link): GET shows the buttons, POST records the answer.
  if (pathname === '/api/rsvp' && (req.method === 'GET' || req.method === 'POST')){
    const html = body => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" }); res.end(body); };
    if (req.method === 'GET') return html(await rsvp.show(String(parsed.query.t || ''), parsed.query.w));
    const form = new URLSearchParams(await readRawBody(req));
    return html(await rsvp.answer(form.get('t') || '', form.get('w'), form.get('a') || ''));
  }
  // The public join form (public/join.html) posts here: a request goes in a queue for staff; nothing is created.
  // The public event link (public/e.html): look at an event, and answer it with one tap (a member) or a name and an email (anyone).
  if (pathname === '/api/public/ride/ics' && req.method === 'GET') {   // "Add to my calendar" for a social ride: date and start time are UTC, so every calendar shows it in the viewer's own time
    const state = await loadState(), ride = state.rides.find(r => r.id === String(parsed.query.id || ''));
    if (!ride) return sendJSON(res, 404, { error: 'That ride is not there.' });
    const ics = rideIcs(ride); res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="ride.ics"', 'Content-Length': Buffer.byteLength(ics) }); return res.end(ics);
  }
  if (pathname === '/api/public/event/ics' && req.method === 'GET') { const ics = await customEvents.ics(parsed.query); res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="event.ics"', 'Content-Length': Buffer.byteLength(ics) }); return res.end(ics); }
  if (pathname === '/api/public/ride/skip' && req.method === 'POST') {   // one tap from the rider's own message: only a POST changes anything
    const b = await readJSONBody(req, 2000), sess = sessionFromRequest({ headers: { authorization: `Bearer ${String(b.t || '')}` } });
    if (!sess || sess.role !== 'ridelink') return sendJSON(res, 400, { error: 'This link has run out. Open the app to change your answer.' });
    await DATA_ROUTES['POST /api/rsvps/cancel'](asMember(sess.zwid, sess.name), { rideId: sess.id });
    return sendJSON(res, 200, { ok: true });
  }
  if (pathname === '/api/public/event' && req.method === 'GET') return sendJSON(res, 200, await customEvents.publicView(req, parsed.query));
  if (pathname === '/api/public/event/signin' && req.method === 'POST') return sendJSON(res, 200, await customEvents.signIn(await readJSONBody(req, 2000), clientIp(req)));
  if (pathname === '/api/public/event/code' && req.method === 'POST') return sendJSON(res, 200, await customEvents.verifyCode(await readJSONBody(req, 2000), clientIp(req)));
  if (pathname === '/api/public/event/claim' && req.method === 'POST') return sendJSON(res, 200, await customEvents.claim(await readJSONBody(req, 3000)));
  if (pathname === '/api/public/event/answer' && req.method === 'POST') return sendJSON(res, 200, await customEvents.publicAnswer(req, await readJSONBody(req, 3000), clientIp(req)));
  if (pathname === '/api/join/track' && req.method === 'GET') return sendJSON(res, 200, await join.trackOf(parseRequestUrl(req).query.code));
  if (pathname === '/api/join' && req.method === 'POST') return sendJSON(res, 200, await join.submit(await readJSONBody(req, 5000), clientIp(req)));
  if (pathname === '/api/mail/unsubscribe' && (req.method === 'GET' || req.method === 'POST')){
    const html = body => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" }); res.end(body); };
    if (req.method === 'GET') return html(mail.unsubscribePage(String(parsed.query.t || '')));
    const form = new URLSearchParams(await readRawBody(req));
    try { const out = await mail.unsubscribe(form.get('t') || parsed.query.t, form.get('scope')); return html(mail.donePage(out.scope)); }
    catch (e){ return html(mail.unsubscribePage('')); }
  }
  // An administrator registers the slash commands with Discord (a bulk overwrite of this application's global commands).
  if (pathname === '/api/discord/register-commands' && req.method === 'POST'){
    requireRole(req, ['admin']);
    const appId = process.env.DISCORD_CLIENT_ID, token = process.env.DISCORD_BOT_TOKEN;
    if (!appId || !token) throw new HttpError(409, 'Set DISCORD_CLIENT_ID and DISCORD_BOT_TOKEN first.');
    const r = await fetch(`https://discord.com/api/v10/applications/${encodeURIComponent(appId)}/commands`, { method: 'PUT', headers: { Authorization: `Bot ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'cryogen-club (club.cryogen.team, 1.0)' }, body: JSON.stringify(discordInteractions.COMMANDS), signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!r) throw new HttpError(502, 'Discord could not be reached.');
    if (!r.ok) throw new HttpError(502, `Discord refused the commands (${r.status}). Check the client ID and the bot token.`);
    return sendJSON(res, 200, { registered: discordInteractions.COMMANDS.length });
  }
  // The Yes / Can't buttons on a phone notification: the notification carries a signed 24-hour token for one question for one rider, so no sign-in is needed.
  if (pathname === '/api/push/reply' && req.method === 'POST'){
    const body = await readJSONBody(req), sess = sessionFromRequest({ headers: { authorization: `Bearer ${String(body.t || '')}` } });
    if (!sess || sess.role !== 'push-reply' || !sess.zwid) return sendJSON(res, 401, { error: 'That answer link has expired. Open the app to answer.' });
    const status = body.status === 'no' ? 'no' : body.status === 'yes' ? 'yes' : '';
    if (!status) return sendJSON(res, 400, { error: 'Choose yes or no.' });
    try { await answerAvailability(sess.zwid, sess.series, sess.id, status); } catch (e) { return sendJSON(res, e.status || 400, { error: e.message || 'Could not save that.' }); }
    return sendJSON(res, 200, { ok: true, status });
  }
  if (pathname === '/api/discord/interactions' && req.method === 'POST'){
    const out = await discordInteractions.handle(await readRawBody(req), req.headers);
    return sendJSON(res, out.status, out.body);
  }
  if (pathname === '/api/digest' && (req.method === 'GET' || req.method === 'POST')) {
    const role = requireRole(req, ['admin', 'mod']);
    if (req.method === 'POST') { requireRole(req, ['admin']); const body = await readJSONBody(req); await redis([['SET', DIGEST_KEYS.settings, JSON.stringify({ on: body.on === true })]]); return sendJSON(res, 200, { on: body.on === true, canChange: true }); }
    const [raw] = await redis([['GET', DIGEST_KEYS.settings]]);
    let on = false; try { on = !!(raw && JSON.parse(raw).on === true); } catch (e) { /* off */ }
    return sendJSON(res, 200, { on, canChange: role === 'admin' });
  }
  if (pathname === '/api/selfcheck' && req.method === 'POST'){ requireRole(req, ['admin']); return sendJSON(res, 200, await selfCheck()); }
  if (pathname === '/api/outbox/flush' && req.method === 'POST'){ requireRole(req, ['admin']); await flushOutbox(); const [left] = await redis([['HLEN', OUTBOX_KEY]]); return sendJSON(res, 200, { left }); }
  const challengesRoute = challenges.match(req.method, pathname);
  if (challengesRoute) return sendJSON(res, 200, await challengesRoute(req, req.method === 'POST' ? await readJSONBody(req) : undefined));
  if (pathname === '/api/plan/workout.zwo' && req.method === 'GET'){
    const file = await aiplans.downloadZwo(req, parsed.query.index);
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': `attachment; filename="${file.filename}"`, 'Cache-Control': 'no-store' });
    return res.end(file.content);
  }
  const trendRoute = rides.routes[`${req.method} ${pathname}`] || clubResults.routes[`${req.method} ${pathname}`] || rideOn.routes[`${req.method} ${pathname}`] || weekPush.routes[`${req.method} ${pathname}`] || zpTeam.routes[`${req.method} ${pathname}`] || discordRoles.routes[`${req.method} ${pathname}`] || trend.routes[`${req.method} ${pathname}`] || clubTheme.routes[`${req.method} ${pathname}`] || tableViews.routes[`${req.method} ${pathname}`] || feed.routes[`${req.method} ${pathname}`] || streams.routes[`${req.method} ${pathname}`] || avatars.routes[`${req.method} ${pathname}`] || fairplay.routes[`${req.method} ${pathname}`] || caselog.routes[`${req.method} ${pathname}`] || recap.routes[`${req.method} ${pathname}`] || badges.routes[`${req.method} ${pathname}`] || wrapped.routes[`${req.method} ${pathname}`] || cockpit.routes[`${req.method} ${pathname}`] || reach.routes[`${req.method} ${pathname}`] || zrlHelper.routes[`${req.method} ${pathname}`] || mail.routes[`${req.method} ${pathname}`] || clubstats.routes[`${req.method} ${pathname}`] || privacy.routes[`${req.method} ${pathname}`] || clientErrors.routes[`${req.method} ${pathname}`] || support.routes[`${req.method} ${pathname}`] || community.routes[`${req.method} ${pathname}`] || rideDay.routes[`${req.method} ${pathname}`] || finder.routes[`${req.method} ${pathname}`] || volunteerAreas.routes[`${req.method} ${pathname}`] || signupHub.routes[`${req.method} ${pathname}`] || shoutouts.routes[`${req.method} ${pathname}`] || zwiftLink.routes[`${req.method} ${pathname}`] || intervals.routes[`${req.method} ${pathname}`] || wearables.routes[`${req.method} ${pathname}`] || cadenceOura.routes[`${req.method} ${pathname}`] || cadenceApi.routes[`${req.method} ${pathname}`] || cadenceDaily.routes[`${req.method} ${pathname}`] || cadenceCustomers.routes[`${req.method} ${pathname}`] || cadenceNote.routes[`${req.method} ${pathname}`];
  if (trendRoute){ const out = await trendRoute(req, req.method === 'POST' ? await readJSONBody(req) : undefined, parseRequestUrl(req).query); if (audit.watched(req.method, pathname)) await audit.record({ who: (sessionFromRequest(req) || {}).staffName, role: roleFromRequest(req), method: req.method, path: pathname }).catch(() => {}); return sendJSON(res, 200, out); }
  // Investigation files and the coach take whole rides (up to six hours of one-second data), so their uploads may be larger than other requests.
  const bigRoute = customEvents.routes[`${req.method} ${pathname}`] || investigations.routes[`${req.method} ${pathname}`] || coach.routes[`${req.method} ${pathname}`] || adaptiveCoach.routes[`${req.method} ${pathname}`] || oura.routes[`${req.method} ${pathname}`] || strava.routes[`${req.method} ${pathname}`] || aiplans.routes[`${req.method} ${pathname}`] || aiStaff.routes[`${req.method} ${pathname}`] || aiops.routes[`${req.method} ${pathname}`] || join.routes[`${req.method} ${pathname}`] || progress.routes[`${req.method} ${pathname}`] || raceWeek.routes[`${req.method} ${pathname}`] || engagement.routes[`${req.method} ${pathname}`] || liveCheck.routes[`${req.method} ${pathname}`] || stripeSupport.routes[`${req.method} ${pathname}`] || audit.routes[`${req.method} ${pathname}`] || access.routes[`${req.method} ${pathname}`] || selfService.routes[`${req.method} ${pathname}`] || authsec.routes[`${req.method} ${pathname}`] || seasonPlan.routes[`${req.method} ${pathname}`] || wpSync.routes[`${req.method} ${pathname}`] || navUse.routes[`${req.method} ${pathname}`] || welcome.routes[`${req.method} ${pathname}`] || teamChange.routes[`${req.method} ${pathname}`] || healthDigest.routes[`${req.method} ${pathname}`] || offboard.routes[`${req.method} ${pathname}`] || siteFeed.routes[`${req.method} ${pathname}`] || wpProbe.routes[`${req.method} ${pathname}`] || launch.routes[`${req.method} ${pathname}`] || costs.routes[`${req.method} ${pathname}`] || autoResults.routes[`${req.method} ${pathname}`] || feedback.routes[`${req.method} ${pathname}`] || captainPage.routes[`${req.method} ${pathname}`] || controlRoom.routes[`${req.method} ${pathname}`] || studio.routes[`${req.method} ${pathname}`];
  if (bigRoute){ const out = await bigRoute(req, req.method === 'POST' ? await readJSONBody(req, ['/api/inv/file', '/api/coach/ride'].includes(pathname) ? 3000000 : 20000) : {}, parseRequestUrl(req).query); if (audit.watched(req.method, pathname)) await audit.record({ who: (sessionFromRequest(req) || {}).staffName, role: roleFromRequest(req), method: req.method, path: pathname }).catch(() => {}); return sendJSON(res, 200, out); }
  const noticeRoute = notices[`${req.method} ${pathname}`];
  if (noticeRoute) return sendJSON(res, 200, await noticeRoute(req, req.method === 'POST' ? await readJSONBody(req, 20000) : undefined, parseRequestUrl(req).query));
  const partnerRoute = partners.routes[`${req.method} ${pathname}`];
  if (partnerRoute) return sendJSON(res, 200, await partnerRoute(req, req.method === 'POST' ? await readJSONBody(req, 1000) : undefined));
  const mentorRoute = mentoring[`${req.method} ${pathname}`];
  if (mentorRoute) return sendJSON(res, 200, await mentorRoute(req, req.method === 'POST' ? await readJSONBody(req, 3000) : undefined));
  const slotRoute = slots[`${req.method} ${pathname}`];
  if (slotRoute) return sendJSON(res, 200, await slotRoute(req, req.method === 'POST' ? await readJSONBody(req, 3000) : undefined));
  const ideaRoute = rideIdeas[`${req.method} ${pathname}`];
  if (ideaRoute) return sendJSON(res, 200, await ideaRoute(req, req.method === 'POST' ? await readJSONBody(req, 5000) : undefined));
  const goalRoute = rideGoal[`${req.method} ${pathname}`];
  if (goalRoute) return sendJSON(res, 200, await goalRoute(req, req.method === 'POST' ? await readJSONBody(req, 2000) : undefined));
  const checkinRoute = rideCheckin[`${req.method} ${pathname}`];
  if (checkinRoute) return sendJSON(res, 200, await checkinRoute(req, req.method === 'POST' ? await readJSONBody(req, 2000) : undefined));
  const paceRoute = paceMatch[`${req.method} ${pathname}`];
  if (paceRoute) return sendJSON(res, 200, await paceRoute(req));
  const peopleRoute = people[`${req.method} ${pathname}`];
  if (typeof peopleRoute === 'function') return sendJSON(res, 200, await peopleRoute(req, req.method === 'POST' ? await readJSONBody(req, 5000) : undefined, parseRequestUrl(req).query));
  const recordsRoute = personalBest.routes[`${req.method} ${pathname}`];
  if (recordsRoute) return sendJSON(res, 200, await recordsRoute(req));
  const pollRoute = polls[`${req.method} ${pathname}`];
  if (pollRoute) return sendJSON(res, 200, await pollRoute(req, req.method === 'POST' ? await readJSONBody(req, 20000) : undefined, parseRequestUrl(req).query));
  const photoRoute = ridePhotos[`${req.method} ${pathname}`];
  if (photoRoute) return sendJSON(res, 200, await photoRoute(req, req.method === 'POST' ? await readJSONBody(req, 300000) : undefined, parseRequestUrl(req).query));
  const historyRoute = history.routes[`${req.method} ${pathname}`];
  if (historyRoute) return sendJSON(res, 200, await historyRoute(req));
  const stagingRoute = staging.routes[`${req.method} ${pathname}`];
  if (stagingRoute) return sendJSON(res, 200, await stagingRoute(req));
  const goliveRoute = golive.routes[`${req.method} ${pathname}`];
  if (goliveRoute) return sendJSON(res, 200, await goliveRoute(req));

  const lifecycleRoute = lifecycle.routes[`${req.method} ${pathname}`];
  if (lifecycleRoute) return sendJSON(res, 200, await lifecycleRoute(req));

  const projectionRoute = projection.routes[`${req.method} ${pathname}`];
  if (projectionRoute) return sendJSON(res, 200, await projectionRoute(req));

  const assistantRoute = assistant.routes[`${req.method} ${pathname}`];
  if (assistantRoute) return sendJSON(res, 200, await assistantRoute(req, req.method === 'POST' ? await readJSONBody(req) : {}));

  const pushRoute = push.routes[`${req.method} ${pathname}`];
  if (pushRoute) return sendJSON(res, 200, await pushRoute(req, req.method === 'POST' ? await readJSONBody(req) : {}));

  const staffRoute = staff.routes[`${req.method} ${pathname}`];
  if (staffRoute) return sendJSON(res, 200, await staffRoute(req, req.method === 'POST' ? await readJSONBody(req) : {}));

  const onboardRoute = onboarding.routes[`${req.method} ${pathname}`];
  if (onboardRoute) return sendJSON(res, 200, await onboardRoute(req));

  const liveRoute = live.routes[`${req.method} ${pathname}`];
  if (liveRoute) return sendJSON(res, 200, await liveRoute(req, req.method === 'POST' ? await readJSONBody(req) : {}, parseRequestUrl(req).query));

  const autoRoute = autoLog.routes[`${req.method} ${pathname}`];
  if (autoRoute) return sendJSON(res, 200, await autoRoute(req, req.method === 'POST' ? await readJSONBody(req) : {}));

  const weekRoute = week.routes[`${req.method} ${pathname}`];
  if (weekRoute) return sendJSON(res, 200, await weekRoute(req));

  const appOpenRoute = appOpen.routes[`${req.method} ${pathname}`];
  if (appOpenRoute) return sendJSON(res, 200, await appOpenRoute(req));

  const assocRoute = assoc.routes[`${req.method} ${pathname}`];
  if (assocRoute) return handleAssoc(assocRoute, req, res);

  const drsRoute = drs.routes[`${req.method} ${pathname}`];
  if (drsRoute) return handleDrs(drsRoute, req, res);

  const ladderRoute = ladder.routes[`${req.method} ${pathname}`];
  if (ladderRoute) return handleLadder(ladderRoute, req, res);

  const coverRoute = cover.routes[`${req.method} ${pathname}`];
  if (coverRoute) return handleCover(coverRoute, req, res);

  const backupRoute = backup.routes[`${req.method} ${pathname}`];
  if (backupRoute) return handleBackup(backupRoute, req, res);

  if (pathname === '/api/proxy'){
    // Only named sheet tabs are allowed, so the proxy can't be used to fetch arbitrary URLs.
    const endpoint = parsed.query.endpoint;
    if (!Object.prototype.hasOwnProperty.call(SHEET_TABS, endpoint)){
      return sendJSON(res, 400, { error: 'unknown endpoint', endpoint: endpoint || null });
    }
    return handleSheet(endpoint, res);
  }

  if (pathname.startsWith('/api/')) return sendJSON(res, 404, { error: 'Not found' });
  const crawl = crawlFile(pathname);
  if (crawl) { res.writeHead(200, { ...STATIC_HEADERS, 'Content-Type': crawl[0], 'Cache-Control': 'public, max-age=3600' }); return res.end(req.method === 'HEAD' ? undefined : crawl[1]); }
  serveStatic(req, res, pathname);
}

// An unexpected failure (not a refusal the app chose to make) is told to the admin channel, once an hour for the same place and message.
async function reportError(req, err){
  try {
    const where = `${req.method} ${String((parseRequestUrl(req).pathname) || '').replace(/[0-9a-f]{12,}|\d{6,}/gi, ':id').slice(0, 80)}`, what = String((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 200);
    const hour = new Date().toISOString().slice(0, 13), key = `${hour}:${where}:${what}`.slice(0, 250);
    const [claimed] = await redis([['HSETNX', 'cg:alerts:errors', key, new Date().toISOString()]]);
    if (claimed) await discord('admin', { content: `🧯 **Unexpected error in the dashboard**\n\`${discordEscape(where)}\`: ${discordEscape(what)}\nIt answered "internal error". Check the Vercel logs for the full details.` });
  } catch (e) { /* alerting must never make things worse */ }
}

function handler(req, res){
  const path = String(req.url || '').split('?')[0];
  if (req.method === 'GET' && path.startsWith('/api/') && !/^\/api\/(cron|health|login)/.test(path) && req.headers.authorization) {
    res._staleKey = require('crypto').createHash('sha256').update(req.url + '\n' + req.headers.authorization).digest('hex');
  }
  route(req, res).catch(err => {
    const saved = res._staleKey && [502, 503, 504].includes(err.status) && lastGood.get(res._staleKey);
    if (saved && !res.headersSent) return sendStale(res, saved);
    if (!err.status){ console.error(err); reportError(req, err); }
    if (res.headersSent) return res.end();
    sendJSON(res, err.status || 500, { error: err.status ? err.message : 'internal error' });
  });
}

// Vercel calls the exported handler; `npm start` runs a local server.
module.exports = handler;

if (require.main === module){
  http.createServer(handler).listen(PORT, () => console.log(`cryogen-proxy server listening on http://localhost:${PORT}`));
}
