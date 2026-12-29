'use strict';
// Test helpers: an in-process fake of everything the server talks to (Redis, WordPress,
// Google Sheets, Discord) plus a tiny HTTP client. No network and no packages are needed.
// Each test file runs in its own process (node --test), so env and module state are per file.

const http = require('http');
const crypto = require('crypto');

const BASE_ENV = {
  MAIL_PACE_MS: '0',
  ADMIN_PASSWORD: 'admin-pw',
  MOD_PASSWORD: 'mod-pw',
  OWNER_PASSWORD: 'owner-pw',
  KV_REST_API_URL: 'http://redis.test',
  KV_REST_API_TOKEN: 'redis-token',
  WP_API_URL: 'http://wp.test/api',
  WP_API_USER: 'wpuser',
  WP_API_APP_PASSWORD: 'wppass',
  WP_SSO_SECRET: 'sso-secret-for-tests',
  CRON_SECRET: 'cron-secret',
  DM_ALLOW_STAFF_LINKS: '1', DM_BATCH_LIMIT: '10', DM_PAUSE_MS: '0',   // the Discord fixtures are staff-made links; the default safeguards have their own tests
  DISCORD_WEBHOOK_PUBLIC: 'http://discord.test/public',
  DISCORD_WEBHOOK_ADMIN: 'http://discord.test/admin',
  RATE_LIMIT_WRITES_PER_MIN: '100000',   // ordinary tests post far more than a person would; the limit has its own test
  LOGIN_MAX_FAILS: '1000',
  REACH_SUMMARY_AUTO: '0',   // the monthly reach line goes to the admin channel, which would change post counts in tests; its own test turns it on
  WEEKLY_REPORT_AUTO: '0',   // the automatic Monday report posts to Discord, which would change counts in tests that run on a Monday; its own test turns it on
  LAUNCH_WEEKLY_AUTO: '0',   // the Monday fix list posts to Discord, which would change counts in tests that run on a Monday; its own test turns it on
  REDIS_CACHE_MS: '0',   // tests change the fake database directly, so the read cache is off; it has its own test
};

// The tests run on a pinned calendar day, so what they see never depends on the day they are run (Monday reports, the 1st of the month, month ends).
// The clock still moves forward in real time from that moment. TEST_CLOCK overrides the start (an ISO date and time, used by the nightly weekday
// matrix in CI); TEST_CLOCK=real turns the pin off.
const DEFAULT_TEST_CLOCK = '2026-11-04T10:00:00Z';   // a Wednesday, neither the 1st nor a month end
function pinClock() {
  const want = process.env.TEST_CLOCK || DEFAULT_TEST_CLOCK;
  if (want === 'real' || Date.__pinned) return;
  const start = Date.parse(want); if (Number.isNaN(start)) throw new Error(`TEST_CLOCK is not a date: ${want}`);
  const real = Date, began = real.now();
  class PinnedDate extends real {
    constructor(...a) { if (a.length) super(...a); else super(PinnedDate.now()); }
    static now() { return start + (real.now() - began); }
  }
  PinnedDate.__pinned = start;
  global.Date = PinnedDate;
}

