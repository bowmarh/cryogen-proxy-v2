'use strict';
// Intervals.icu OAuth for Cadence Club: a customer connects their Intervals.icu account once, and the club app
// reads their training and wellness data (read-only) to build their personal coaching dashboard.
// The OAuth app ("Cadence Club", client id from INTERVALS_ICU_CLIENT_ID) is owned by Rick's Intervals.icu
// athlete account; the flow does not work until Intervals.icu approves the app (status Pending until then).
// Tokens are sealed (AES-256-GCM, the same pattern as Zwift Link) and kept server-side in Redis, keyed by
// Intervals.icu athlete id — never logged, never returned to the browser, never in the repo.
const crypto = require('crypto');

module.exports = function createIntervals({ redis, HttpError, signState, readState, siteUrl = '', fetchImpl = (...a) => fetch(...a), env = process.env, now = () => Date.now(), onConnect = null, isStaff = () => false }) {
  const AUTH = 'https://intervals.icu/oauth';
  const TOKEN_URL = 'https://intervals.icu/api/oauth/token';
  const API = () => String(env.INTERVALS_ICU_BASE || 'https://intervals.icu/api/v1').replace(/\/+$/, '');
  const SCOPE = 'ACTIVITY:READ,WELLNESS:READ,CALENDAR:READ';
  const K = { token: id => `cg:intervals:token:${id}`, last: 'cg:intervals:last', oauth: nonce => `cg:intervals:oauth:${nonce}` };
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const cfg = () => ({ id: env.INTERVALS_ICU_CLIENT_ID || '', secret: env.INTERVALS_ICU_CLIENT_SECRET || '', redirect: `${siteUrl}/api/intervals/callback` });
  const encKey = () => { const s = env.AUTH_ENC_KEY || env.ADMIN_PASSWORD || ''; return s ? crypto.scryptSync(s, 'intervals', 32, { N: 16384, r: 8, p: 1 }) : null; };
  const configured = () => { const c = cfg(); return !!(c.id && c.secret && siteUrl && encKey()); };
  function seal(obj) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', encKey(), iv), d = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]); return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.'); }
  function open(s) { try { const [iv, tag, d] = String(s).split('.').map(x => Buffer.from(x, 'base64')), c = crypto.createDecipheriv('aes-256-gcm', encKey(), iv); c.setAuthTag(tag); return JSON.parse(Buffer.concat([c.update(d), c.final()]).toString('utf8')); } catch (e) { return null; } }
  const ymd = ms => new Date(ms).toISOString().slice(0, 10);

  // The URL the browser is sent to so the athlete can authorise Cadence Club. The state is a signed
  // token carrying a nonce; the callback verifies it and claims the nonce once in Redis.
  function connectUrl(extra = {}) {
    if (!configured()) throw new HttpError(503, 'Intervals.icu is not configured yet.');
    const nonce = Math.random().toString(36).slice(2) + now().toString(36);
    const state = signState({ ...extra, nonce });   // extra (e.g. a Cadence customer's email) rides in the signed state
    return `${AUTH}/authorize?${new URLSearchParams({ client_id: cfg().id, redirect_uri: cfg().redirect, scope: SCOPE, state })}`;
  }

  // Intervals.icu sends the athlete back here with a code; the state says who started it.
  // Returns 'ok', 'denied', 'expired' or 'failed'. The code must be exchanged within 2 minutes;
  // the redirect lands here at once, so the exchange always happens inside that window.
  async function callback(query = {}) {
    if (!configured()) return 'failed';
    if (query.error) return 'denied';
    const st = readState(String(query.state || ''));
    if (!st || !st.nonce) return 'expired';
    const [fresh] = await redis([['SET', K.oauth(st.nonce), '1', 'EX', 900, 'NX']]);
    if (fresh !== 'OK') return 'expired';   // each connect link works once
    try {
      const c = cfg();
      const r = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, code: String(query.code || '') }), signal: AbortSignal.timeout(6000) });
      if (!r.ok) return 'failed';
      const t = await r.json().catch(() => ({}));
      const athlete = t.athlete || {};
      const id = String(athlete.id || '');
      if (!t.access_token || !id) return 'failed';
      await redis([['SET', K.token(id), seal({ access: t.access_token, scope: t.scope || '', name: String(athlete.name || ''), at: new Date(now()).toISOString() })], ['SET', K.last, id]]);
      if (st.email && onConnect) { try { await onConnect(String(st.email), id); } catch (e) { /* linking the customer is best-effort; the token is stored */ } }
      return 'ok';
    } catch (e) { return 'failed'; }
  }

  async function storedToken(athleteId) {
    const [raw] = await redis([['GET', K.token(String(athleteId))]]);
    const rec = raw ? open(raw) : null;
    return rec && rec.access ? rec : null;
  }
  async function lastAthlete() {
    const [id] = await redis([['GET', K.last]]);
    return id ? String(id) : '';
  }

  // "Verify my data": read the last 7 days of wellness for the most recently connected athlete
  // and report whether recent data exists. Slice 1 is verified against this: it confirms the token
  // works and which wellness fields (ctl, atl, spo2) Intervals.icu actually returns. The endpoint
  // is unauthenticated by design (Cadence customers have no club account), so it never accepts an
  // athlete id from the caller — it only ever reports the most recently connected athlete.
  async function verify(query = {}) {
    const athleteId = await lastAthlete();
    const empty = { connected: false, hasData: false, days: 0, latest: null, fields: { ctl: false, atl: false, spo2: false } };
    if (!athleteId) return empty;
    const tok = await storedToken(athleteId);
    if (!tok) return { ...empty, athleteId };
    const newest = ymd(now()), oldest = ymd(now() - 6 * 86400000);
    const r = await fetchImpl(`${API()}/athlete/0/wellness?${new URLSearchParams({ oldest, newest })}`, { headers: { Authorization: `Bearer ${tok.access}` }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Intervals.icu answered ${r.status}`);
    const list = await r.json().catch(() => []);
    const days = Array.isArray(list) ? list : [];
    const latest = days.length ? days.reduce((a, b) => String(b.id || '') > String(a.id || '') ? b : a) : null;
    const has = f => !!(latest && latest[f] !== undefined && latest[f] !== null);
    return { connected: true, athleteId, athleteName: tok.name || '', hasData: days.length > 0, days: days.length, latest: latest ? String(latest.id || '') : null, fields: { ctl: has('ctl'), atl: has('atl'), spo2: has('spo2') } };
  }

  const routes = {
    'GET /api/intervals/status': async req => {
      const id = await lastAthlete();
      const tok = id ? await storedToken(id) : null;
      // Open to Cadence customers, who have no club account, so who is connected is shown to staff only.
      return { configured: configured(), connected: !!tok, ...(isStaff(req) ? { athleteId: id || null, athleteName: tok ? tok.name || '' : '' } : {}) };
    },
    'GET /api/intervals/verify': async (req, body, query) => { const v = await verify(query || {}); if (!isStaff(req)) { delete v.athleteId; delete v.athleteName; } return v; },
  };
  return { routes, connectUrl, callback, verify, configured, storedToken, lastAthlete, redirectUrl: () => cfg().redirect };
};
