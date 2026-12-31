'use strict';
// Optional Strava connection for a signed-in member's own page.
//
// Strava removed club activities, club members and club admins on 1 September
// 2026. This does not try to rebuild them. A member connects their own account.
// The app then shows that member their latest activities, the climbs they have
// starred and their own personal record on each, and checks whether their
// account belongs to the CRYO-GEN club. Segment leaderboards and other riders
// are not requested. Nothing is stored, and no route returns one member's
// rides or records to anyone else.
//
// Off until STRAVA_CLIENT_ID and STRAVA_CLIENT_SECRET are set. Register this
// redirect URL on the Strava application:
//   https://club.cryogen.team/api/strava/callback
// Scope requested: read, read_all, activity:read_all. activity:read leaves out
// rides whose visibility is Only You, which is why a connected card can be empty.
// read_all is what Strava requires before it returns that athlete's own segment
// record. Nothing private is shown to anyone else, and start coordinates are dropped.
// A 429 is not retried: Strava counts that request against the daily limit.
// The app waits, then doubles the wait (15s, 30s, 60s, … up to 15 minutes)
// and serves the last saved card while the wait lasts. The wait is shared by
// every member, because Strava's limit is per application.
const crypto = require('crypto');

const REDIRECT_URI = 'https://club.cryogen.team/api/strava/callback';
const WEBHOOK_URI = 'https://club.cryogen.team/api/strava/webhook';
const SCOPE = 'read,read_all,activity:read_all';
const AUTHORIZE_URL = 'https://www.strava.com/oauth/authorize';
const TOKEN_URL = 'https://www.strava.com/oauth/token';
const DEAUTHORIZE_URL = 'https://www.strava.com/oauth/deauthorize';
const API_BASE = 'https://www.strava.com/api/v3';
const DEFAULT_CLUB_ID = 472078;
const USER_AGENT = 'CRYO-GEN/1.0 (+https://club.cryogen.team)';
const CONSENT_VERSION = 'club-strava-v3';
const CONSENT_TEXT = 'I agree to connect my own Strava account so this app can show my recent activities, including ones set to Only You, and my personal records on climbs I have starred, to me only, ' +
  'and check whether I belong to the CRYO-GEN Strava club. Other riders and public leaderboards are not loaded. ' +
  'I can disconnect at any time, which deletes the stored tokens.';
const NOT_CONFIGURED = 'Strava is not configured yet. A club admin needs to create a Strava API application and set ' +
  'STRAVA_CLIENT_ID and STRAVA_CLIENT_SECRET in hPanel, with redirect URL ' + REDIRECT_URI + '. Nothing is connected.';

