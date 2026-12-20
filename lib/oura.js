'use strict';
// Optional Oura connection for riders who have already opted in to the AI Coach.
// Mirrors the Bandwidth Oura flow (Daily scope only, PKCE, best-effort revoke)
// and the club's adaptive-coach Intervals pattern (separate revocable consent,
// AES-256-GCM sealed credentials, aggregates only to the model).
//
// - Separate, revocable consent: coach opt-in alone never connects Oura, and
//   disconnecting deletes the stored tokens and revokes at Oura best-effort.
// - Daily scope only. Only readiness score + total sleep hours aggregates are
//   read into coach context; raw payloads, HRV contributors / average_hrv,
//   heart rate, temperature, name, weight and contact details are discarded
//   here and never stored, logged or returned.
// - Tokens are sealed before storage, never returned by any route, and no
//   staff route reads them.
// - Honest not-configured state until OURA_CLIENT_ID / OURA_CLIENT_SECRET
//   (a separate Oura app for the club) are set in hPanel and redeployed.
const crypto = require('crypto');

const REDIRECT_URI = 'https://club.cryogen.team/api/oura/callback';
const SCOPE = 'daily';
const AUTHORIZE_URL = 'https://cloud.ouraring.com/oauth/authorize';
const TOKEN_URL = 'https://api.ouraring.com/oauth/token';
const REVOKE_URL = 'https://api.ouraring.com/oauth/revoke';
const API_BASE = 'https://api.ouraring.com/v2/usercollection';
const USER_AGENT = 'CRYO-GEN/1.0 (+https://club.cryogen.team)';
const CONSENT_VERSION = 'club-oura-v1';
const CONSENT_TEXT = 'I explicitly consent to CRYO-GEN connecting to my Oura account with the Daily ' +
  'scope only, and using my readiness score and total sleep hours as aggregates for my AI coaching. ' +
  'I understand CRYO-GEN does not store HRV or raw Oura data, never sends my name, weight or contact ' +
  'details to the model, that connecting is optional, and that I can disconnect Oura at any time, ' +
  'which deletes the stored tokens.';
const NOT_CONFIGURED = 'Oura is not configured yet. A club admin needs to add OURA_CLIENT_ID and ' +
  'OURA_CLIENT_SECRET in hPanel, then redeploy. Nothing is connected.';