// Must run before the server module is loaded: some settings are read at load time.
function setEnv(extra = {}) {
  pinClock();
  for (const k of ['SESSION_SECRET', 'REQUIRE_MEMBER_LOGIN', 'WP_SSO_LOGIN_URL', 'SITE_URL', 'VERCEL_ENV', 'VERCEL_GIT_COMMIT_SHA']) delete process.env[k];
  Object.assign(process.env, BASE_ENV);
  for (const [k, v] of Object.entries(extra)) {
    if (v === null) delete process.env[k]; // null = make sure it is unset
    else process.env[k] = v;
  }
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function defaultRiders() {
  return Array.from({ length: 5 }, (_, i) => ({
    riderId: 1000 + i,
    name: `Rider ${i}`,
    country: 'gb',
    zpCategory: ['A', 'B', 'C', 'D', 'B'][i],
    zpFTP: 250 + i * 10,
    age: 40, gender: 'm', height: 180, weight: 75, // must never reach the public
    power: { wkg1200: 3.5 },
    race: { current: { rating: 1000 + i * 100, mixed: { category: 'Ruby' } } },
    phenotype: { value: 'Sprinter' },
  }));
}

function defaultMembers() {
  const m = (id, zwift_id, name, status, tier) => ({ id, zwift_id, name, status, tier, offboard_discord: '0', offboard_fb: '0', offboard_zp: '0' });
  return [
    m(1, '1000', 'Rick DB', 'active', 'full'),
    m(2, '1001', 'Rider One', 'left', 'full'),
    m(3, '1002', 'Rider Two (old)', 'active', 'full'),
    m(4, '1002', 'Rider Two', 'active', 'full'), // duplicate: the last record wins
    m(5, 'TBD', 'No Id Yet', 'active', 'full'),  // placeholder: ignored
  ];
}

// gviz response for a sheet tab: { cols: ['A','B'], rows: [['x','y']] }
function gviz(tab) {
  const table = {
    cols: tab.cols.map(label => ({ id: label, label, type: 'string' })),
    rows: tab.rows.map(r => ({ c: r.map(v => ({ v })) })),
  };
  return `/*O_o*/\ngoogle.visualization.Query.setResponse(${JSON.stringify({ table })});`;
}

function createWorld(overrides = {}) {
  return {
    db: {},                   // fake Redis: key -> string | { field: string }
    redisCalls: 0,
    clubCalls: 0,
    clubMode: 'ok',           // 'ok' | '429'
    riders: defaultRiders(),
    members: defaultMembers(),
    membersFail: 0,       // GET /members answers 500 this many times, then works again
    memberRequests: [],       // { url, headers } of GET /members
    patches: [],              // { id, body } of PATCH /members/:id
    patchStatus: 200,
    patchMessage: null,
    patchApply: (rec, body) => Object.assign(rec, body), // what the "plugin" really saves
    patchEcho: ['tier'],      // fields the plugin echoes back, as the real one does for tier
    staleMembers: null,       // if set, GET /members returns this instead of the live list
    sheet: { first: 'TEAM LIST', tabs: { 'TEAM LIST': { cols: ['Name', 'Zwift ID'], rows: [['Alice', '1']] } }, html: false },
    discord: [],              // { channel, body }
    zr: { status: 200, body: {} },   // what zwiftracing.app answers
    ...overrides,
  };
}

function redisRun(db, [cmd, key, ...a]) {
  const hash = k => (db[k] = db[k] || {});
  switch (String(cmd).toUpperCase()) {
    case 'GET': return db[key] ?? null;
    case 'SET': if (a.includes('NX') && key in db) return null; db[key] = a[0]; return 'OK';
    case 'DEL': { let n = 0; for (const k of [key, ...a]) if (k in db) { delete db[k]; n++; } return n; }
    case 'INCR': db[key] = (Number(db[key]) || 0) + 1; return db[key];
    case 'INCRBY': db[key] = (Number(db[key]) || 0) + Number(a[0]); return db[key];
    case 'EXPIRE': return key in db ? 1 : 0;
    case 'HGET': return (db[key] || {})[a[0]] ?? null;
    case 'HGETALL': return Object.entries(db[key] || {}).flat();
    case 'EXISTS': return key in db ? 1 : 0;
    case 'DBSIZE': return Object.keys(db).length;
    case 'SCAN': { const m = (a[0] === 'MATCH' ? a[1] : '*').replace(/\*$/, ''); return ['0', Object.keys(db).filter(k => k.startsWith(m))]; }   // the whole list in one go; the cursor is always 0
    case 'PTTL': return (db.__ttl && db.__ttl[key]) || -1;
    case 'PEXPIRE': (db.__ttl = db.__ttl || {})[key] = Number(a[0]); return 1;
    case 'RPUSH': { const l = (db[key] = db[key] || []); for (const v of a) l.push(v); return l.length; }
    case 'TYPE': { const v = db[key]; return v === undefined || v === null ? 'none' : Array.isArray(v) ? 'list' : typeof v === 'object' ? 'hash' : 'string'; }
    case 'HKEYS': return Object.keys(db[key] || {});
    case 'HLEN': return Object.keys(db[key] || {}).length;
    case 'HSET': { let n = 0; for (let i = 0; i < a.length; i += 2) { hash(key)[a[i]] = a[i + 1]; n++; } return n; }   // like Redis, several field/value pairs in one command
    case 'HINCRBY': { const h = hash(key); h[a[0]] = String((Number(h[a[0]]) || 0) + Number(a[1])); return Number(h[a[0]]); }
    case 'HSETNX': if (a[0] in hash(key)) return 0; hash(key)[a[0]] = a[1]; return 1;
    case 'HDEL': { let n = 0; for (const f of a) if (f in hash(key)) { delete db[key][f]; n++; } return n; }
    case 'SADD': { const s = hash(key); let n = 0; for (const v of a) if (!(v in s)) { s[v] = '1'; n++; } return n; }
    case 'SREM': { const s = db[key] || {}; let n = 0; for (const v of a) if (v in s) { delete s[v]; n++; } return n; }
    case 'SMEMBERS': return Object.keys(db[key] || {});
    case 'SISMEMBER': return (db[key] || {})[a[0]] !== undefined ? 1 : 0;
    case 'SCARD': return Object.keys(db[key] || {}).length;
    case 'LPUSH': { const l = (db[key] = db[key] || []); for (const v of a) l.unshift(v); return l.length; }
    case 'LTRIM': { const l = db[key] || []; const to = Number(a[1]); db[key] = l.slice(Number(a[0]), to < 0 ? l.length + to + 1 : to + 1); return 'OK'; }
    case 'LRANGE': { const l = db[key] || []; const to = Number(a[1]); return l.slice(Number(a[0]), to < 0 ? l.length + to + 1 : to + 1); }
    case 'LSET': { const l = db[key] || []; l[Number(a[0])] = a[1]; return 'OK'; }
    default: throw new Error(`unsupported redis command ${cmd}`);
  }
}

function handleWp(world, u, opts) {
  const path = u.pathname.replace('/api', '');
  const authed = Boolean(opts.headers && (opts.headers.Authorization || opts.headers.authorization));
  const method = (opts.method || 'GET').toUpperCase();
  if (/^\/zwift\/public\/clubs\/\d+\/0$/.test(path)) {
    world.clubCalls++;
    if (world.clubMode === '429') return json({ message: 'Too many requests' }, 429);
    return json({ riders: world.riders });
  }
  if (path === '/members' && method === 'GET') {
    world.memberRequests.push({ url: u.href, headers: opts.headers || {} });
    if (!authed) return json({ code: 'rest_forbidden' }, 401);
    if (world.membersFail > 0) { world.membersFail--; return json({ code: 'rest_failed' }, 500); }
    return json(world.staleMembers || world.members);
  }
  const decision = /^\/new-members\/(\d+)\/decision$/.exec(path);   // a staff decision on a waiting sign-up: world.decisions records it; world.decisionReply / decisionStatus set the answer
  if (decision && method === 'POST') {
    if (!authed) return json({ code: 'rest_forbidden' }, 401);
    (world.decisions = world.decisions || []).push({ uid: decision[1], body: JSON.parse(opts.body) });
    return json(world.decisionReply || { ok: true, message: 'Approved.' }, world.decisionStatus || 200);
  }
  const patch = /^\/members\/(\d+)$/.exec(path);
  if (patch && method === 'PATCH') {
    if (!authed) return json({ code: 'rest_forbidden' }, 401);
    const body = JSON.parse(opts.body);
    world.patches.push({ id: patch[1], body });
    if (world.patchStatus !== 200) return json({ code: 'rest_forbidden', message: world.patchMessage || 'nope' }, world.patchStatus);
    const rec = world.members.find(x => String(x.id) === patch[1]);
    if (!rec) return json({ message: 'Member not found' }, 404);
    world.patchApply(rec, body);
    const echo = {};
    for (const k of world.patchEcho) if (k in body) echo[k] = body[k];
    return json({ ok: true, id: rec.id, ...echo });
  }
  return json({ message: `no stub for ${method} ${path}` }, 404);
}

function handleSheet(world, u, opts = {}) {
  const name = u.searchParams.get('sheet');
  (world.sheetReads = world.sheetReads || []).push({ sheet: (/\/d\/([^/]+)/.exec(u.pathname) || [])[1] || '', tab: name });
  if (world.sheet.fail) return Promise.reject(new TypeError('fetch failed'));
  if (world.sheet.hang && opts.signal) { // never answers; ends only when the caller's timeout aborts the request
    return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(opts.signal.reason)));
  }
  if (world.sheet.html) return new Response('<html>Sign in</html>', { status: 200 });
  // Like Google: an unknown tab name silently returns the first tab.
  const tab = world.sheet.tabs[name] || world.sheet.tabs[world.sheet.first];
  return new Response(gviz(tab), { status: 200 });
}

