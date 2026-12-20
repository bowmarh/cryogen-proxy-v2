'use strict';
// Cadence Oura OAuth: a Cadence subscriber (identified only by their
// personal token link, Slice A4) connects their Oura ring once, and the
// coach reads daily readiness + sleep aggregates. This is a SEPARATE Oura
// app from Bandwidth's and from any club Oura app: credentials come from
// CADENCE_OURA_CLIENT_ID / CADENCE_OURA_CLIENT_SECRET in the club app's
// hPanel env, and nothing here touches club members.
//
// Registered redirect URI: https://cadenceclub.coach/api/oura/callback
// cadenceclub.coach is static, so api/oura/.htaccess in bowmarh/cadenceclub
// 302-redirects that path (code + state preserved) to
// GET /api/cadence/oura/callback here, where state is verified and the
// code exchanged server-side. The token exchange still sends the
// cadenceclub.coach redirect_uri, exactly as registered with Oura
// (override only via CADENCE_OURA_REDIRECT_URI, e.g. if the bridge ever
// has to move to the club domain — then Rick must register that URI).
//
// Privacy: daily scope only. We extract readiness score, sleep score and
// total sleep hours per day and discard everything else Oura returns
// (contributors, HRV, heart rate, temperature are never stored, logged
// or returned). Tokens are sealed (AES-256-GCM, same pattern as
// Intervals.icu / Zwift Link) in Redis keyed by a hash of the customer
// email — never logged, never returned to the browser. Connecting needs
// explicit consent (consent=1 from the dashboard tick box, recorded with
// the connection); disconnect revokes best-effort and deletes tokens and
// synced aggregates. Only aggregates reach the coach (see cadenceApi).
const crypto = require('crypto');

const SCOPE = 'daily';
const DEFAULT_REDIRECT = 'https://cadenceclub.coach/api/oura/callback';
const AUTHORIZE_URL = 'https://cloud.ouraring.com/oauth/authorize';
const TOKEN_URL = 'https://api.ouraring.com/oauth/token';
const REVOKE_URL = 'https://api.ouraring.com/oauth/revoke';
const API_BASE = 'https://api.ouraring.com/v2/usercollection';
const STATE_TTL_SEC = 600;
const ACTIVE = new Set(['active', 'trialing']);