module.exports = function createOura({ redis, HttpError, memberFromRequest, signState, readState,
  fetchImpl = (...a) => fetch(...a), env = process.env, now = () => Date.now() }) {
  const STORE = 'cg:coach:oura', CONSENT = 'cg:coach:consent';
  const pendingKey = nonce => `cg:coach:oura:oauth:${nonce}`;
  const usedKey = nonce => `cg:coach:oura:oauth-used:${nonce}`;
  const r1 = x => Math.round(x * 10) / 10;
  const ymd = ms => new Date(ms).toISOString().slice(0, 10);
  const clean = v => String(v || '').trim();
  const cache = new Map(); // zwid -> {at, value}; aggregates only, short-lived, process-local

  const cfg = () => ({ id: clean(env.OURA_CLIENT_ID), secret: clean(env.OURA_CLIENT_SECRET) });
  let cachedKey; // scrypt is deliberately slow; derive once per process
  const encKey = () => {
    if (cachedKey !== undefined) return cachedKey;
    const s = env.AUTH_ENC_KEY || env.ADMIN_PASSWORD || '';
    cachedKey = s ? crypto.scryptSync(s, 'club-oura', 32, { N: 16384, r: 8, p: 1 }) : null;
    return cachedKey;
  };
  const configured = () => { const c = cfg(); return !!(c.id && c.secret && encKey()); };
  function seal(obj) {
    const key = encKey(); if (!key) throw new HttpError(503, 'Secure storage is not configured yet, so Oura cannot be connected.');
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
  async function coachConsent(zwid) { const [c] = await redis([['HGET', CONSENT, String(zwid)]]); return !!c; }
  async function record(zwid) {
    const [raw] = await redis([['HGET', STORE, String(zwid)]]);
    const rec = raw ? open(raw) : null;
    return rec && rec.accessToken && rec.consent === true ? rec : null;
  }
  async function store(zwid, rec) { await redis([['HSET', STORE, String(zwid), seal(rec)]]); }

  // Start the flow: coach opt-in + separate Oura consent + configured env.
  // The PKCE verifier never leaves the server: it is sealed in Redis under a
  // single-use nonce, and only the signed nonce rides in the OAuth state.
  async function connect(zwid, body = {}) {
    if (!configured()) throw new HttpError(503, NOT_CONFIGURED);
    if (!(await coachConsent(zwid))) throw new HttpError(403, 'Say yes to the AI Coach first; Oura is an optional extra for opted-in riders.');
    if (body.consent !== true) throw new HttpError(400, 'Tick the separate Oura consent to connect.');
    if (body.version !== undefined && body.version !== CONSENT_VERSION) throw new HttpError(400, 'That consent wording version is out of date. Refresh and try again.');
    const nonce = crypto.randomBytes(24).toString('base64url');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const pending = { zwid: String(zwid), verifier, consentAt: new Date(now()).toISOString() };
    const [ok] = await redis([['SET', pendingKey(nonce), seal(pending), 'EX', 600, 'NX']]);
    if (ok !== 'OK') throw new HttpError(502, 'Oura connection could not be started. Try again.');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', cfg().id);
    url.searchParams.set('redirect_uri', REDIRECT_URI);
    url.searchParams.set('scope', SCOPE);
    url.searchParams.set('state', signState({ nonce }));
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return { authorizeUrl: url.toString(), scope: SCOPE };
  }

  async function tokenRequest(params) {
    const c = cfg();
    let r;
    try {
      r = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
          'User-Agent': USER_AGENT,
          Authorization: 'Basic ' + Buffer.from(`${c.id}:${c.secret}`).toString('base64'),
        },
        body: new URLSearchParams(params).toString(),
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) { throw new HttpError(502, 'Oura could not be reached just now.'); }
    const data = await r.json().catch(() => ({}));
    // Never surface provider bodies: they can echo request details.
    if (!r.ok || !data.access_token) throw new HttpError(r.status === 400 || r.status === 401 ? 400 : 502, 'Oura did not confirm that connection.');
    const scopes = typeof data.scope === 'string' && data.scope ? data.scope.split(/[\s,]+/).filter(Boolean) : [SCOPE];
    if (!scopes.includes(SCOPE)) throw new HttpError(400, 'Oura did not grant the Daily scope, so nothing was connected.');
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || null,
      expiresAt: new Date(now() + Math.max(60, Number(data.expires_in) || 2592000) * 1000).toISOString(),
      scope: SCOPE, // Daily only, whatever else was granted is never read
    };
  }

  // Oura sends the rider back here. Returns 'ok', 'denied', 'expired',
  // 'consent_required', 'not_configured' or 'failed' for the redirect.
  async function callback(query = {}) {
    if (!configured()) return 'not_configured';
    if (query.error) return 'denied';
    const st = readState(String(query.state || ''));
    if (!st || !st.nonce || !query.code) return 'expired';
    const [fresh] = await redis([['SET', usedKey(st.nonce), '1', 'EX', 900, 'NX']]);
    if (fresh !== 'OK') return 'expired'; // each connect link works once
    const [raw] = await redis([['GET', pendingKey(st.nonce)]]);
    await redis([['DEL', pendingKey(st.nonce)]]).catch(() => {});
    const pending = raw ? open(raw) : null;
    if (!pending || !pending.zwid || !pending.verifier) return 'expired';
    // Opted-in riders only, re-checked at callback: a coach opt-out (or a
    // consent never given) means nothing is stored.
    if (!(await coachConsent(pending.zwid))) return 'consent_required';
    try {
      const tokens = await tokenRequest({
        grant_type: 'authorization_code', code: String(query.code),
        redirect_uri: REDIRECT_URI, code_verifier: pending.verifier,
      });
      await store(pending.zwid, {
        ...tokens, consent: true, consentVersion: CONSENT_VERSION,
        consentAt: pending.consentAt, connectedAt: new Date(now()).toISOString(),
      });
      cache.delete(String(pending.zwid));
      return 'ok';
    } catch (e) { return 'failed'; }
  }

  async function revoke(accessToken) {
    if (!accessToken || !configured()) return false;
    try {
      // Per Oura's documented format the token travels in the query string,
      // so this URL must never be logged.
      const url = new URL(REVOKE_URL);
      url.searchParams.set('access_token', accessToken);
      url.searchParams.set('client_id', cfg().id);
      const r = await fetchImpl(url.toString(), { method: 'GET', headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(5000) });
      return !!r.ok;
    } catch (e) { return false; }
  }

  async function fetchCollection(accessToken, collection, start, end) {
    let r;
    try {
      r = await fetchImpl(`${API_BASE}/${collection}?${new URLSearchParams({ start_date: start, end_date: end })}`,
        { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8000) });
    } catch (e) { throw new HttpError(502, 'Oura could not be reached just now.'); }
    if (!r.ok) { const err = new HttpError(r.status === 401 ? 401 : 502, `Oura answered ${r.status}.`); err.ouraStatus = r.status; throw err; }
    const data = await r.json().catch(() => ({}));
    return Array.isArray(data.data) ? data.data : [];
  }

  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  function summarise(points) { // [{day, value}] oldest first, one per day
    if (!points.length) return null;
    const values = points.map(p => p.value);
    const avg = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
    const half = Math.max(1, Math.floor(values.length / 2));
    const first = avg(values.slice(0, half)), last = avg(values.slice(-half));
    return {
      latest: r1(values[values.length - 1]), average: r1(avg(values)),
      trendPercent: first ? r1(((last - first) / first) * 100) : null, days: values.length,
    };
  }
  // Aggregates only. Deliberately ignores contributors (incl. HRV), heart
  // rate, temperature and every identifying field, even if present.
  function aggregate(readinessRows, sleepRows) {
    const byDay = (rows, pick) => {
      const map = new Map();
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row || typeof row.day !== 'string') continue;
        const v = pick(row);
        if (v === null) continue;
        if (!map.has(row.day) || v > map.get(row.day)) map.set(row.day, v);
      }
      return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-7)
        .map(([day, value]) => ({ day, value }));
    };
    const readiness = byDay(readinessRows, row => {
      const s = num(row.score);
      return s === null ? null : Math.min(100, Math.max(0, s));
    });
    const sleep = byDay(sleepRows, row => {
      if (row.type && !['long_sleep', 'sleep'].includes(row.type)) return null; // main sleep only, no naps
      const secs = num(row.total_sleep_duration);
      if (secs === null || secs <= 0) return null;
      const hours = secs / 3600;
      return hours <= 24 ? hours : null;
    });
    return {
      readiness: summarise(readiness),
      sleep7dHours: summarise(sleep),
      days: Math.max(readiness.length, sleep.length),
    };
  }

  async function fetchAggregates(zwid, rec) {
    const start = ymd(now() - 6 * 86400000), end = ymd(now());
    const load = token => Promise.all([
      fetchCollection(token, 'daily_readiness', start, end),
      fetchCollection(token, 'sleep', start, end),
    ]);
    let current = rec;
    const expired = current.expiresAt && Date.parse(current.expiresAt) <= now() + 60000;
    if (expired && current.refreshToken) {
      const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: current.refreshToken });
      current = { ...current, ...tokens, refreshToken: tokens.refreshToken || current.refreshToken };
      await store(zwid, current);
    }
    try {
      const [readiness, sleep] = await load(current.accessToken);
      return aggregate(readiness, sleep);
    } catch (e) {
      if (e.ouraStatus !== 401 || !current.refreshToken) throw e;
      const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: current.refreshToken });
      current = { ...current, ...tokens, refreshToken: tokens.refreshToken || current.refreshToken };
      await store(zwid, current);
      const [readiness, sleep] = await load(current.accessToken);
      return aggregate(readiness, sleep);
    }
  }

  async function aggregates(zwid, { force = false } = {}) {
    if (!configured()) return null;
    if (!(await coachConsent(zwid))) return null;
    const rec = await record(zwid); if (!rec) return null;
    const hit = cache.get(String(zwid));
    if (!force && hit && now() - hit.at < 3 * 3600000) return hit.value;
    const value = await fetchAggregates(zwid, rec);
    cache.set(String(zwid), { at: now(), value });
    return value;
  }

  async function statusFor(zwid) {
    const [consent, rec] = await Promise.all([coachConsent(zwid), record(zwid)]);
    let agg = null;
    if (configured() && consent && rec) { try { agg = await aggregates(zwid); } catch (e) { agg = null; } }
    return {
      configured: configured(), coachConsent: consent, connected: !!rec,
      scope: SCOPE, hrvStored: false,
      consentVersion: CONSENT_VERSION, consentText: CONSENT_TEXT,
      connectedAt: rec ? rec.connectedAt || null : null,
      aggregates: agg,
      detail: !configured() ? NOT_CONFIGURED
        : rec && !consent ? 'Oura is connected but the AI Coach is off, so nothing is read. Disconnect below to delete the stored tokens.'
        : rec ? 'Connected with the Daily scope only. Readiness and sleep aggregates help your coach; HRV and raw Oura data are never stored, and tokens are encrypted and never shown to staff.'
        : 'Connect Oura (Daily scope only) so your coach can use readiness and sleep aggregates. HRV and raw Oura data are never stored.',
    };
  }

  async function disconnect(zwid) {
    const rec = await record(zwid);
    // Delete first so revocation trouble can never leave tokens behind,
    // then revoke at Oura best-effort with the copy still in memory.
    await redis([['HDEL', STORE, String(zwid)]]);
    cache.delete(String(zwid));
    const revoked = rec ? await revoke(rec.accessToken) : false;
    return { disconnected: !!rec, revoked, ...(await statusFor(zwid)) };
  }

  const routes = {
    // Public, member-free honest state (like Intervals status): configured
    // or not, nothing about any rider. Lets the env setup be verified live.
    'GET /api/oura/status': async () => ({
      configured: configured(), scope: SCOPE, hrvStored: false,
      detail: configured() ? 'Oura is configured (Daily scope only). Opted-in coach riders can connect from the AI Coach page.' : NOT_CONFIGURED,
    }),
    'GET /api/coach/oura': async req => statusFor(need(req).zwid),
    'POST /api/coach/oura/connect': async (req, body) => connect(need(req).zwid, body || {}),
    'POST /api/coach/oura/disconnect': async req => disconnect(need(req).zwid),
  };

  return { routes, connect, callback, disconnect, aggregates, statusFor, aggregate, configured,
    REDIRECT_URI, SCOPE, CONSENT_VERSION, CONSENT_TEXT, STORE };
};