module.exports = function createStrava({ redis, HttpError, memberFromRequest, signState, readState,
  fetchImpl = (...a) => fetch(...a), env = process.env, now = () => Date.now(), notify = null }) {
  const STORE = 'cg:me:strava';
  const ATHLETES = 'cg:me:strava:athlete';
  const NOTICES = 'cg:me:strava:notice';
  const PUSH_KEY = 'cg:me:strava:push';
  const pendingKey = nonce => `cg:me:strava:oauth:${nonce}`;
  const usedKey = nonce => `cg:me:strava:oauth-used:${nonce}`;
  const clean = v => String(v || '').trim();
  const clubId = () => {
    const n = Number(env.STRAVA_CLUB_ID || DEFAULT_CLUB_ID);
    return Number.isInteger(n) && n > 0 ? n : DEFAULT_CLUB_ID;
  };
  const cfg = () => ({ id: clean(env.STRAVA_CLIENT_ID), secret: clean(env.STRAVA_CLIENT_SECRET) });
  let cachedKey;
  const encKey = () => {
    if (cachedKey !== undefined) return cachedKey;
    const s = env.AUTH_ENC_KEY || env.ADMIN_PASSWORD || '';
    cachedKey = s ? crypto.scryptSync(s, 'club-strava', 32, { N: 16384, r: 8, p: 1 }) : null;
    return cachedKey;
  };
  const athleteCap = () => {
    const n = Number(env.STRAVA_ATHLETE_CAP || 10);
    return Number.isInteger(n) && n > 0 && n < 100000 ? n : 10;
  };
  async function slots() {
    let used = 0;
    try { const [n] = await redis([['HLEN', STORE]]); used = Number(n) || 0; } catch (e) { used = 0; }
    const cap = athleteCap();
    return { used, cap, full: used >= cap };
  }
  const configured = () => { const c = cfg(); return !!(c.id && c.secret && encKey()); };
  function seal(obj) {
    const key = encKey(); if (!key) throw new HttpError(503, 'Secure storage is not configured yet, so Strava cannot be connected.');
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const d = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.');
  }
  function open(s) {
    try {
      const key = encKey(); if (!key) return null;
      const [iv, tag, d] = String(s).split('.').map(x => Buffer.from(x, 'base64'));
      const c = crypto.createDecipheriv('aes-256-gcm', key, iv); c.setAuthTag(tag);
      return JSON.parse(Buffer.concat([c.update(d), c.final()]).toString('utf8'));
    } catch (e) { return null; }
  }

  const need = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  const cache = new Map();
  const BACKOFF_KEY = 'cg:me:strava:backoff';
  const BACKOFF_BASE_MS = 15 * 1000;
  const BACKOFF_MAX_MS = 15 * 60 * 1000;
  let penalty = { until: 0, step: 0 };
  let penaltyChain = Promise.resolve();
  const retryAfterSeconds = headers => {
    if (!headers) return 0;
    const raw = typeof headers.get === 'function' ? headers.get('retry-after') : headers['retry-after'];
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const waitMs = (step, retryAfterSec) => {
    const exp = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * (2 ** Math.max(0, step)));
    const hinted = retryAfterSec > 0 ? Math.min(BACKOFF_MAX_MS, retryAfterSec * 1000) : 0;
    return Math.max(exp, hinted);
  };
  async function blockedFor() {
    if (penalty.until > now()) return penalty.until - now();
    let raw = null;
    try { [raw] = await redis([['GET', BACKOFF_KEY]]); } catch (e) { raw = null; }
    if (!raw) return 0;
    try {
      const saved = JSON.parse(raw);
      const until = Number(saved && saved.until) || 0;
      const step = Number.isInteger(saved && saved.step) && saved.step > 0 ? Math.min(saved.step, 10) : 0;
      penalty = { until, step };
      if (until > now()) return until - now();
    } catch (e) { /* a corrupt marker must not take the card down */ }
    return 0;
  }
  function noteLimit(retryAfterSec) {
    const run = penaltyChain.then(async () => {
      if (penalty.until > now()) return penalty.until - now();
      const wait = waitMs(penalty.step, Number(retryAfterSec) || 0);
      penalty = { until: now() + wait, step: Math.min(penalty.step + 1, 10) };
      const ttl = Math.max(1, Math.ceil(wait / 1000) + 60);
      try { await redis([['SET', BACKOFF_KEY, JSON.stringify(penalty), 'EX', ttl]]); } catch (e) { /* this process still waits */ }
      return wait;
    });
    penaltyChain = run.catch(() => {});
    return run;
  }
  async function clearBackoff() {
    if (penalty.step === 0 && !(penalty.until > now())) return;
    penalty = { until: 0, step: 0 };
    try { await redis([['DEL', BACKOFF_KEY]]); } catch (e) {}
  }
  async function record(zwid) {
    const [raw] = await redis([['HGET', STORE, String(zwid)]]);
    const rec = raw ? open(raw) : null;
    return rec && rec.accessToken && rec.consent === true ? rec : null;
  }
  async function store(zwid, rec) {
    const prev = await record(zwid);
    await redis([['HSET', STORE, String(zwid), seal(rec)]]);
    if (rec && rec.athleteId) await redis([['HSET', ATHLETES, String(rec.athleteId), String(zwid)]]);
    if (prev && prev.athleteId && String(prev.athleteId) !== String(rec && rec.athleteId)) await redis([['HDEL', ATHLETES, String(prev.athleteId)]]);
  }
  function verifyToken() {
    return crypto.createHash('sha256').update(cfg().secret + ':club-strava-webhook').digest('hex').slice(0, 32);
  }

  async function connect(zwid, body = {}) {
    if (!configured()) throw new HttpError(503, NOT_CONFIGURED);
    if (body.consent !== true) throw new HttpError(400, 'Tick the Strava consent to connect. It is optional.');
    if (body.version !== undefined && body.version !== CONSENT_VERSION) throw new HttpError(400, 'That consent wording version is out of date. Refresh and try again.');
    const already = await record(zwid);
    const room = await slots();
    if (!already && room.full) throw new HttpError(403, `The club Strava list is full (${room.used} of ${room.cap}). Ask a captain before connecting. Nothing was sent to Strava.`);
    const nonce = crypto.randomBytes(24).toString('base64url');
    const pending = { zwid: String(zwid), consentAt: new Date(now()).toISOString() };
    const [ok] = await redis([['SET', pendingKey(nonce), seal(pending), 'EX', 600, 'NX']]);
    if (ok !== 'OK') throw new HttpError(502, 'Strava connection could not be started. Try again.');
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', cfg().id);
    url.searchParams.set('redirect_uri', REDIRECT_URI);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('approval_prompt', body.upgrade === true ? 'force' : 'auto');
    url.searchParams.set('scope', SCOPE);
    url.searchParams.set('state', signState({ nonce }));
    return { authorizeUrl: url.toString(), scope: SCOPE };
  }

  async function tokenRequest(params) {
    const c = cfg();
    let r;
    try {
      r = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': USER_AGENT },
        body: new URLSearchParams({ ...params, client_id: c.id, client_secret: c.secret }).toString(),
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) { throw new HttpError(502, 'Strava could not be reached just now.'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) throw new HttpError(r.status === 400 || r.status === 401 ? 400 : 502, 'Strava did not confirm that connection.');
    const scopes = typeof data.scope === 'string' ? data.scope.split(/[\s,]+/).filter(Boolean) : [];
    if (params.grant_type !== 'refresh_token' && !scopes.includes('activity:read') && !scopes.includes('activity:read_all')) throw new HttpError(400, 'Strava did not grant access to your activities, so nothing was connected.');
    const expMs = Number(data.expires_at) > 1e12 ? Number(data.expires_at)
      : Number(data.expires_at) > 1e9 ? Number(data.expires_at) * 1000
      : now() + Math.max(60, Number(data.expires_in) || 21600) * 1000;
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || null,
      expiresAt: new Date(expMs).toISOString(),
      athleteId: data.athlete && data.athlete.id ? String(data.athlete.id) : null,
      scopes,
    };
  }

  async function callback(query = {}) {
    if (!configured()) return 'not_configured';
    if (query.error) return 'denied';
    const st = readState(String(query.state || ''));
    if (!st || !st.nonce || !query.code) return 'expired';
    const [fresh] = await redis([['SET', usedKey(st.nonce), '1', 'EX', 900, 'NX']]);
    if (fresh !== 'OK') return 'expired';
    const [raw] = await redis([['GET', pendingKey(st.nonce)]]);
    await redis([['DEL', pendingKey(st.nonce)]]).catch(() => {});
    const pending = raw ? open(raw) : null;
    if (!pending || !pending.zwid) return 'expired';
    try {
      const tokens = await tokenRequest({ grant_type: 'authorization_code', code: String(query.code) });
      await store(pending.zwid, {
        ...tokens, consent: true, consentVersion: CONSENT_VERSION,
        consentAt: pending.consentAt, connectedAt: new Date(now()).toISOString(),
      });
      cache.delete(String(pending.zwid));
      await ensurePush();
      return 'ok';
    } catch (e) { return 'failed'; }
  }

  async function forgetAthlete(athleteId) {
    const id = String(athleteId || '');
    if (!id) return false;
    const [zwid] = await redis([['HGET', ATHLETES, id]]);
    if (!zwid) return false;
    await redis([['HDEL', STORE, String(zwid)], ['HDEL', ATHLETES, id], ['HDEL', NOTICES, String(zwid)]]);
    cache.delete(String(zwid));
    return true;
  }

  // Strava calls this once, when the subscription is created, and must see the challenge echoed back.
  function webhookHandshake(query = {}) {
    if (!configured()) return null;
    if (query['hub.mode'] !== 'subscribe' || !query['hub.challenge'] || query['hub.verify_token'] !== verifyToken()) return null;
    return { 'hub.challenge': String(query['hub.challenge']) };
  }

  // A new or deleted ride only drops the saved card, so the next open fetches it.
  // Revoking the app on Strava deletes the stored tokens. Other riders are never read.
  async function webhookEvent(body = {}) {
    const owner = body && body.owner_id != null ? String(body.owner_id) : '';
    if (!owner) return;
    if (body.object_type === 'athlete' && body.updates && String(body.updates.authorized) === 'false') {
      await forgetAthlete(owner);
      return;
    }
    if (body.object_type === 'activity') {
      const [zwid] = await redis([['HGET', ATHLETES, owner]]);
      if (!zwid) return;
      cache.delete(String(zwid));
      if (body.aspect_type === 'create') await noteRide(zwid, body.object_id);
      else if (body.aspect_type === 'delete') await redis([['HDEL', NOTICES, String(zwid)]]).catch(() => {});
    }
  }

  // The webhook has no ride name. One fetch names it for this rider only; a miss still leaves a plain notice.
  async function noteRide(zwid, objectId) {
    const id = /^\d+$/.test(String(objectId || '')) ? String(objectId) : '';
    let name = '';
    if (id && (await blockedFor()) === 0) {
      try {
        const rec = await record(zwid);
        if (rec) {
          const row = await withToken(zwid, rec, token => apiGet(token, `/activities/${id}`));
          const ride = rideOf(row);
          name = ride ? ride.name : '';
        }
      } catch (e) { name = ''; }
    }
    const arrived = { name, id, at: new Date(now()).toISOString() };
    await redis([['HSET', NOTICES, String(zwid), JSON.stringify(arrived)]]);
    const text = name ? `Your ride "${name}" is on your Strava card.` : 'A new ride is on your Strava card.';
    if (typeof notify === 'function') await Promise.resolve(notify(zwid, text, { kind: 'strava', key: `strava:ride:${id || arrived.at}` })).catch(() => false);
  }

  async function ensurePush() {
    if (!configured()) return;
    const [flag] = await redis([['GET', PUSH_KEY]]);
    if (flag === '1') return;
    const c = cfg();
    let listed = null;
    try {
      const r = await fetchImpl(`${API_BASE}/push_subscriptions?client_id=${encodeURIComponent(c.id)}&client_secret=${encodeURIComponent(c.secret)}`, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000),
      });
      listed = r.ok ? await r.json().catch(() => []) : null;
    } catch (e) { return; }
    if (!Array.isArray(listed)) return;
    if (listed.some(s => s && s.callback_url === WEBHOOK_URI)) { await redis([['SET', PUSH_KEY, '1']]); return; }
    if (listed.length) return;
    try {
      const r = await fetchImpl(`${API_BASE}/push_subscriptions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': USER_AGENT },
        body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, callback_url: WEBHOOK_URI, verify_token: verifyToken() }).toString(),
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) await redis([['SET', PUSH_KEY, '1']]);
    } catch (e) { /* the member is still connected if this fails */ }
  }

  async function deauthorize(accessToken) {
    if (!accessToken || !configured()) return false;
    try {
      const r = await fetchImpl(DEAUTHORIZE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
        body: new URLSearchParams({ access_token: accessToken }).toString(),
        signal: AbortSignal.timeout(5000),
      });
      return !!r.ok;
    } catch (e) { return false; }
  }

  async function apiGet(accessToken, path) {
    let r;
    try {
      r = await fetchImpl(`${API_BASE}${path}`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) { const err = new HttpError(502, 'Strava could not be reached just now.'); err.stravaStatus = 0; throw err; }
    if (r.status === 429) {
      const err = new HttpError(429, 'Strava asked us to slow down.');
      err.stravaStatus = 429;
      err.retryAfter = retryAfterSeconds(r.headers);
      throw err;
    }
    if (!r.ok) { const err = new HttpError(r.status === 401 ? 401 : 502, 'Strava did not answer.'); err.stravaStatus = r.status; throw err; }
    return r.json().catch(() => null);
  }

  function rideOf(row) {
    if (!row || typeof row !== 'object') return null;
    const meters = typeof row.distance === 'number' && row.distance >= 0 && row.distance < 1e6 ? row.distance : null;
    const secs = typeof row.moving_time === 'number' && row.moving_time >= 0 && row.moving_time < 172800 ? row.moving_time : null;
    const when = typeof row.start_date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(row.start_date) ? row.start_date.slice(0, 10) : null;
    const name = String(row.name || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
    const sport = String(row.sport_type || row.type || 'Ride').replace(/[^A-Za-z]/g, '').slice(0, 24) || 'Ride';
    if (meters === null || !when || !name) return null;
    const id = /^\d{1,20}$/.test(String(row.id)) ? String(row.id) : null;   // a plain number, so the link can only ever point at Strava
    return { name, sport, km: Math.round(meters / 100) / 10, minutes: secs === null ? null : Math.round(secs / 60), when, ...(id ? { url: 'https://www.strava.com/activities/' + id } : {}) };
  }

  // The starred-segment list already carries this athlete's own PR. Keep that
  // and the climb name. Drop coordinates, the map and every count of other people.
  function segmentOf(row) {
    if (!row || typeof row !== 'object') return null;
    if (!/ride/i.test(String(row.activity_type || ''))) return null;
    const meters = typeof row.distance === 'number' && row.distance >= 0 && row.distance < 1e6 ? row.distance : null;
    const name = String(row.name || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80);
    if (meters === null || !name) return null;
    const stats = row.athlete_segment_stats && typeof row.athlete_segment_stats === 'object' ? row.athlete_segment_stats : {};
    const pr = typeof stats.pr_elapsed_time === 'number' && stats.pr_elapsed_time > 0 && stats.pr_elapsed_time < 86400 ? Math.round(stats.pr_elapsed_time) : null;
    const prDate = typeof stats.pr_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(stats.pr_date) ? stats.pr_date : null;
    const efforts = typeof stats.effort_count === 'number' && stats.effort_count >= 0 && stats.effort_count < 100000 ? Math.round(stats.effort_count) : null;
    const id = /^\d{1,20}$/.test(String(row.id)) ? String(row.id) : null;
    return { name, km: Math.round(meters / 100) / 10, prSeconds: pr, prDate, efforts, ...(id ? { url: 'https://www.strava.com/segments/' + id } : {}) };
  }
  function segmentsOf(rows) {
    return (Array.isArray(rows) ? rows : []).map(segmentOf).filter(Boolean)
      .sort((a, b) => (b.prSeconds == null) - (a.prSeconds == null) || a.name.localeCompare(b.name))
      .slice(0, 8);
  }

  function summarise(activities, clubs, starred) {
    const rides = (Array.isArray(activities) ? activities : []).map(rideOf).filter(Boolean).slice(0, 5);
    const hit = (Array.isArray(clubs) ? clubs : []).find(c => c && Number(c.id) === clubId());
    return {
      inClub: !!hit,
      clubName: hit && hit.name ? String(hit.name).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 80) : null,
      rides,
      segments: segmentsOf(starred),
    };
  }

  async function withToken(zwid, rec, load) {
    let current = rec;
    const refresh = async () => {
      if (!current.refreshToken) return false;
      const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: current.refreshToken });
      current = { ...current, ...tokens, refreshToken: tokens.refreshToken || current.refreshToken };
      await store(zwid, current);
      return true;
    };
    if (current.expiresAt && Date.parse(current.expiresAt) <= now() + 60000) await refresh();
    try { return await load(current.accessToken); }
    catch (e) {
      if (e.stravaStatus !== 401 || !(await refresh())) throw e;
      return load(current.accessToken);
    }
  }

  async function mine(zwid, rec) {
    const key = String(zwid);
    const hit = cache.get(key);
    if (hit && now() - hit.at < 10 * 60 * 1000) return hit.value;
    const wait = await blockedFor();
    if (wait > 0) {
      if (hit) return hit.value;
      const err = new HttpError(429, 'Strava asked us to slow down.');
      err.stravaStatus = 429;
      err.retryAfter = Math.ceil(wait / 1000);
      throw err;
    }
    let limited = false;
    try {
      const value = await withToken(zwid, rec, async token => {
        const [activities, clubs] = await Promise.all([
          apiGet(token, '/athlete/activities?per_page=5'),
          apiGet(token, '/athlete/clubs?per_page=200'),
        ]);
        let starred = [];
        try { starred = await apiGet(token, '/segments/starred?per_page=30'); }
        catch (e) {
          if (e.stravaStatus === 429) { limited = true; await noteLimit(e.retryAfter); }
          starred = [];
        }
        return summarise(activities, clubs, starred);
      });
      cache.set(key, { at: now(), value });
      if (!limited) await clearBackoff();
      return value;
    } catch (e) {
      if (e.stravaStatus === 429) await noteLimit(e.retryAfter);
      if (hit && e.stravaStatus === 429) return hit.value;
      throw e;
    }
  }

  async function arrivedFor(zwid) {
    try {
      const [raw] = await redis([['HGET', NOTICES, String(zwid)]]);
      const n = raw ? JSON.parse(raw) : null;
      if (!n || !n.at || now() - Date.parse(n.at) > 36 * 3600 * 1000) return null;
      return { name: String(n.name || '').slice(0, 80), at: n.at };
    } catch (e) { return null; }
  }

  function blank(extra) {
    return {
      configured: configured(), connected: false, scope: SCOPE, clubId: clubId(),
      clubUrl: `https://www.strava.com/clubs/${clubId()}`, redirectUri: REDIRECT_URI,
      consentVersion: CONSENT_VERSION, consentText: CONSENT_TEXT,
      inClub: null, rides: [], segments: [], shared: false, arrived: null,
      detail: configured() ? 'Connect Strava to see your own recent rides here. They stay on this page.' : NOT_CONFIGURED,
      ...extra,
    };
  }

  async function statusFor(zwid) {
    const rec = await record(zwid);
    const room = await slots();
    if (configured() && rec) await ensurePush().catch(() => {});
    const arrived = rec ? await arrivedFor(zwid) : null;
    if (!configured() || !rec) return blank({ connected: !!rec && configured(), connectedAt: rec ? rec.connectedAt || null : null, slots: room, arrived });
    let view = null, detail = 'Connected. These rides and your own segment records are visible only to you.';
    try { view = await mine(zwid, rec); }
    catch (e) {
      detail = e.stravaStatus === 429
        ? 'Strava asked us to slow down. Your rides will show again once that lifts. Your connection is still saved.'
        : 'Strava did not answer just now. Your connection is still saved.';
    }
    return {
      ...blank(),
      connected: true, connectedAt: rec.connectedAt || null,
      inClub: view ? view.inClub : null,
      clubName: view ? view.clubName : null,
      rides: view ? view.rides : [],
      segments: view ? view.segments : [],
      segmentAccess: rec.scopes ? rec.scopes.includes('read_all') : true,
      activityAccess: rec.scopes ? rec.scopes.includes('activity:read_all') : false,
      slots: room, arrived, detail,
    };
  }

  async function disconnect(zwid) {
    const rec = await record(zwid);
    await redis([['HDEL', STORE, String(zwid)], ['HDEL', NOTICES, String(zwid)]]);
    if (rec && rec.athleteId) await redis([['HDEL', ATHLETES, String(rec.athleteId)]]);
    cache.delete(String(zwid));
    const revoked = rec ? await deauthorize(rec.accessToken) : false;
    return { disconnected: !!rec, revoked, ...(await statusFor(zwid)) };
  }

  const routes = {
    'GET /api/strava/status': async () => ({
      configured: configured(), scope: SCOPE, clubId: clubId(),
      redirectUri: REDIRECT_URI, clubUrl: `https://www.strava.com/clubs/${clubId()}`,
      slots: await slots(),
      detail: configured()
        ? 'Strava is configured. Each member connects their own account. Rides are never shown to anyone else.'
        : NOT_CONFIGURED,
    }),
    'GET /api/me/strava': async req => statusFor(need(req).zwid),
    'POST /api/me/strava/connect': async (req, body) => connect(need(req).zwid, body || {}),
    'POST /api/me/strava/disconnect': async req => disconnect(need(req).zwid),
  };

  // Only whether this rider has connected, for the cryogen.team Hub card (signed server-to-server call). No rides, records, names or tokens.
  async function linked(zwid) { const rec = await record(zwid); return { configured: configured(), connected: !!rec && configured(), connectedAt: rec ? rec.connectedAt || null : null }; }
  return { routes, connect, callback, disconnect, statusFor, linked, configured, summarise, rideOf, segmentOf,
    webhookHandshake, webhookEvent, REDIRECT_URI, WEBHOOK_URI, SCOPE, CONSENT_VERSION, CONSENT_TEXT, STORE, NOT_CONFIGURED };
};