function installFetch(world) {
  const real = global.fetch;
  global.fetch = async (input, opts = {}) => {
    const u = new URL(typeof input === 'string' ? input : input.url);
    if (u.host === 'redis.test') {
      world.redisCalls++;
      if (world.redisDown) return json({ error: 'ERR max requests limit exceeded' }, 500);   // lets a test simulate the storage plan running out
      if ((opts.headers || {}).Authorization !== `Bearer ${BASE_ENV.KV_REST_API_TOKEN}`) return json({ error: 'unauthorized' }, 401);
      const cmds = JSON.parse(opts.body); world.redisCommands = (world.redisCommands || 0) + cmds.length; world.redisRequests = (world.redisRequests || 0) + 1;   // counted so a test can hold a flow to a budget
      const out = cmds.map(c => { try { return { result: redisRun(world.db, c) }; } catch (e) { return { error: e.message }; } });
      return json(out);
    }
    if (u.host === 'wp.test' && u.pathname === '/wp-json/cryogen/v1/user-emails') return world.wpCustomUsers ? json(world.wpCustomUsers) : json({ code: 'rest_no_route' }, 404);   // the site-owned fallback endpoint
    if (u.host === 'wp.test' && u.pathname === '/wp-json/wp/v2/users') {   // the WordPress user list (with emails): world.wpUsers; world.wpUsersStatus makes it refuse
      if (world.wpUsersStatus) return json({ code: 'rest_forbidden' }, world.wpUsersStatus);
      const per = Number(u.searchParams.get('per_page') || 10), pg = Number(u.searchParams.get('page') || 1), all = world.wpUsers || [];
      return pg > 1 && (pg - 1) * per >= all.length ? json({ code: 'rest_post_invalid_page_number' }, 400) : json(all.slice((pg - 1) * per, pg * per));
    }
    if (u.host === 'api.mail.hostinger.com') {   // Hostinger Mail API: world.mails collects what was sent; world.mailFail is an HTTP status to answer instead; world.mailFailFor is a set of addresses refused with 422
      const m = /^\/api\/v1\/mailboxes\/([^/]+)\/send$/.exec(u.pathname), body = JSON.parse(opts.body || '{}');
      if (!m || (opts.headers || {}).Authorization !== 'Bearer mail-token') return json({ message: 'unauthorized' }, 401);
      if (world.mailFail) return json({ message: 'service trouble' }, world.mailFail);
      if (world.mailFailFor && world.mailFailFor.has((body.to || [])[0])) return json({ message: 'invalid recipient' }, 422);
      (world.mails = world.mails || []).push({ mailbox: m[1], ...body }); return json({ ok: true }, 202);
    }
    if (u.host === 'wp.test' && u.pathname === '/wp-json/wp/v2/users/me') return world.wpNoPosts ? json({ name: 'API user', capabilities: { read: true } }) : json({ name: 'API user', capabilities: { edit_posts: true, publish_posts: true } });
    if (u.host === 'wp.test' && u.pathname === '/wp-json/wp/v2/posts') { (world.wpPosts = world.wpPosts || []).push({ body: JSON.parse(opts.body), auth: (opts.headers || {}).Authorization }); return world.wpFail ? json({ message: 'Sorry, you are not allowed to publish posts.' }, 403) : json({ id: 7, link: 'https://cryogen.team/?p=7' }, 201); }   // publishing to the website
    if (u.host === 'api.telegram.org') { (world.telegram = world.telegram || []).push({ path: u.pathname, body: JSON.parse(opts.body) }); return world.telegramFail ? json({ ok: false, description: 'chat not found' }, 400) : json({ ok: true }); }
    if (u.host === 'bsky.social') { if (u.pathname.endsWith('createSession')) return world.bskyFail ? json({ message: 'Invalid identifier or password' }, 401) : json({ did: 'did:plc:club', accessJwt: 'jwt' }); (world.bsky = world.bsky || []).push({ path: u.pathname, auth: (opts.headers || {}).authorization, body: JSON.parse(opts.body) }); return json({ uri: 'at://did:plc:club/app.bsky.feed.post/3kpost' }); }
    if (u.host === 'wp.test') return handleWp(world, u, opts);
    if (u.host === 'docs.google.com') return handleSheet(world, u, opts);
    if (u.host === 'zwiftracing.app' || u.host === 'api.zwiftracing.app') {   // the ZwiftRacing.app organizer API: world.zr = { status, body, seen: [] }
      (world.zr.seen = world.zr.seen || []).push({ path: u.pathname, auth: (opts.headers || {}).Authorization });
      (world.zr.calls = world.zr.calls || []).push({ method: (opts.method || 'GET').toUpperCase(), path: u.pathname, body: opts.body ? JSON.parse(opts.body) : null });
      const special = (world.zr.byPath || {})[`${(opts.method || 'GET').toUpperCase()} ${u.pathname}`];   // an answer for one method and path
      if (special) return json(special.body ?? {}, special.status || 200);
      if (typeof world.zr.body === 'string') return new Response(world.zr.body, { status: world.zr.status || 200, headers: { 'Content-Type': 'text/html' } });
      return json(world.zr.body ?? {}, world.zr.status || 200);
    }
    if (u.host === 'push.test') {   // a browser's push service: world.pushes collects { path, headers, body (Buffer) }; world.pushStatus answers (201 by default, 410 for a gone device)
      (world.pushes = world.pushes || []).push({ path: u.pathname, headers: opts.headers || {}, body: Buffer.from(opts.body) });
      return new Response('', { status: (world.pushStatus || {})[u.pathname] || 201 });
    }
    if (u.host === 'api.anthropic.com') {   // the model behind the staff assistant: world.anthropic = { reply: <text the model answers>, status, seen: [] }
      const a = world.anthropic = world.anthropic || { reply: '{"reply":"","actions":[]}', status: 200, seen: [] };
      a.seen.push({ key: (opts.headers || {})['x-api-key'], body: JSON.parse(opts.body) });
      return json(a.status === 200 ? { content: [{ type: 'text', text: a.reply }], ...(a.usage ? { usage: a.usage } : {}) } : { error: { message: 'model error' } }, a.status);
    }
    if (u.host === 'hooks.test') {   // an outbound webhook (Zapier, Make): world.hooks collects what was sent; world.hookFail makes it answer 500
      (world.hooks = world.hooks || []).push({ path: u.pathname, body: JSON.parse(opts.body) });
      return world.hookFail ? json({}, 500) : json({ ok: true });
    }
    if (u.host === 'cal.test') return new Response(world.ical || '', { status: world.icalStatus || 200 });   // an iCal feed
    if (u.host === 'oauth2.googleapis.com') {   // a service account signing in: world.gs.tokenCalls counts them, world.gs.tokenFail answers 400
      const gs = world.gs = world.gs || { sheets: {}, calls: [], tokenCalls: 0 };
      gs.tokenCalls++;
      if (gs.tokenFail) return json({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }, 400);
      return json({ access_token: 'gs-token', expires_in: 3600 });
    }
    if (u.host === 'sheets.googleapis.com') {   // the Sheets API: world.gs.sheets[<id>] = { tabs: { <title>: rows[][] } }; a sheet not listed answers 404, one with `locked` answers 403
      const gs = world.gs = world.gs || { sheets: {}, calls: [], tokenCalls: 0 };
      if ((opts.headers || {}).Authorization !== 'Bearer gs-token') return json({ error: { message: 'unauthenticated' } }, 401);
      const m = /^\/v4\/spreadsheets\/([^/:]+)(.*)$/.exec(u.pathname);
      const sheet = m && gs.sheets[decodeURIComponent(m[1])];
      gs.calls.push({ method: opts.method || 'GET', path: u.pathname + u.search });
      if (!sheet) return json({ error: { message: 'not found' } }, 404);
      if (sheet.locked) return json({ error: { message: 'The caller does not have permission' } }, 403);
      const rest = decodeURIComponent(m[2]);
      if (!rest) return json({ sheets: Object.keys(sheet.tabs).map(title => ({ properties: { title } })) });
      if (rest === ':batchUpdate') { for (const r of JSON.parse(opts.body).requests) if (r.addSheet) sheet.tabs[r.addSheet.properties.title] = []; return json({}); }
      const t = /^\/values\/'((?:[^']|'')*)'!(.*?)(:clear)?$/.exec(rest);
      if (t) {
        const title = t[1].replace(/''/g, "'");
        if (!(title in sheet.tabs)) return json({ error: { message: 'Unable to parse range' } }, 400);
        if (t[3]) { sheet.tabs[title] = []; return json({}); }
        if ((opts.method || 'GET') === 'GET') return json({ values: (sheet.tabs[title] || []).map(r => r.map(String)) });   // reading a tab back
        const body = JSON.parse(opts.body); sheet.tabs[title] = body.values;
        return json({ updatedCells: body.values.reduce((n, r) => n + r.length, 0) });
      }
      return json({ error: { message: 'no stub' } }, 404);
    }
    if (u.host === 'discord.com') {   // the Discord bot API: world.dms collects direct messages; world.dmFail is a set of user ids whose DMs are closed
      const m = /\/channels\/dm-(\d+)\/messages$/.exec(u.pathname);
      if (/\/guilds\/\d+\/members$/.test(u.pathname)) {   // the server's member list: world.guildMembers (world.guildDenied answers 403, as when the Server Members Intent is off; world.guildUnauthorised answers 401, as when the bot token is wrong)
        (world.guildAuthHeaders = world.guildAuthHeaders || []).push((opts.headers || {}).Authorization);
        if (world.guildUnauthorised) return json({ code: 50001 }, 401);
        if (world.guildDenied) return json({ code: 50001 }, 403);
        const after = u.searchParams.get('after') || '0', all = world.guildMembers || [];
        const start = after === '0' ? 0 : all.findIndex(m => m.user.id === after) + 1;
        return json(all.slice(start, start + Number(u.searchParams.get('limit') || 1000)));
      }
      const role = /\/guilds\/\d+\/members\/(\d+)\/roles\/(\d+)$/.exec(u.pathname);   // adding or removing one role: world.roleCalls records them; world.roleDenied answers 403
      if (role) { if (world.roleDenied) return json({ code: 50013 }, 403); (world.roleCalls = world.roleCalls || []).push([opts.method, role[1], role[2]]); const gm = (world.guildMembers || []).find(x => x.user.id === role[1]); if (gm) { gm.roles = (gm.roles || []).filter(r => r !== role[2]); if (opts.method === 'PUT') gm.roles.push(role[2]); } return new Response(null, { status: 204 }); }
      if (u.pathname.endsWith('/oauth2/token')) { (world.oauthCalls = world.oauthCalls || []).push(String(opts.body)); return world.oauthFail ? json({ error: 'invalid_grant' }, 400) : json({ access_token: 'user-token' }); }   // "Sign in with Discord"
      if (/^\/api\/v10\/applications\/[^/]+\/commands$/.test(u.pathname) && opts.method === 'PUT') { if (world.commandsRefused) return json({ message: '401: Unauthorized' }, 401); world.slashCommands = JSON.parse(opts.body); return json(world.slashCommands); }   // registering slash commands
      if (u.pathname === '/api/v10/users/@me' && /^Bot /.test((opts.headers || {}).Authorization || '')) return world.botBad ? json({}, 401) : json({ id: 'bot' });
      if (u.pathname === '/api/v10/users/@me') return (opts.headers || {}).Authorization === 'Bearer user-token' && world.oauthUser ? json(world.oauthUser) : json({}, 401);
      if (u.pathname.endsWith('/users/@me/channels')) { const id = JSON.parse(opts.body).recipient_id; return json(world.dmFail && world.dmFail.has(id) ? { code: 50007 } : { id: `dm-${id}` }, world.dmFail && world.dmFail.has(id) ? 403 : 200); }
      const hookm = /^\/api\/v10\/webhooks\/([^/]+)\/([^/]+)(\/messages\/@original)?$/.exec(u.pathname);   // a follow-up to a button tap: world.followups
      if (hookm) { (world.followups = world.followups || []).push({ edit: !!hookm[3], body: JSON.parse(opts.body) }); return json({ id: 'msg' }); }
      const chan = /\/channels\/(\d+)\/messages$/.exec(u.pathname);   // a message the bot posts in a server channel: world.channelPosts (world.channelFail makes Discord refuse)
      if (chan) { if (world.channelFail) return json({ code: 50013 }, 403); (world.channelPosts = world.channelPosts || []).push({ channel: chan[1], body: JSON.parse(opts.body) }); return json({ id: 'msg' }); }
      if (m) { (world.dms = world.dms || []).push({ userId: m[1], body: JSON.parse(opts.body), auth: (opts.headers || {}).Authorization }); return json({ id: 'msg' }); }
      return json({}, 404);
    }
    if (u.host === 'discord.test') {
      if (world.discordFail > 0) { world.discordFail--; return new Response(JSON.stringify({ retry_after: 0.01 }), { status: world.discordFailStatus || 500 }); }   // Discord having a bad moment
      world.discord.push({ channel: u.pathname.slice(1), body: JSON.parse(opts.body) });
      return new Response(null, { status: 204 }); // Discord answers 204 with no body
    }
    if (u.host.endsWith('wtrl.racing')) return json({}, 404);   // never the real WTRL from a test
    return real(input, opts);
  };
  return () => { global.fetch = real; };
}