module.exports = function createCadenceOura({
  redis, HttpError, customers = null,
  fetchImpl = (...a) => fetch(...a), env = process.env, now = () => Date.now(),
} = {}) {
  const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
  const normEmail = e => String(e || '').trim().toLowerCase();
  const K = {
    token: email => `cg:cadence:oura:token:${sha256(normEmail(email))}`,
    signals: email => `cg:cadence:oura:signals:${sha256(normEmail(email))}`,
    state: nonce => `cg:cadence:oura:state:${nonce}`,
    claim: nonce => `cg:cadence:oura:claim:${nonce}`,
  };
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const cfg = () => ({
    id: String(env.CADENCE_OURA_CLIENT_ID || '').trim(),
    secret: String(env.CADENCE_OURA_CLIENT_SECRET || '').trim(),
    redirect: String(env.CADENCE_OURA_REDIRECT_URI || DEFAULT_REDIRECT).trim(),
  });
  const encKey = () => {
    const s = env.AUTH_ENC_KEY || env.ADMIN_PASSWORD || '';
    return s ? crypto.scryptSync(s, 'cadence-oura', 32, { N: 16384, r: 8, p: 1 }) : null;
  };
  const configured = () => { const c = cfg(); return !!(c.id && c.secret && encKey()); };
  function seal(obj) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
    const d = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.');
  }
  function open(s) {
    try {
      const [iv, tag, d] = String(s).split('.').map(x => Buffer.from(x, 'base64'));
      const c = crypto.createDecipheriv('aes-256-gcm', encKey(), iv);
      c.setAuthTag(tag);
      return JSON.parse(Buffer.concat([c.update(d), c.final()]).toString('utf8'));
    } catch (e) { return null; }
  }
  const ymd = ms => new Date(ms).toISOString().slice(0, 10);
  const round1 = v => Math.round(v * 10) / 10;

  async function customerForToken(token) {
    const t = String(token || '').trim().slice(0, 512);
    if (!t || !customers || typeof customers.byToken !== 'function') {
      throw new HttpError(401, 'That Cadence link is not valid. Open the link from your welcome email.');
    }
    const c = await customers.byToken(t);
    if (!c || !c.email) {
      throw new HttpError(401, 'That Cadence link is not valid. Open the link from your welcome email.');
    }
    return c;
  }

  async function stored(email) {
    const [raw] = await redis([['GET', K.token(email)]]);
    const rec = raw ? open(raw) : null;
    return rec && rec.access ? rec : null;
  }
  async function signals(email) {
    const [raw] = await redis([['GET', K.signals(email)]]);
    const rec = parse(raw);
    return rec && Array.isArray(rec.days) ? rec : { days: [], lastSyncAt: null };
  }

  // Aggregates only: latest day + 7-day averages. This (and nothing with
  // HRV or raw payloads) is what the coach and the dashboard ever see.
  function aggregates(days) {
    const sorted = [...(days || [])]
      .filter(d => d && typeof d.day === 'string')
      .sort((a, b) => String(b.day).localeCompare(String(a.day)));
    const latest = sorted[0] || null;
    const week = sorted.slice(0, 7);
    const avg = f => {
      const vals = week.map(d => d[f]).filter(v => typeof v === 'number' && Number.isFinite(v));
      return vals.length ? round1(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    };
    return {
      latest: latest ? {
        day: latest.day,
        readinessScore: latest.readinessScore ?? null,
        sleepScore: latest.sleepScore ?? null,
        sleepHours: latest.sleepHours ?? null,
      } : null,
      last7Days: {
        daysRecorded: week.length,
        avgReadinessScore: avg('readinessScore'),
        avgSleepScore: avg('sleepScore'),
        avgSleepHours: avg('sleepHours'),
      },
    };
  }

  async function statusFor(email) {
    const tok = configured() ? await stored(email) : null;
    const sig = tok ? await signals(email) : { days: [], lastSyncAt: null };
    return {
      configured: configured(),
      connected: !!tok,
      scope: SCOPE,
      consentAt: tok ? tok.consentAt || null : null,
      connectedAt: tok ? tok.connectedAt || null : null,
      lastSyncAt: sig.lastSyncAt || null,
      ...aggregates(sig.days),
    };
  }

  // Start the flow: explicit consent first, active subscribers only.
  // State + PKCE verifier live sealed in Redis for 10 minutes and are
  // claimed once in the callback — the verifier never travels in a URL.
  async function connectUrl(customer, query = {}) {
    if (!configured()) throw new HttpError(503, 'Oura connect is not switched on yet.');
    if (String(query.consent || '') !== '1') {
      throw new HttpError(400, 'Tick the consent box first, then connect Oura.');
    }
    if (!ACTIVE.has(String(customer.status || ''))) {
      throw new HttpError(403, 'Your Cadence subscription is paused, so Oura connect is off for now. Renew to switch it back on.');
    }
    const nonce = crypto.randomBytes(32).toString('base64url');
    const codeVerifier = crypto.randomBytes(48).toString('base64url');
    const consentAt = new Date(now()).toISOString();
    await redis([['SET', K.state(nonce),
      seal({ email: normEmail(customer.email), codeVerifier, consentAt, exp: now() + STATE_TTL_SEC * 1000 }),
      'EX', STATE_TTL_SEC]]);
    const challenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', cfg().id);
    url.searchParams.set('redirect_uri', cfg().redirect);
    url.searchParams.set('scope', SCOPE);
    url.searchParams.set('state', nonce);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  async function tokenRequest(params) {
    const c = cfg();
    const r = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        Authorization: `Basic ${Buffer.from(`${c.id}:${c.secret}`).toString('base64')}`,
      },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(8000),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) return null;   // never surface provider bodies
    return {
      access: data.access_token,
      refresh: data.refresh_token || null,
      expiresAt: now() + Math.max(60, Number(data.expires_in) || 2592000) * 1000,
      scope: typeof data.scope === 'string' && data.scope ? data.scope : SCOPE,
    };
  }

  // Oura sends the browser back via the cadenceclub.coach bridge with a
  // code + state. Returns 'connected', 'denied', 'expired' or 'failed'.
  async function callback(query = {}) {
    if (!configured()) return 'failed';
    if (query.error) return 'denied';
    const nonce = String(query.state || '');
    if (!/^[A-Za-z0-9_-]{20,80}$/.test(nonce) || !query.code) return 'expired';
    const [raw] = await redis([['GET', K.state(nonce)]]);
    const st = raw ? open(raw) : null;
    if (!st || !st.email || !st.codeVerifier || !(st.exp > now())) return 'expired';
    const [fresh] = await redis([['SET', K.claim(nonce), '1', 'EX', 900, 'NX']]);
    if (fresh !== 'OK') return 'expired';   // each connect link works once
    await redis([['DEL', K.state(nonce)]]);
    try {
      const tok = await tokenRequest({
        grant_type: 'authorization_code',
        code: String(query.code),
        redirect_uri: cfg().redirect,
        code_verifier: st.codeVerifier,
      });
      if (!tok) return 'failed';
      // The customer must still exist and be active at callback time.
      const customer = customers && typeof customers.get === 'function'
        ? await customers.get(st.email) : null;
      if (!customer || !ACTIVE.has(String(customer.status || ''))) return 'failed';
      await redis([['SET', K.token(st.email), seal({
        ...tok, consentAt: st.consentAt, connectedAt: new Date(now()).toISOString(),
      })]]);
      await syncForEmail(st.email).catch(() => null);   // first sync is best-effort
      return 'connected';
    } catch (e) { return 'failed'; }
  }

  async function fetchCollection(access, collection, start, end) {
    const url = new URL(`${API_BASE}/${collection}`);
    url.searchParams.set('start_date', start);
    url.searchParams.set('end_date', end);
    const r = await fetchImpl(url.toString(), {
      headers: { Authorization: `Bearer ${access}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      const err = new Error(`Oura ${collection} request failed (${r.status})`);
      err.status = r.status;
      throw err;
    }
    const data = await r.json().catch(() => ({}));
    return Array.isArray(data.data) ? data.data : [];
  }

  const score = v => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : null;
  };

  // Extract ONLY readiness score, sleep score and total sleep hours per
  // day. Contributors / HRV / heart rate / temperature in the raw rows
  // are discarded here and never persisted.
  function extractDays(readinessRows, sleepScoreRows, sleepRows) {
    const byDay = new Map();
    const put = (day, fields) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return;
      byDay.set(day, { day, readinessScore: null, sleepScore: null, sleepHours: null, ...byDay.get(day), ...fields });
    };
    for (const row of readinessRows || []) {
      if (row) put(row.day, { readinessScore: score(row.score) });
    }
    for (const row of sleepScoreRows || []) {
      if (row) put(row.day, { sleepScore: score(row.score) });
    }
    const mainSleep = new Map();
    for (const row of sleepRows || []) {
      if (!row || !/^\d{4}-\d{2}-\d{2}$/.test(String(row.day || ''))) continue;
      const secs = Number(row.total_sleep_duration);
      if (!Number.isFinite(secs) || secs <= 0) continue;
      if (row.type && !['long_sleep', 'sleep'].includes(row.type)) continue;   // naps would understate the night
      if (!mainSleep.has(row.day) || secs > mainSleep.get(row.day)) mainSleep.set(row.day, secs);
    }
    for (const [day, secs] of mainSleep) {
      const hours = round1(secs / 3600);
      put(day, { sleepHours: hours <= 24 ? hours : null });
    }
    return [...byDay.values()]
      .filter(d => d.readinessScore !== null || d.sleepScore !== null || d.sleepHours !== null)
      .sort((a, b) => String(b.day).localeCompare(String(a.day)));
  }

  async function refreshIfNeeded(email, tok) {
    if (tok.expiresAt && tok.expiresAt > now() + 60000) return tok;
    if (!tok.refresh) return tok;
    const next = await tokenRequest({ grant_type: 'refresh_token', refresh_token: tok.refresh });
    if (!next) return tok;
    const merged = { ...tok, ...next, refresh: next.refresh || tok.refresh };
    await redis([['SET', K.token(email), seal(merged)]]);
    return merged;
  }

  // Pull the last 14 days and merge into the stored aggregates (newest
  // values win per day; keep 42 days). Returns the status shape.
  async function syncForEmail(email) {
    if (!configured()) throw new HttpError(503, 'Oura connect is not switched on yet.');
    let tok = await stored(email);
    if (!tok) throw new HttpError(409, 'Oura is not connected yet.');
    tok = await refreshIfNeeded(email, tok);
    const end = ymd(now());
    const start = ymd(now() - 13 * 86400000);
    const pull = access => Promise.all([
      fetchCollection(access, 'daily_readiness', start, end),
      fetchCollection(access, 'daily_sleep', start, end),
      fetchCollection(access, 'sleep', start, end),
    ]);
    let rows;
    try {
      rows = await pull(tok.access);
    } catch (e) {
      if (e.status !== 401 || !tok.refresh) {
        throw new HttpError(502, 'Oura could not be reached just now. Please try again.');
      }
      const next = await tokenRequest({ grant_type: 'refresh_token', refresh_token: tok.refresh });
      if (!next) throw new HttpError(502, 'Oura needs reconnecting — disconnect, then connect again.');
      tok = { ...tok, ...next, refresh: next.refresh || tok.refresh };
      await redis([['SET', K.token(email), seal(tok)]]);
      rows = await pull(tok.access).catch(() => {
        throw new HttpError(502, 'Oura could not be reached just now. Please try again.');
      });
    }
    const fresh = extractDays(rows[0], rows[1], rows[2]);
    const existing = await signals(email);
    const byDay = new Map(existing.days.map(d => [d.day, d]));
    for (const d of fresh) byDay.set(d.day, { ...byDay.get(d.day), ...d });
    const days = [...byDay.values()]
      .sort((a, b) => String(b.day).localeCompare(String(a.day)))
      .slice(0, 42);
    await redis([['SET', K.signals(email),
      JSON.stringify({ days, lastSyncAt: new Date(now()).toISOString() })]]);
    return statusFor(email);
  }

  // Withdraw consent: revoke best-effort (token in the query string per
  // Oura's documented format — that URL is never logged), then delete
  // tokens and aggregates whatever Oura answers.
  async function disconnect(email) {
    const tok = configured() ? await stored(email) : null;
    if (tok && tok.access) {
      try {
        const url = new URL(REVOKE_URL);
        url.searchParams.set('access_token', tok.access);
        url.searchParams.set('client_id', cfg().id);
        await fetchImpl(url.toString(), { method: 'GET', signal: AbortSignal.timeout(6000) });
      } catch (e) { /* deletion below still happens */ }
    }
    await redis([['DEL', K.token(email), K.signals(email)]]);
    return statusFor(email);
  }

  // For the coach: aggregates for one customer, or null when Oura is
  // not connected. Never throws into a coach answer.
  async function aggregatesFor(email) {
    try {
      if (!configured() || !(await stored(email))) return null;
      const sig = await signals(email);
      const agg = aggregates(sig.days);
      return agg.latest ? { source: 'oura', scope: SCOPE, ...agg } : null;
    } catch (e) { return null; }
  }

  const routes = {
    'GET /api/cadence/oura/status': async (req, body, query = {}) => {
      const c = await customerForToken(query.token);
      return statusFor(c.email);
    },
    'POST /api/cadence/oura/sync': async (req, body = {}) => {
      const c = await customerForToken(body.token);
      if (!ACTIVE.has(String(c.status || ''))) {
        throw new HttpError(403, 'Your Cadence subscription is paused, so Oura sync is off for now. Renew to switch it back on.');
      }
      return syncForEmail(c.email);
    },
    'POST /api/cadence/oura/disconnect': async (req, body = {}) => {
      const c = await customerForToken(body.token);
      return disconnect(c.email);   // always allowed, frozen or not
    },
  };

  return {
    routes, configured, connectUrl, callback, statusFor, syncForEmail,
    disconnect, aggregatesFor, extractDays, redirectUri: () => cfg().redirect,
    SCOPE, KEYS: K,
  };
};