// Loads a fresh copy of the server (a "new serverless instance") and serves it on a free port.
async function startApp(world, { host = 'localhost', port = 0 } = {}) {
  const restore = installFetch(world);
  const file = require.resolve('../api/server.js');
  delete require.cache[file];
  const handler = require(file);
  const server = http.createServer(handler);
  await new Promise(r => server.listen(port, host, r));
  const base = `http://${host}:${server.address().port}`;
  let closed = false;

  const app = {
    base,
    world,
    // Returns { status, body (parsed JSON or text), location }.
    async call(method, path, { token, body, headers = {} } = {}) {
      const h = { ...headers };
      if (token) h.Authorization = `Bearer ${token}`;
      if (body !== undefined) h['Content-Type'] = 'application/json';
      const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
      const raw = await res.text();
      let parsed = raw;
      try { parsed = JSON.parse(raw); } catch (e) { /* not JSON */ }
      return { status: res.status, body: parsed, location: res.headers.get('location'), headers: Object.fromEntries(res.headers) };
    },
    get: (path, opts) => app.call('GET', path, opts),
    post: (path, body, opts = {}) => app.call('POST', path, { ...opts, body: body === undefined ? {} : body }),
    async login(role) {
      const r = await app.post('/api/login', { role, password: role === 'admin' ? BASE_ENV.ADMIN_PASSWORD : role === 'owner' ? BASE_ENV.OWNER_PASSWORD : BASE_ENV.MOD_PASSWORD });
      return r.body.token;
    },
    // Signs a rider in through the cryogen.team hand-off and returns their member session token.
    // Signs a rider in through the cryogen.team hand-off. Test riders are full members: unless `associate` is set, a member record is added
    // for a Zwift ID the roster does not know, so they are not mistaken for an associate (someone not yet in the club).
    async memberSession(zwid, { name = 'WP Name', nonce, associate = false } = {}) {
      const known = world.riders.some(r => String(r.riderId) === String(zwid)) || (world.members || []).some(m => String(m.zwift_id) === String(zwid));
      if (!associate && !known) world.members.push({ id: 9000 + world.members.length, zwift_id: String(zwid), name, status: 'active', tier: 'full', offboard_discord: '0', offboard_fb: '0', offboard_zp: '0', testRecord: true });
      const r = await app.get(`/api/auth/wp?t=${ssoToken({ zwid, name, nonce })}`);
      const m = /#sso=(.+)$/.exec(r.location || '');
      if (!m) throw new Error(`sign-in failed: ${r.location}`);
      return m[1];
    },
    async close() {
      if (closed) return; // safe to call twice, e.g. from a cleanup hook after a test already closed it
      closed = true;
      await new Promise(r => server.close(r));
      restore();
    },
  };
  return app;
}

let nonceCounter = 0;
function ssoToken({ zwid, name = 'WP Name', nonce, expiresInMs = 5 * 60 * 1000, secret = BASE_ENV.WP_SSO_SECRET }) {
  const payload = Buffer.from(JSON.stringify({
    zwid, name, n: nonce || `nonce-${Date.now()}-${++nonceCounter}-abcdef`, exp: Date.now() + expiresInMs,
  })).toString('base64url');
  return `${payload}.${crypto.createHmac('sha256', secret).update(payload).digest('base64url')}`;
}

// A staff-style token signed like the server does, for crafting expired or forged ones.
function signedToken(claims, secret) {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${payload}.${crypto.createHmac('sha256', secret).update(payload).digest('base64url')}`;
}
function defaultSessionSecret() {
  return crypto.createHash('sha256').update(`cg-session|${process.env.ADMIN_PASSWORD || ''}|${process.env.MOD_PASSWORD || ''}`).digest('hex');
}

// yyyy-mm-dd, offset days from today (UTC)
function ymd(offsetDays = 0) {
  return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
}

module.exports = { redisRun, setEnv, createWorld, startApp, ssoToken, signedToken, defaultSessionSecret, ymd, BASE_ENV, gviz };
