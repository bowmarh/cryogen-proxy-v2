'use strict';
// Garmin + Apple Health + Android Health Connect + Huawei Health for the
// club coach and Cadence subscribers.
//
// Garmin: the Health API is partner-gated (Garmin Connect Developer
// Program approval; no self-serve key). Until Rick is approved and sets
// GARMIN_CLIENT_ID/GARMIN_CLIENT_SECRET (club) and/or
// CADENCE_GARMIN_CLIENT_ID/CADENCE_GARMIN_CLIENT_SECRET (Cadence, separate
// app) in the club hPanel env, status honestly reports configured:false
// and connect is 503 — nothing pretends to be connected. Once configured
// this speaks OAuth 2.0 + PKCE (authorize connect.garmin.com/oauth2Confirm,
// token diauth.garmin.com/di-oauth2-service/oauth/token), requests a
// 14-day backfill, and ingests push/ping webhooks. Only sleep hours/score
// and steps aggregates are kept; HRV, heart rate and raw payloads are
// discarded here and never stored, logged or returned. Tokens are
// AES-256-GCM sealed, never staff-visible. Redirect URIs to register:
//   club:    https://club.cryogen.team/api/garmin/callback
//   Cadence: https://cadenceclub.coach/api/garmin/callback (static bridge
//            in bowmarh/cadenceclub api/garmin/.htaccess -> club engine)
// Webhook URLs to register in the Garmin portal (push + ping, sleeps and
// dailies): https://club.cryogen.team/api/garmin/webhook and
// https://club.cryogen.team/api/cadence/garmin/webhook. If
// GARMIN_WEBHOOK_SECRET / CADENCE_GARMIN_WEBHOOK_SECRET is set, webhooks
// must carry it in the x-garmin-webhook-secret header.
//
// Whoop + Polar: standard OAuth 2.0 authorization-code connects (separate
// app per product). Whoop scopes are read:recovery + read:sleep + offline
// (offline = refresh token; Whoop requires an 8-character state); Polar
// AccessLink has the single accesslink.read_all scope, the user must be
// registered (POST /v3/users) before data reads, and de-registering
// (DELETE /v3/users/{id}) revokes the token. Whoop disconnect revokes via
// DELETE /developer/v2/user/access. Only recovery/readiness score, sleep
// hours/score and Polar Nightly Recharge status aggregates are kept; HRV,
// heart rate, SpO2, temperature, breathing and raw payloads are discarded
// here and never stored, logged or returned. Tokens AES-256-GCM sealed,
// never staff-visible. Off until WHOOP_*/POLAR_* (club) and
// CADENCE_WHOOP_*/CADENCE_POLAR_* (Cadence) are set in the club hPanel env.
// Redirect URIs to register:
//   club:    https://club.cryogen.team/api/whoop/callback
//            https://club.cryogen.team/api/polar/callback
//   Cadence: https://cadenceclub.coach/api/whoop/callback
//            https://cadenceclub.coach/api/polar/callback (static bridges
//            in bowmarh/cadenceclub api/whoop|polar/.htaccess -> club engine)
//
// Huawei Health (Health Service Kit): HUAWEI ID OAuth 2.0 authorization
// code (authorize oauth-login.cloud.huawei.com/oauth2/v3/authorize, token
// .../oauth2/v3/token, access_type=offline for a refresh token), scope
// openid + https://www.huawei.com/healthkit/sleep.read only — no heart
// rate/HRV scope is requested. Sleep records are read from
// health-api.cloud.huawei.com/healthkit/v2/healthRecords
// (dataType com.huawei.health.record.sleep, x-client-id header); only
// sleep hours/score aggregates are kept, HRV/heart-rate/SpO2 fields in
// the payload are discarded. Huawei approval is manual and test scopes
// cap at 100 users until verification, so until Rick is approved and sets
// HUAWEI_CLIENT_ID/HUAWEI_CLIENT_SECRET (club) and/or
// CADENCE_HUAWEI_CLIENT_ID/CADENCE_HUAWEI_CLIENT_SECRET (Cadence, separate
// app) in the club hPanel env, status honestly reports configured:false
// and connect is 503. Tokens AES-256-GCM sealed, never staff-visible.
// Disconnect deletes tokens/aggregates here; Huawei has no documented
// server revoke call in this scaffold, so riders can also revoke in
// Huawei Health > Me > Privacy management > Data sharing and
// authorization (the consent text says so). Redirect URIs to register:
//   club:    https://club.cryogen.team/api/huawei/callback
//   Cadence: https://cadenceclub.coach/api/huawei/callback (static bridge
//            in bowmarh/cadenceclub api/huawei/.htaccess -> club engine)
//
// Android Health Connect has no web API either (on-device only), so like
// Apple this is a guided token intake: the rider/subscriber consents
// separately, gets a personal token shown once (only its SHA-256 hash is
// stored, audience-scoped), and an Android automation/export app they
// control (e.g. Tasker/MacroDroid/HTTP Shortcuts reading Health Connect,
// or a manual paste import in the card) POSTs daily sleep/readiness
// aggregates. HRV fields, if sent, are ignored and never stored.
// Disconnect deletes token hash and aggregates; a test-sync ping
// ({test:true}) proves the token and stores nothing.
//
// Apple Health has no web API, so this is a Shortcut intake: the rider /
// subscriber explicitly consents, gets a personal token shown once (only
// its SHA-256 hash is stored), and an iOS Shortcut POSTs daily sleep
// hours + steps to the intake endpoint. Disconnect deletes token hash and
// aggregates. HRV fields, if sent, are ignored.
//
// Easier setup, honestly labelled: iOS only imports *signed* .shortcut
// files, and signing needs a Mac signed into iCloud (`shortcuts sign
// --mode anyone`) — this Linux server cannot sign one, and embedding a
// rider's token in a shared iCloud link would publish it to anyone with
// the link. So there are two routes, never blurred together:
//   1. One-tap install, only if Rick creates ONE shared Shortcut on his
//      iPhone/Mac (no token inside it; an import question asks each rider
//      for their own token) and shares its iCloud link into
//      APPLE_SHORTCUT_ICLOUD_URL (club) / CADENCE_APPLE_SHORTCUT_ICLOUD_URL
//      (Cadence, separate Shortcut posting to the Cadence intake). The
//      card then shows that install link + QR.
//   2. Until then: guided 3-step copy-paste setup with a Shortcuts
//      deep link, copy buttons, a QR of the rider's own setup text and a
//      personal setup-file download. The token appears only in the
//      connect response (shown once, own download/QR only) — never in
//      status, never stored in plain text. A test-sync ping
//      ({test:true}) proves the token works and stores nothing.
const crypto = require('crypto');
const qr = require('./qr'); // own QR encoder: a token-bearing QR is never sent to an outside QR service

const AUTHORIZE_URL = 'https://connect.garmin.com/oauth2Confirm';
const TOKEN_URL = 'https://diauth.garmin.com/di-oauth2-service/oauth/token';
const API_BASE = 'https://apis.garmin.com/wellness-api/rest';
const USER_AGENT = 'CRYO-GEN/1.0 (+https://club.cryogen.team)';
const ACTIVE = new Set(['active', 'trialing']);
const GARMIN_CONSENT = 'I explicitly consent to connecting my Garmin account so my coach can use sleep and steps aggregates only. I understand HRV and raw Garmin data are never stored, tokens are encrypted and never shown to staff, connecting is optional, and I can disconnect at any time, which deletes the stored tokens and aggregates.';
const WHOOP_CONSENT = 'I explicitly consent to connecting my Whoop account so my coach can use recovery score and sleep aggregates only (read:recovery and read:sleep scopes). I understand HRV and raw Whoop data are never stored, tokens are encrypted and never shown to staff, connecting is optional, and I can disconnect at any time, which deletes the stored tokens and aggregates and revokes access at Whoop.';
const POLAR_CONSENT = 'I explicitly consent to connecting my Polar account so my coach can use sleep and Nightly Recharge status aggregates only. I understand Polar AccessLink grants a single read scope, but HRV, heart rate and raw Polar data are never stored, tokens are encrypted and never shown to staff, connecting is optional, and I can disconnect at any time, which deletes the stored tokens and aggregates and de-registers me at Polar, revoking access.';
const HUAWEI_CONSENT = 'I explicitly consent to connecting my Huawei Health account so my coach can use sleep aggregates only (openid and healthkit/sleep.read scopes; no heart-rate or HRV scope). I understand HRV and raw Huawei data are never stored, tokens are encrypted and never shown to staff, connecting is optional, and I can disconnect at any time, which deletes the stored tokens and aggregates here — I can also revoke access in Huawei Health privacy settings.';
const HEALTH_CONNECT_CONSENT = 'I explicitly consent to sending daily sleep and readiness aggregates from Android Health Connect via my own automation or manual import so my coach can use those aggregates only. I understand Health Connect has no web API, HRV is never stored, my intake token is stored only as a hash, this is optional, and I can disconnect at any time, which deletes the token and aggregates.';
const HEALTH_CONNECT_INSTRUCTIONS = [
  'Tap "Get my Health Connect token" below and copy your one-time token and intake URL.',
  'Health Connect lives on your Android phone with no web API, so use an automation/export app you control that can read Health Connect sleep (e.g. Tasker, MacroDroid or HTTP Shortcuts with a Health Connect reader): schedule a daily HTTP POST to the intake URL with the Authorization header and JSON body shown — use the copy buttons so nothing is mistyped. Only send sleep hours/score and readiness if your app provides it; do not send HRV (it is ignored and never stored). No automation app? Use the manual import box in this card to paste a day at a time.',
  'Run it once, come back here and tap "Test sync" to prove the token works, then let it run daily (e.g. 08:00). Your token is shown once — if you lose it, get a new token (the old one stops working).',
];
const APPLE_CONSENT = 'I explicitly consent to sending daily sleep hours and steps from Apple Health via my own iOS Shortcut so my coach can use those aggregates only. I understand HRV is never stored, my intake token is stored only as a hash, this is optional, and I can disconnect at any time, which deletes the token and aggregates.';
const APPLE_SHORTCUT_NAME = 'CRYO-GEN Apple Health';
const APPLE_INSTRUCTIONS = [
  'Tap "Get my Shortcut token" below, then tap Install Shortcut if an install button is shown — or tap "Open Shortcuts" and create a new shortcut named "' + APPLE_SHORTCUT_NAME + '".',
  'In the Shortcut, add "Find Health Samples" for Sleep Analysis (last night, sum the duration in hours) and "Find Health Samples" for Steps (today, sum them), then "Get Contents of URL": POST to your intake URL with the Authorization header and JSON body shown — use the copy buttons so nothing is mistyped. If the installed Shortcut asks for your token, paste it there.',
  'Run the Shortcut once, come back here and tap "Test sync" to prove it arrived, then add a daily Automation (e.g. 08:00) in Shortcuts to run it every morning. Your token is shown once — if you lose it, get a new token (the old one stops working).',
];

module.exports = function createWearables({ redis, HttpError, memberFromRequest, customers = null,
  signState, readState, fetchImpl = (...a) => fetch(...a), env = process.env, now = () => Date.now() }) {
  const clean = v => String(v || '').trim();
  const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
  const normEmail = e => clean(e).toLowerCase();
  const r1 = x => Math.round(x * 10) / 10;
  const ymd = ms => new Date(ms).toISOString().slice(0, 10);
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  let cachedKey;
  const encKey = () => {
    if (cachedKey !== undefined) return cachedKey;
    const s = env.AUTH_ENC_KEY || env.ADMIN_PASSWORD || '';
    cachedKey = s ? crypto.scryptSync(s, 'wearables', 32, { N: 16384, r: 8, p: 1 }) : null;
    return cachedKey;
  };
  function seal(obj) {
    const key = encKey(); if (!key) throw new HttpError(503, 'Secure storage is not configured yet.');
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

  // audience: 'club' (owner = zwid) | 'cadence' (owner = sha256(email))
  const AUD = {
    club: {
      garminCfg: () => ({ id: clean(env.GARMIN_CLIENT_ID), secret: clean(env.GARMIN_CLIENT_SECRET),
        webhookSecret: clean(env.GARMIN_WEBHOOK_SECRET),
        redirect: clean(env.GARMIN_REDIRECT_URI) || 'https://club.cryogen.team/api/garmin/callback' }),
      notConfigured: 'Garmin is not configured yet. It needs Garmin Connect Developer Program approval first, then GARMIN_CLIENT_ID and GARMIN_CLIENT_SECRET in hPanel and a redeploy. Nothing is connected.',
      garminStore: 'cg:coach:garmin', appleStore: 'cg:coach:apple', whoopStore: 'cg:coach:whoop', polarStore: 'cg:coach:polar', huaweiStore: 'cg:coach:huawei', healthConnectStore: 'cg:coach:health-connect',
      intakeUrl: 'https://club.cryogen.team/api/apple-health/intake', hcIntakeUrl: 'https://club.cryogen.team/api/health-connect/intake',
      shortcutEnv: 'APPLE_SHORTCUT_ICLOUD_URL',
    },
    cadence: {
      garminCfg: () => ({ id: clean(env.CADENCE_GARMIN_CLIENT_ID), secret: clean(env.CADENCE_GARMIN_CLIENT_SECRET),
        webhookSecret: clean(env.CADENCE_GARMIN_WEBHOOK_SECRET),
        redirect: clean(env.CADENCE_GARMIN_REDIRECT_URI) || 'https://cadenceclub.coach/api/garmin/callback' }),
      notConfigured: 'Garmin is not configured yet. It needs Garmin Connect Developer Program approval first, then CADENCE_GARMIN_CLIENT_ID and CADENCE_GARMIN_CLIENT_SECRET in the club hPanel env and a redeploy. Nothing is connected.',
      garminStore: 'cg:cadence:garmin', appleStore: 'cg:cadence:apple', whoopStore: 'cg:cadence:whoop', polarStore: 'cg:cadence:polar', huaweiStore: 'cg:cadence:huawei', healthConnectStore: 'cg:cadence:health-connect',
      intakeUrl: 'https://club.cryogen.team/api/cadence/apple-health/intake', hcIntakeUrl: 'https://club.cryogen.team/api/cadence/health-connect/intake',
      shortcutEnv: 'CADENCE_APPLE_SHORTCUT_ICLOUD_URL',
    },
  };
  const garminConfigured = aud => { const c = AUD[aud].garminCfg(); return !!(c.id && c.secret && encKey()); };

  async function getRec(store, owner) {
    const [raw] = await redis([['HGET', store, String(owner)]]);
    return raw ? open(raw) : null;
  }
  async function putRec(store, owner, rec) { await redis([['HSET', store, String(owner), seal(rec)]]); }
  async function delRec(store, owner) { await redis([['HDEL', store, String(owner)]]); }

  function summariseDays(days) { // { 'YYYY-MM-DD': {sleepHours?, sleepScore?, steps?} }
    const entries = Object.entries(days || {}).filter(([d]) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort((a, b) => a[0].localeCompare(b[0])).slice(-7);
    if (!entries.length) return null;
    const agg = field => {
      const vals = entries.map(([, v]) => num(v && v[field])).filter(v => v !== null);
      return vals.length ? { latest: r1(vals[vals.length - 1]), average: r1(vals.reduce((a, b) => a + b, 0) / vals.length), days: vals.length } : null;
    };
    return { readiness: agg('readiness'), rechargeStatus: agg('rechargeStatus'), sleepHours: agg('sleepHours'), sleepScore: agg('sleepScore'), steps: agg('steps'), days: entries.length };
  }
  function mergeDays(rec, incoming) {
    rec.days = rec.days || {};
    for (const [day, vals] of Object.entries(incoming || {})) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const cur = rec.days[day] || {};
      for (const f of ['readiness', 'rechargeStatus', 'sleepHours', 'sleepScore', 'steps']) {
        const v = num(vals && vals[f]);
        if (v !== null) cur[f] = f === 'steps' ? Math.round(v) : r1(v);
      }
      if (Object.keys(cur).length) rec.days[day] = cur;
    }
    const keys = Object.keys(rec.days).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - 42))) delete rec.days[k];
    rec.lastSyncAt = new Date(now()).toISOString();
    return rec;
  }

  // ---- Garmin OAuth -------------------------------------------------------
  async function garminConnect(aud, owner, consentOk) {
    if (!garminConfigured(aud)) throw new HttpError(503, AUD[aud].notConfigured);
    if (!consentOk) throw new HttpError(400, 'Tick the separate Garmin consent to connect.');
    const nonce = crypto.randomBytes(24).toString('base64url');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const pending = { aud, owner: String(owner), verifier, consentAt: new Date(now()).toISOString() };
    const [ok] = await redis([['SET', `cg:garmin:oauth:${nonce}`, seal(pending), 'EX', 600, 'NX']]);
    if (ok !== 'OK') throw new HttpError(502, 'Garmin connection could not be started. Try again.');
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', AUD[aud].garminCfg().id);
    url.searchParams.set('redirect_uri', AUD[aud].garminCfg().redirect);
    url.searchParams.set('state', aud === 'club' && signState ? signState({ nonce }) : nonce);
    url.searchParams.set('code_challenge', crypto.createHash('sha256').update(verifier).digest('base64url'));
    url.searchParams.set('code_challenge_method', 'S256');
    return { authorizeUrl: url.toString() };
  }
  async function garminToken(aud, params) {
    const c = AUD[aud].garminCfg();
    let r;
    try {
      r = await fetchImpl(TOKEN_URL, { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': USER_AGENT },
        body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, ...params }).toString(),
        signal: AbortSignal.timeout(8000) });
    } catch (e) { throw new HttpError(502, 'Garmin could not be reached just now.'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) throw new HttpError(400, 'Garmin did not confirm that connection.');
    return { accessToken: data.access_token, refreshToken: data.refresh_token || null,
      expiresAt: new Date(now() + Math.max(60, Number(data.expires_in) || 86400) * 1000).toISOString() };
  }
  async function garminApi(aud, rec, path) {
    const r = await fetchImpl(`${API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${rec.accessToken}`, Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(8000) });
    return r;
  }
  async function garminCallback(aud, query = {}) {
    if (!garminConfigured(aud)) return 'not_configured';
    if (query.error) return 'denied';
    let nonce = clean(query.state);
    if (aud === 'club' && readState) { const st = readState(nonce); nonce = st && st.nonce ? st.nonce : ''; }
    if (!nonce || !query.code) return 'expired';
    const [fresh] = await redis([['SET', `cg:garmin:oauth-used:${nonce}`, '1', 'EX', 900, 'NX']]);
    if (fresh !== 'OK') return 'expired';
    const [raw] = await redis([['GET', `cg:garmin:oauth:${nonce}`]]);
    await redis([['DEL', `cg:garmin:oauth:${nonce}`]]).catch(() => {});
    const pending = raw ? open(raw) : null;
    if (!pending || pending.aud !== aud || !pending.owner || !pending.verifier) return 'expired';
    if (aud === 'club' && !(await coachConsent(pending.owner))) return 'consent_required';
    try {
      const tokens = await garminToken(aud, { grant_type: 'authorization_code', code: String(query.code),
        redirect_uri: AUD[aud].garminCfg().redirect, code_verifier: pending.verifier });
      const rec = { ...tokens, consent: true, consentAt: pending.consentAt,
        connectedAt: new Date(now()).toISOString(), days: {}, garminUserId: null };
      try { // map Garmin userId -> owner so push webhooks find their rider
        const r = await garminApi(aud, rec, '/user/id');
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.userId) {
          rec.garminUserId = String(d.userId);
          await redis([['HSET', 'cg:garmin:users', `${aud}:${rec.garminUserId}`, pending.owner]]);
        }
      } catch (e) { /* webhook mapping can be repaired on reconnect */ }
      await putRec(AUD[aud].garminStore, pending.owner, rec);
      // Best-effort 14-day backfill; Garmin delivers it to the webhook.
      const end = Math.floor(now() / 1000), start = end - 14 * 86400;
      for (const type of ['sleeps', 'dailies']) {
        try { await garminApi(aud, rec, `/backfill/${type}?summaryStartTimeInSeconds=${start}&summaryEndTimeInSeconds=${end}`); } catch (e) { /* optional */ }
      }
      return 'ok';
    } catch (e) { return 'failed'; }
  }
  // Push payloads carry summaries; ping payloads carry a callbackURL to
  // fetch with the owner's token. Aggregates only either way.
  function garminDaysFrom(payload) {
    const out = {};
    const dayOf = item => {
      if (item && typeof item.calendarDate === 'string') return item.calendarDate;
      const t = num(item && (item.startTimeInSeconds || item.summaryStartTimeInSeconds));
      return t ? ymd(t * 1000) : null;
    };
    for (const s of Array.isArray(payload && payload.sleeps) ? payload.sleeps : []) {
      const day = dayOf(s); if (!day || !s || s.callbackURL) continue;
      const secs = num(s.durationInSeconds);
      const score = num(s.overallSleepScore && s.overallSleepScore.value) ?? num(s.sleepScore);
      out[day] = { ...(out[day] || {}),
        ...(secs && secs > 0 && secs <= 86400 ? { sleepHours: secs / 3600 } : {}),
        ...(score !== null ? { sleepScore: Math.min(100, Math.max(0, score)) } : {}) };
    }
    for (const d of Array.isArray(payload && payload.dailies) ? payload.dailies : []) {
      const day = dayOf(d); if (!day || !d || d.callbackURL) continue;
      const steps = num(d.steps);
      if (steps !== null && steps >= 0 && steps <= 200000) out[day] = { ...(out[day] || {}), steps };
    }
    // hrv / stress / heart-rate sections are deliberately not read.
    return out;
  }
  async function garminWebhook(aud, payload, headerSecret) {
    const want = AUD[aud].garminCfg().webhookSecret;
    if (want) {
      const got = Buffer.from(clean(headerSecret)), exp = Buffer.from(want);
      if (got.length !== exp.length || !crypto.timingSafeEqual(got, exp)) throw new HttpError(401, 'Bad webhook secret.');
    }
    let accepted = 0;
    const items = [];
    for (const type of ['sleeps', 'dailies']) {
      for (const item of Array.isArray(payload && payload[type]) ? payload[type] : []) items.push({ type, item });
    }
    const byUser = new Map();
    for (const { type, item } of items) {
      if (!item || !item.userId) continue;
      const uid = String(item.userId);
      if (!byUser.has(uid)) byUser.set(uid, { sleeps: [], dailies: [] });
      byUser.get(uid)[type].push(item);
    }
    for (const [uid, grouped] of byUser) {
      const [owner] = await redis([['HGET', 'cg:garmin:users', `${aud}:${uid}`]]);
      if (!owner) continue; // unknown / disconnected user: drop, store nothing
      const rec = await getRec(AUD[aud].garminStore, owner);
      if (!rec || rec.consent !== true) continue;
      let days = garminDaysFrom(grouped);
      for (const type of ['sleeps', 'dailies']) { // ping: fetch the callback
        for (const item of grouped[type]) {
          if (!item.callbackURL || !/^https:\/\/[a-z0-9.-]*garmin\.com\//i.test(item.callbackURL)) continue;
          try {
            const r = await fetchImpl(item.callbackURL, {
              headers: { Authorization: `Bearer ${rec.accessToken}`, Accept: 'application/json', 'User-Agent': USER_AGENT },
              signal: AbortSignal.timeout(8000) });
            const data = await r.json().catch(() => null);
            if (r.ok && Array.isArray(data)) days = { ...days, ...garminDaysFrom({ [type]: data }) };
          } catch (e) { /* ping fetch is best-effort */ }
        }
      }
      if (Object.keys(days).length) { await putRec(AUD[aud].garminStore, owner, mergeDays(rec, days)); accepted++; }
    }
    // Deregistration notices: Garmin tells us the user revoked access.
    for (const d of Array.isArray(payload && payload.deregistrations) ? payload.deregistrations : []) {
      if (!d || !d.userId) continue;
      const [owner] = await redis([['HGET', 'cg:garmin:users', `${aud}:${d.userId}`]]);
      if (owner) { await delRec(AUD[aud].garminStore, owner); await redis([['HDEL', 'cg:garmin:users', `${aud}:${d.userId}`]]); }
    }
    return { ok: true, accepted };
  }
  // In-app admin setup guide: exact redirect to register + env names to set
  // in hPanel. Names only — secret values never appear here.
  function garminSetupGuide(aud) {
    const club = aud === 'club', pre = club ? '' : 'CADENCE_';
    const redirectUri = AUD[aud].garminCfg().redirect;
    const webhookUrl = club ? 'https://club.cryogen.team/api/garmin/webhook'
      : 'https://club.cryogen.team/api/cadence/garmin/webhook';
    return { provider: 'garmin', label: 'Garmin',
      portalLabel: 'Garmin Connect Developer Program',
      portalUrl: 'https://developer.garmin.com/gc-developer-program/',
      redirectUri, webhookUrl,
      envNames: [pre + 'GARMIN_CLIENT_ID', pre + 'GARMIN_CLIENT_SECRET',
        pre + 'GARMIN_WEBHOOK_SECRET (optional)', pre + 'GARMIN_REDIRECT_URI (optional override — leave unset to use the redirect below)'],
      steps: [
        'Garmin is partner-gated, not self-serve: apply to the Garmin Connect Developer Program (Health API, sleeps + dailies) and wait for approval. Nothing connects until then.',
        'In the Garmin developer portal create the ' + (club ? 'club' : 'Cadence (separate app)') + ' app and register this exact redirect URI: ' + redirectUri,
        'Register push + ping webhook URLs (sleeps and dailies): ' + webhookUrl,
        'In hPanel (club site env) set ' + pre + 'GARMIN_CLIENT_ID and ' + pre + 'GARMIN_CLIENT_SECRET' +
          ' (plus ' + pre + 'GARMIN_WEBHOOK_SECRET if you set a webhook secret), then redeploy. Never paste the secret into chat or the app.',
        'Come back here: the card switches to Connect Garmin. Connect with a test account and check sleep/steps aggregates arrive.',
      ] };
  }
  async function garminStatus(aud, owner, coachOk) {
    const rec = owner ? await getRec(AUD[aud].garminStore, owner) : null;
    const connected = !!(rec && rec.consent === true && rec.accessToken);
    return { provider: 'garmin', configured: garminConfigured(aud), connected,
      coachConsent: coachOk === undefined ? undefined : !!coachOk, hrvStored: false,
      consentText: GARMIN_CONSENT, setupGuide: garminSetupGuide(aud),
      connectedAt: connected ? rec.connectedAt || null : null,
      aggregates: connected ? summariseDays(rec.days) : null,
      detail: !garminConfigured(aud) ? AUD[aud].notConfigured
        : connected ? 'Connected. Sleep and steps aggregates help your coach; HRV and raw Garmin data are never stored, and tokens are encrypted and never shown to staff.'
        : 'Connect Garmin so your coach can use sleep and steps aggregates. HRV and raw Garmin data are never stored.' };
  }
  async function garminDisconnect(aud, owner) {
    const rec = await getRec(AUD[aud].garminStore, owner);
    await delRec(AUD[aud].garminStore, owner); // delete first, always
    if (rec && rec.garminUserId) await redis([['HDEL', 'cg:garmin:users', `${aud}:${rec.garminUserId}`]]).catch(() => {});
    let deregistered = false;
    if (rec && rec.accessToken && garminConfigured(aud)) {
      try { const r = await fetchImpl(`${API_BASE}/user/registration`, { method: 'DELETE',
        headers: { Authorization: `Bearer ${rec.accessToken}`, 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(5000) }); deregistered = !!r.ok; } catch (e) { /* best-effort */ }
    }
    return { disconnected: !!rec, deregistered, ...(await garminStatus(aud, owner)) };
  }

  // ---- Apple Health Shortcut intake --------------------------------------
  // Only a genuine shared-shortcut iCloud link counts as a one-tap install;
  // anything else in the env is ignored rather than shown as installable.
  function appleInstallUrl(aud) {
    const raw = clean(env[AUD[aud].shortcutEnv]);
    return /^https:\/\/www\.icloud\.com\/shortcuts\/[A-Za-z0-9_-]+$/.test(raw) ? raw : null;
  }
  // Guided setup. With a token (connect response only) it carries the
  // copy-paste block, the rider's own QR and their personal download text.
  // Without one (status) it carries no token at all — only the public
  // install link/QR when Rick has shared a Shortcut.
  function appleSetup(aud, token) {
    const intakeUrl = AUD[aud].intakeUrl;
    const installUrl = appleInstallUrl(aud);
    const authorization = 'Bearer ' + (token || '<your token>');
    const jsonBody = '{"date":"YYYY-MM-DD","sleepHours":<hours>,"steps":<steps>}';
    const setupText = token ? [
      APPLE_SHORTCUT_NAME + ' — your personal setup (keep private: it contains your token)',
      'Apple Health has no web API; your own iOS Shortcut sends daily sleep hours + steps. HRV is never stored.',
      '', '1. ' + APPLE_INSTRUCTIONS[0], '2. ' + APPLE_INSTRUCTIONS[1], '3. ' + APPLE_INSTRUCTIONS[2], '',
      'Intake URL: ' + intakeUrl,
      'Header: Authorization: ' + authorization,
      'JSON body: ' + jsonBody,
      'Test ping (stores nothing): POST the intake URL with the same header and body {"test":true}.',
    ].join('\n') : null;
    let qrSvg = null, qrKind = null;
    try {
      if (token) { // compact own-device transfer (desktop screen -> iPhone camera); treat like a password
        qrSvg = qr.svg([APPLE_SHORTCUT_NAME, 'POST ' + intakeUrl, 'Authorization: ' + authorization, jsonBody].join('\n'), { size: 180 });
        qrKind = 'own-token-setup';
      } else if (installUrl) { qrSvg = qr.svg(installUrl, { size: 180 }); qrKind = 'install-link'; }
    } catch (e) { qrSvg = null; qrKind = null; }
    return {
      shortcutName: APPLE_SHORTCUT_NAME,
      steps: APPLE_INSTRUCTIONS,
      honestNote: 'Apple Health has no web API, so there is no "Connect Apple" button like Oura. Your own iOS Shortcut sends sleep hours and steps; HRV is never stored.',
      signedShortcut: installUrl
        ? { available: true, installUrl,
            note: 'One-tap install: this shared Shortcut contains no token — it asks for your own token when you add/run it. Never share a Shortcut or screenshot that contains your token.' }
        : { available: false, installUrl: null,
            note: 'No one-tap signed Shortcut yet, honestly: iOS only imports signed shortcuts and signing needs a Mac signed into iCloud, which this server cannot do — and your token must never be baked into a shared link. Use the guided 3-step copy-paste setup below (about two minutes). Admin: create the shared Shortcut once, share its iCloud link, and set ' + AUD[aud].shortcutEnv + ' to turn on one-tap install.' },
      deepLinks: { openShortcuts: 'shortcuts://', createShortcut: 'shortcuts://create-shortcut',
        runShortcut: 'shortcuts://run-shortcut?name=' + encodeURIComponent(APPLE_SHORTCUT_NAME) },
      copyPaste: { intakeUrl, authorization, jsonBody, testBody: '{"test":true}' },
      qrSvg, qrKind,
      downloadText: setupText, // own download only; null unless this is the one-time connect response
      testSync: { detail: 'Run your Shortcut once, then tap Test sync here. A test ping proves your token works and stores nothing; real runs show as "last received" below.' },
    };
  }
  async function appleConnect(aud, owner, consentOk) {
    if (!consentOk) throw new HttpError(400, 'Tick the separate Apple Health consent to connect.');
    if (!encKey()) throw new HttpError(503, 'Secure storage is not configured yet.');
    const prev = await getRec(AUD[aud].appleStore, owner);
    if (prev && prev.tokenHash) await redis([['HDEL', 'cg:apple:tokens', prev.tokenHash]]).catch(() => {});
    const token = 'ah_' + crypto.randomBytes(24).toString('base64url');
    const tokenHash = sha256(token);
    await putRec(AUD[aud].appleStore, owner, { consent: true, consentAt: new Date(now()).toISOString(),
      connectedAt: new Date(now()).toISOString(), tokenHash, days: (prev && prev.days) || {} });
    await redis([['HSET', 'cg:apple:tokens', tokenHash, `${aud}:${owner}`]]);
    return { token, intakeUrl: AUD[aud].intakeUrl, instructions: APPLE_INSTRUCTIONS,
      setup: appleSetup(aud, token),
      note: 'Copy this token now — it is shown once, in your own setup download/QR only, and stored only as a hash. Treat it like a password: do not share screenshots of it.' };
  }
  function appleDaysFrom(body) {
    const rows = Array.isArray(body && body.days) ? body.days.slice(0, 31) : [body || {}];
    const out = {};
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const day = typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? row.date : ymd(now());
      const sleep = num(row.sleepHours), steps = num(row.steps);
      const vals = {};
      if (sleep !== null && sleep > 0 && sleep <= 24) vals.sleepHours = sleep;
      if (steps !== null && steps >= 0 && steps <= 200000) vals.steps = steps;
      // hrv / heartRate fields are deliberately ignored.
      if (Object.keys(vals).length) out[day] = vals;
    }
    return out;
  }
  async function appleIntake(aud, token, body) {
    const t = clean(token);
    if (!t) throw new HttpError(401, 'Missing intake token.');
    const [ref] = await redis([['HGET', 'cg:apple:tokens', sha256(t)]]);
    if (!ref || !ref.startsWith(`${aud}:`)) throw new HttpError(401, 'That intake token is not valid.');
    const owner = ref.slice(aud.length + 1);
    if (aud === 'club' && !(await coachConsent(owner))) throw new HttpError(403, 'AI Coach consent is off, so nothing was stored.');
    const rec = await getRec(AUD[aud].appleStore, owner);
    if (!rec || rec.consent !== true || rec.tokenHash !== sha256(t)) throw new HttpError(401, 'That intake token is not valid.');
    if (body && body.test === true) // test-sync ping: proves the token, stores nothing
      return { ok: true, test: true, stored: false, hrvStored: false, lastSyncAt: rec.lastSyncAt || null,
        detail: 'Test sync OK — your token works. Nothing was stored; run the Shortcut for real to send sleep/steps.' };
    const days = appleDaysFrom(body);
    if (!Object.keys(days).length) throw new HttpError(400, 'Send sleepHours and/or steps (0-24h, 0-200000 steps), or {"test":true} for a test ping.');
    await putRec(AUD[aud].appleStore, owner, mergeDays(rec, days));
    return { ok: true, days: Object.keys(days).length, hrvStored: false };
  }
  async function appleStatus(aud, owner, coachOk) {
    const rec = owner ? await getRec(AUD[aud].appleStore, owner) : null;
    const connected = !!(rec && rec.consent === true && rec.tokenHash);
    return { provider: 'apple-health', configured: !!encKey(), connected,
      coachConsent: coachOk === undefined ? undefined : !!coachOk, hrvStored: false,
      consentText: APPLE_CONSENT, instructions: APPLE_INSTRUCTIONS, intakeUrl: AUD[aud].intakeUrl,
      setup: appleSetup(aud, null), // no token here, ever: shown once at connect only
      connectedAt: connected ? rec.connectedAt || null : null,
      lastSyncAt: connected ? rec.lastSyncAt || null : null,
      aggregates: connected ? summariseDays(rec.days) : null,
      detail: connected
        ? 'Shortcut intake is on. Sleep hours and steps aggregates help your coach; HRV is never stored. Disconnect deletes your token and aggregates.'
        : 'Apple Health has no web API, so Cadence/the club uses your own iOS Shortcut: consent, copy your one-time token, and set the Shortcut to POST sleep hours and steps daily.' };
  }
  async function appleDisconnect(aud, owner) {
    const rec = await getRec(AUD[aud].appleStore, owner);
    await delRec(AUD[aud].appleStore, owner);
    if (rec && rec.tokenHash) await redis([['HDEL', 'cg:apple:tokens', rec.tokenHash]]).catch(() => {});
    return { disconnected: !!rec, ...(await appleStatus(aud, owner)) };
  }


  // ---- Android Health Connect guided intake -------------------------------
  // No web API: same honest pattern as Apple, separate consent/token/store.
  function healthConnectSetup(aud, token) {
    const intakeUrl = AUD[aud].hcIntakeUrl;
    const authorization = 'Bearer ' + (token || '<your token>');
    const jsonBody = '{"date":"YYYY-MM-DD","sleepHours":<hours>,"sleepScore":<0-100>,"readiness":<0-100>}';
    let qrSvg = null;
    if (token) { try { qrSvg = qr.svg(['CRYO-GEN Health Connect', 'POST ' + intakeUrl, 'Authorization: ' + authorization].join('\n'), { size: 180 }); } catch (e) { qrSvg = null; } }
    return { steps: HEALTH_CONNECT_INSTRUCTIONS,
      honestNote: 'Android Health Connect has no web API, so there is no "Connect Health Connect" button like Oura. Your own Android automation (or the manual import box) sends sleep/readiness aggregates; HRV is never stored.',
      copyPaste: { intakeUrl, authorization, jsonBody, testBody: '{"test":true}' },
      qrSvg, qrKind: token ? 'own-token-setup' : null,
      downloadText: token ? ['CRYO-GEN Health Connect — your personal setup (keep private: it contains your token)',
        'Health Connect has no web API; your own Android automation sends daily sleep/readiness aggregates. HRV is never stored.', '',
        '1. ' + HEALTH_CONNECT_INSTRUCTIONS[0], '2. ' + HEALTH_CONNECT_INSTRUCTIONS[1], '3. ' + HEALTH_CONNECT_INSTRUCTIONS[2], '',
        'Intake URL: ' + intakeUrl, 'Header: Authorization: ' + authorization, 'JSON body: ' + jsonBody,
        'Test ping (stores nothing): POST the intake URL with the same header and body {"test":true}.'].join('\n') : null,
      testSync: { detail: 'Run your automation once, then tap Test sync here. A test ping proves your token works and stores nothing; real runs show as "last received" below.' } };
  }
  async function healthConnectConnect(aud, owner, consentOk) {
    if (!consentOk) throw new HttpError(400, 'Tick the separate Health Connect consent to connect.');
    if (!encKey()) throw new HttpError(503, 'Secure storage is not configured yet.');
    const prev = await getRec(AUD[aud].healthConnectStore, owner);
    if (prev && prev.tokenHash) await redis([['HDEL', 'cg:health-connect:tokens', prev.tokenHash]]).catch(() => {});
    const token = 'hc_' + crypto.randomBytes(24).toString('base64url');
    const tokenHash = sha256(token);
    await putRec(AUD[aud].healthConnectStore, owner, { consent: true, consentAt: new Date(now()).toISOString(),
      connectedAt: new Date(now()).toISOString(), tokenHash, days: (prev && prev.days) || {} });
    await redis([['HSET', 'cg:health-connect:tokens', tokenHash, `${aud}:${owner}`]]);
    return { token, intakeUrl: AUD[aud].hcIntakeUrl, instructions: HEALTH_CONNECT_INSTRUCTIONS,
      setup: healthConnectSetup(aud, token),
      note: 'Copy this token now — it is shown once, in your own setup download/QR only, and stored only as a hash. Treat it like a password: do not share screenshots of it.' };
  }
  function healthConnectDaysFrom(body) {
    const rows = Array.isArray(body && body.days) ? body.days.slice(0, 31) : [body || {}];
    const out = {};
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const day = typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? row.date : ymd(now());
      const vals = {};
      const sleep = num(row.sleepHours), score = num(row.sleepScore), readiness = num(row.readiness);
      if (sleep !== null && sleep > 0 && sleep <= 24) vals.sleepHours = sleep;
      if (score !== null && score >= 0 && score <= 100) vals.sleepScore = score;
      if (readiness !== null && readiness >= 0 && readiness <= 100) vals.readiness = readiness;
      // hrv / heartRate / steps fields are deliberately ignored: sleep/readiness only.
      if (Object.keys(vals).length) out[day] = vals;
    }
    return out;
  }
  async function healthConnectIntake(aud, token, body) {
    const t = clean(token);
    if (!t) throw new HttpError(401, 'Missing intake token.');
    const [ref] = await redis([['HGET', 'cg:health-connect:tokens', sha256(t)]]);
    if (!ref || !ref.startsWith(`${aud}:`)) throw new HttpError(401, 'That intake token is not valid.');
    const owner = ref.slice(aud.length + 1);
    if (aud === 'club' && !(await coachConsent(owner))) throw new HttpError(403, 'AI Coach consent is off, so nothing was stored.');
    const rec = await getRec(AUD[aud].healthConnectStore, owner);
    if (!rec || rec.consent !== true || rec.tokenHash !== sha256(t)) throw new HttpError(401, 'That intake token is not valid.');
    if (body && body.test === true)
      return { ok: true, test: true, stored: false, hrvStored: false, lastSyncAt: rec.lastSyncAt || null,
        detail: 'Test sync OK — your token works. Nothing was stored; run your automation for real to send sleep/readiness.' };
    const days = healthConnectDaysFrom(body);
    if (!Object.keys(days).length) throw new HttpError(400, 'Send sleepHours (0-24), sleepScore and/or readiness (0-100), or {"test":true} for a test ping.');
    await putRec(AUD[aud].healthConnectStore, owner, mergeDays(rec, days));
    return { ok: true, days: Object.keys(days).length, hrvStored: false };
  }
  async function healthConnectStatus(aud, owner, coachOk) {
    const rec = owner ? await getRec(AUD[aud].healthConnectStore, owner) : null;
    const connected = !!(rec && rec.consent === true && rec.tokenHash);
    return { provider: 'health-connect', configured: !!encKey(), connected,
      coachConsent: coachOk === undefined ? undefined : !!coachOk, hrvStored: false,
      consentText: HEALTH_CONNECT_CONSENT, instructions: HEALTH_CONNECT_INSTRUCTIONS, intakeUrl: AUD[aud].hcIntakeUrl,
      setup: healthConnectSetup(aud, null),
      connectedAt: connected ? rec.connectedAt || null : null,
      lastSyncAt: connected ? rec.lastSyncAt || null : null,
      aggregates: connected ? summariseDays(rec.days) : null,
      detail: connected
        ? 'Health Connect intake is on. Sleep/readiness aggregates help your coach; HRV is never stored. Disconnect deletes your token and aggregates.'
        : 'Android Health Connect has no web API, so Cadence/the club uses your own Android automation or manual import: consent, copy your one-time token, and POST sleep/readiness aggregates daily.' };
  }
  async function healthConnectDisconnect(aud, owner) {
    const rec = await getRec(AUD[aud].healthConnectStore, owner);
    await delRec(AUD[aud].healthConnectStore, owner);
    if (rec && rec.tokenHash) await redis([['HDEL', 'cg:health-connect:tokens', rec.tokenHash]]).catch(() => {});
    return { disconnected: !!rec, ...(await healthConnectStatus(aud, owner)) };
  }


  // ---- Whoop + Polar + Huawei OAuth -------------------------------------------------
  const PROVIDERS = {
    whoop: { label: 'Whoop', scope: 'read:recovery read:sleep offline', consentText: WHOOP_CONSENT,
      authorizeUrl: 'https://api.prod.whoop.com/oauth/oauth2/auth',
      tokenUrl: 'https://api.prod.whoop.com/oauth/oauth2/token',
      apiBase: 'https://api.prod.whoop.com/developer/v2',
      store: aud => AUD[aud].whoopStore,
      cfg: aud => aud === 'club'
        ? { id: clean(env.WHOOP_CLIENT_ID), secret: clean(env.WHOOP_CLIENT_SECRET),
            redirect: clean(env.WHOOP_REDIRECT_URI) || 'https://club.cryogen.team/api/whoop/callback',
            envNames: 'WHOOP_CLIENT_ID and WHOOP_CLIENT_SECRET' }
        : { id: clean(env.CADENCE_WHOOP_CLIENT_ID), secret: clean(env.CADENCE_WHOOP_CLIENT_SECRET),
            redirect: clean(env.CADENCE_WHOOP_REDIRECT_URI) || 'https://cadenceclub.coach/api/whoop/callback',
            envNames: 'CADENCE_WHOOP_CLIENT_ID and CADENCE_WHOOP_CLIENT_SECRET in the club hPanel env' } },
    polar: { label: 'Polar', scope: 'accesslink.read_all', consentText: POLAR_CONSENT,
      authorizeUrl: 'https://flow.polar.com/oauth2/authorization',
      tokenUrl: 'https://polarremote.com/v2/oauth2/token',
      apiBase: 'https://www.polaraccesslink.com/v3',
      store: aud => AUD[aud].polarStore,
      cfg: aud => aud === 'club'
        ? { id: clean(env.POLAR_CLIENT_ID), secret: clean(env.POLAR_CLIENT_SECRET),
            redirect: clean(env.POLAR_REDIRECT_URI) || 'https://club.cryogen.team/api/polar/callback',
            envNames: 'POLAR_CLIENT_ID and POLAR_CLIENT_SECRET' }
        : { id: clean(env.CADENCE_POLAR_CLIENT_ID), secret: clean(env.CADENCE_POLAR_CLIENT_SECRET),
            redirect: clean(env.CADENCE_POLAR_REDIRECT_URI) || 'https://cadenceclub.coach/api/polar/callback',
            envNames: 'CADENCE_POLAR_CLIENT_ID and CADENCE_POLAR_CLIENT_SECRET in the club hPanel env' } },
    huawei: { label: 'Huawei Health', scope: 'openid https://www.huawei.com/healthkit/sleep.read', consentText: HUAWEI_CONSENT,
      authorizeUrl: 'https://oauth-login.cloud.huawei.com/oauth2/v3/authorize',
      tokenUrl: 'https://oauth-login.cloud.huawei.com/oauth2/v3/token',
      apiBase: 'https://health-api.cloud.huawei.com/healthkit/v2',
      store: aud => AUD[aud].huaweiStore,
      cfg: aud => aud === 'club'
        ? { id: clean(env.HUAWEI_CLIENT_ID), secret: clean(env.HUAWEI_CLIENT_SECRET),
            redirect: clean(env.HUAWEI_REDIRECT_URI) || 'https://club.cryogen.team/api/huawei/callback',
            envNames: 'HUAWEI_CLIENT_ID and HUAWEI_CLIENT_SECRET' }
        : { id: clean(env.CADENCE_HUAWEI_CLIENT_ID), secret: clean(env.CADENCE_HUAWEI_CLIENT_SECRET),
            redirect: clean(env.CADENCE_HUAWEI_REDIRECT_URI) || 'https://cadenceclub.coach/api/huawei/callback',
            envNames: 'CADENCE_HUAWEI_CLIENT_ID and CADENCE_HUAWEI_CLIENT_SECRET in the club hPanel env' } },
  };
  const providerConfigured = (aud, prov) => { const c = PROVIDERS[prov].cfg(aud); return !!(c.id && c.secret && encKey()); };
  const providerNotConfigured = (aud, prov) =>
    prov === 'huawei'
    ? `Huawei Health is not configured yet. It needs Huawei Health Service Kit approval first, then ${PROVIDERS[prov].cfg(aud).envNames} in hPanel and a redeploy. Nothing is connected.`
    : `${PROVIDERS[prov].label} is not configured yet. A separate ${PROVIDERS[prov].label} app needs creating, then ${PROVIDERS[prov].cfg(aud).envNames} in hPanel and a redeploy. Nothing is connected.`;

  function providerSetupGuide(aud, prov) {
    const club = aud === 'club', pre = club ? '' : 'CADENCE_';
    const redirectUri = PROVIDERS[prov].cfg(aud).redirect;
    if (prov === 'whoop') return { provider: 'whoop', label: 'Whoop',
      portalLabel: 'Whoop Developer Dashboard',
      portalUrl: 'https://developer-dashboard.whoop.com',
      docsUrl: 'https://developer.whoop.com/docs/developing/getting-started/',
      redirectUri,
      envNames: [pre + 'WHOOP_CLIENT_ID', pre + 'WHOOP_CLIENT_SECRET',
        pre + 'WHOOP_REDIRECT_URI (optional override — leave unset to use the redirect below)'],
      steps: [
        'Sign in to the Whoop Developer Dashboard with the Whoop account, create a team if asked, then Create App (' + (club ? 'club app' : 'a separate Cadence app') + ').',
        'Add this exact redirect URI (character for character, no trailing slash): ' + redirectUri,
        'Tick only these scopes: read:recovery, read:sleep and offline (offline gives the refresh token). Do not tick profile/body/workout scopes — the coach never reads them.',
        'Copy the Client ID and Client Secret into hPanel (club site env) as ' + pre + 'WHOOP_CLIENT_ID and ' + pre + 'WHOOP_CLIENT_SECRET, then redeploy. Never paste the secret into chat or the app.',
        'Come back here: the card switches to Connect Whoop. Note new Whoop apps can start on a sandbox tier with a member limit — request production access in the dashboard before inviting the whole club.',
      ] };
    if (prov === 'huawei') return { provider: 'huawei', label: 'Huawei Health',
      portalLabel: 'HUAWEI Developers Console (Health Service Kit)',
      portalUrl: 'https://developer.huawei.com/consumer/en/console',
      docsUrl: 'https://developer.huawei.com/consumer/en/doc/HMSCore-Guides/auth-example-0000001054581058',
      redirectUri,
      envNames: [pre + 'HUAWEI_CLIENT_ID', pre + 'HUAWEI_CLIENT_SECRET',
        pre + 'HUAWEI_REDIRECT_URI (optional override — leave unset to use the redirect below)'],
      steps: [
        'In HUAWEI Developers Console create the ' + (club ? 'club' : 'Cadence (separate)') + ' app/project, enable Health Service Kit and apply for the sleep.read scope (openid + https://www.huawei.com/healthkit/sleep.read only — do not apply for heart-rate/HRV scopes). Huawei reviews manually; test scopes cap at 100 users until verification.',
        'Register this exact redirect URI (character for character, no trailing slash): ' + redirectUri,
        'Copy the Client ID (App ID) and Client Secret into hPanel (club site env) as ' + pre + 'HUAWEI_CLIENT_ID and ' + pre + 'HUAWEI_CLIENT_SECRET, then redeploy. Never paste the secret into chat or the app.',
        'Come back here: the card switches to Connect Huawei Health. Connect with a test HUAWEI ID and check sleep aggregates arrive (by default Huawei only shares data created after authorization).',
      ] };
    return { provider: 'polar', label: 'Polar',
      portalLabel: 'Polar AccessLink Admin',
      portalUrl: 'https://admin.polaraccesslink.com',
      docsUrl: 'https://www.polar.com/accesslink-api/',
      redirectUri,
      envNames: [pre + 'POLAR_CLIENT_ID', pre + 'POLAR_CLIENT_SECRET',
        pre + 'POLAR_REDIRECT_URI (optional override — leave unset to use the redirect below)'],
      steps: [
        'Sign in to Polar AccessLink Admin with a Polar Flow account and Create client (' + (club ? 'club client' : 'a separate Cadence client') + '), filling in the organisation and application details.',
        'Set the authorization redirect URL to exactly: ' + redirectUri,
        'AccessLink has one scope, accesslink.read_all — the club only keeps sleep and Nightly Recharge aggregates and discards HRV/heart rate, but tell riders that plainly (the consent text already does).',
        'Copy the Client ID and Client Secret (shown once) into hPanel (club site env) as ' + pre + 'POLAR_CLIENT_ID and ' + pre + 'POLAR_CLIENT_SECRET, then redeploy. Never paste the secret into chat or the app.',
        'Come back here: the card switches to Connect Polar. Connecting registers the rider with AccessLink automatically; disconnecting de-registers them.',
      ] };
  }
  async function providerConnect(aud, prov, owner, consentOk) {
    const P = PROVIDERS[prov];
    if (!providerConfigured(aud, prov)) throw new HttpError(503, providerNotConfigured(aud, prov));
    if (!consentOk) throw new HttpError(400, `Tick the separate ${P.label} consent to connect.`);
    // Whoop requires the OAuth state to be exactly 8 characters, so its
    // state is the single-use nonce itself (sealed pending record in Redis,
    // 10-minute expiry). Polar takes the long signed nonce like Garmin.
    const nonce = prov === 'whoop' ? crypto.randomBytes(6).toString('base64url')
      : crypto.randomBytes(24).toString('base64url');
    const pending = { aud, prov, owner: String(owner), consentAt: new Date(now()).toISOString() };
    const [ok] = await redis([['SET', `cg:${prov}:oauth:${nonce}`, seal(pending), 'EX', 600, 'NX']]);
    if (ok !== 'OK') throw new HttpError(502, `${P.label} connection could not be started. Try again.`);
    const url = new URL(P.authorizeUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', P.cfg(aud).id);
    url.searchParams.set('redirect_uri', P.cfg(aud).redirect);
    url.searchParams.set('scope', P.scope);
    url.searchParams.set('state', prov !== 'whoop' && aud === 'club' && signState ? signState({ nonce }) : nonce);
    if (prov === 'huawei') { url.searchParams.set('access_type', 'offline'); url.searchParams.set('display', 'touch'); }
    return { authorizeUrl: url.toString(), scope: P.scope };
  }

  async function providerToken(aud, prov, params) {
    const P = PROVIDERS[prov], c = P.cfg(aud);
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': USER_AGENT };
    const body = { ...params };
    if (prov === 'polar') { // AccessLink: client credentials as HTTP Basic
      headers.Authorization = 'Basic ' + Buffer.from(`${c.id}:${c.secret}`).toString('base64');
    } else { body.client_id = c.id; body.client_secret = c.secret; }
    let r;
    try {
      r = await fetchImpl(P.tokenUrl, { method: 'POST', headers,
        body: new URLSearchParams(body).toString(), signal: AbortSignal.timeout(8000) });
    } catch (e) { throw new HttpError(502, `${P.label} could not be reached just now.`); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) throw new HttpError(400, `${P.label} did not confirm that connection.`);
    return { accessToken: data.access_token, refreshToken: data.refresh_token || null,
      providerUserId: data.x_user_id != null ? String(data.x_user_id) : null,
      expiresAt: new Date(now() + Math.max(60, Number(data.expires_in) || 3600) * 1000).toISOString() };
  }

  async function providerApi(aud, prov, rec, path, opts = {}) {
    const r = await fetchImpl(`${PROVIDERS[prov].apiBase}${path}`, {
      ...opts,
      headers: { Authorization: `Bearer ${rec.accessToken}`, Accept: 'application/json',
        'User-Agent': USER_AGENT,
        ...(prov === 'huawei' ? { 'x-client-id': PROVIDERS.huawei.cfg(aud).id } : {}),
        ...(opts.headers || {}) },
      signal: AbortSignal.timeout(8000) });
    return r;
  }

  async function providerCallback(aud, prov, query = {}) {
    const P = PROVIDERS[prov];
    if (!providerConfigured(aud, prov)) return 'not_configured';
    if (query.error) return 'denied';
    let nonce = clean(query.state);
    if (prov !== 'whoop' && aud === 'club' && readState) { const st = readState(nonce); nonce = st && st.nonce ? st.nonce : ''; }
    if (!nonce || !query.code) return 'expired';
    const [fresh] = await redis([['SET', `cg:${prov}:oauth-used:${nonce}`, '1', 'EX', 900, 'NX']]);
    if (fresh !== 'OK') return 'expired';
    const [raw] = await redis([['GET', `cg:${prov}:oauth:${nonce}`]]);
    await redis([['DEL', `cg:${prov}:oauth:${nonce}`]]).catch(() => {});
    const pending = raw ? open(raw) : null;
    if (!pending || pending.aud !== aud || pending.prov !== prov || !pending.owner) return 'expired';
    if (aud === 'club' && !(await coachConsent(pending.owner))) return 'consent_required';
    try {
      const tokens = await providerToken(aud, prov, { grant_type: 'authorization_code',
        code: String(query.code), redirect_uri: P.cfg(aud).redirect });
      const rec = { ...tokens, consent: true, consentAt: pending.consentAt,
        connectedAt: new Date(now()).toISOString(), days: {} };
      if (prov === 'polar') {
        // AccessLink requires registering the user before any data read.
        // member-id is an opaque hash — never a Zwift ID or email. The
        // response carries name/weight/etc: only the id is kept. 409 means
        // already registered; the token's x_user_id then identifies them.
        try {
          const r = await providerApi(aud, prov, rec, '/users', { method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ 'member-id': sha256(`${aud}:${pending.owner}`).slice(0, 32) }) });
          const d = await r.json().catch(() => ({}));
          if (r.ok && d['polar-user-id'] != null) rec.providerUserId = String(d['polar-user-id']);
          else if (r.status !== 409) return 'failed';
        } catch (e) { return 'failed'; }
      }
      await putRec(P.store(aud), pending.owner, rec);
      await syncProvider(aud, prov, pending.owner, { force: true }).catch(() => {});
      return 'ok';
    } catch (e) { return 'failed'; }
  }

  // Aggregates only. HRV / heart-rate / SpO2 / temperature / breathing
  // fields in these payloads are deliberately not read.
  function whoopDays(recovery, sleep) {
    const out = {};
    for (const r of Array.isArray(recovery) ? recovery : []) {
      if (!r || r.score_state !== 'SCORED' || !r.score) continue;
      const day = typeof r.created_at === 'string' ? r.created_at.slice(0, 10) : null;
      const v = num(r.score.recovery_score);
      if (day && /^\d{4}-\d{2}-\d{2}$/.test(day) && v !== null)
        out[day] = { ...(out[day] || {}), readiness: Math.min(100, Math.max(0, v)) };
    }
    for (const s of Array.isArray(sleep) ? sleep : []) {
      if (!s || s.nap === true || s.score_state !== 'SCORED' || !s.score) continue;
      const day = typeof s.end === 'string' ? s.end.slice(0, 10) : null;
      if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const st = s.score.stage_summary || {};
      const milli = ['total_light_sleep_time_milli', 'total_slow_wave_sleep_time_milli', 'total_rem_sleep_time_milli']
        .reduce((a, f) => a + (num(st[f]) || 0), 0);
      const perf = num(s.score.sleep_performance_percentage);
      out[day] = { ...(out[day] || {}),
        ...(milli > 0 && milli <= 86400000 ? { sleepHours: milli / 3600000 } : {}),
        ...(perf !== null ? { sleepScore: Math.min(100, Math.max(0, perf)) } : {}) };
      if (!Object.keys(out[day]).length) delete out[day];
    }
    return out;
  }
  function polarDays(nights, recharges) {
    const out = {};
    for (const n of Array.isArray(nights) ? nights : []) {
      const day = n && typeof n.date === 'string' ? n.date : null;
      if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const secs = ['light_sleep', 'deep_sleep', 'rem_sleep', 'unrecognized_sleep_stage']
        .reduce((a, f) => a + (num(n[f]) || 0), 0);
      const score = num(n.sleep_score);
      out[day] = { ...(out[day] || {}),
        ...(secs > 0 && secs <= 86400 ? { sleepHours: secs / 3600 } : {}),
        ...(score !== null ? { sleepScore: Math.min(100, Math.max(0, score)) } : {}) };
      if (!Object.keys(out[day]).length) delete out[day];
    }
    for (const r of Array.isArray(recharges) ? recharges : []) {
      const day = r && typeof r.date === 'string' ? r.date : null;
      const v = r ? num(r.nightly_recharge_status) : null;
      if (day && /^\d{4}-\d{2}-\d{2}$/.test(day) && v !== null)
        out[day] = { ...(out[day] || {}), rechargeStatus: v };
    }
    return out;
  }


  // Huawei sleep records: defensive parse (record layout varies by kit
  // version). Only all_sleep_time / stage minutes and a sleep score are
  // read; HRV, heart-rate and SpO2 fields are deliberately not read.
  function huaweiDays(payload) {
    const out = {};
    const records = [];
    const collect = v => {
      if (!v || typeof v !== 'object') return;
      if (Array.isArray(v)) { v.forEach(collect); return; }
      if (num(v.all_sleep_time) !== null || num(v.sleep_score) !== null || num(v.sleepScore) !== null) records.push(v);
      for (const k of ['healthRecords', 'data', 'records', 'value', 'sleepData']) if (v[k]) collect(v[k]);
    };
    collect(payload);
    const toMs = v => { const n = num(v); if (n === null || n <= 0) return null;
      if (n > 1e17) return n / 1e6; if (n > 1e14) return n / 1e3; if (n > 1e11) return n; return n * 1000; };
    for (const r of records) {
      const endMs = toMs(r.wakeup_time) || toMs(r.endTime) || toMs(r.end_time);
      const day = endMs ? ymd(endMs) : (typeof r.date === 'string' ? r.date.slice(0, 10) : null);
      if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      let mins = num(r.all_sleep_time);
      if (mins === null) {
        const stage = ['deep_sleep_time', 'light_sleep_time', 'dream_time', 'rem_sleep_time']
          .reduce((a, f) => a + (num(r[f]) || 0), 0);
        mins = stage > 0 ? stage : null;
      }
      let hours = null;
      if (mins !== null && mins > 0) hours = mins <= 24 ? mins : mins <= 1440 ? mins / 60 : mins <= 86400 ? mins / 3600 : null;
      const score = num(r.sleep_score) !== null ? num(r.sleep_score) : num(r.sleepScore);
      const vals = { ...(out[day] || {}),
        ...(hours !== null && hours <= 24 ? { sleepHours: hours } : {}),
        ...(score !== null && score >= 0 && score <= 100 ? { sleepScore: score } : {}) };
      if (Object.keys(vals).length) out[day] = vals;
    }
    return out;
  }

  async function syncProvider(aud, prov, owner, { force = false } = {}) {
    const P = PROVIDERS[prov];
    if (!providerConfigured(aud, prov)) return null;
    if (aud === 'club' && !(await coachConsent(owner))) return null;
    let rec = await getRec(P.store(aud), owner);
    if (!rec || rec.consent !== true || !rec.accessToken) return null;
    const stale = !rec.lastSyncAt || now() - Date.parse(rec.lastSyncAt) > 3 * 3600000;
    if (!force && !stale) return rec;
    if ((prov === 'whoop' || prov === 'huawei') && rec.refreshToken &&
        rec.expiresAt && Date.parse(rec.expiresAt) <= now() + 60000) {
      const tokens = await providerToken(aud, prov, { grant_type: 'refresh_token',
        refresh_token: rec.refreshToken, scope: 'offline' }); // refresh tokens rotate
      rec = { ...rec, ...tokens, refreshToken: tokens.refreshToken || rec.refreshToken,
        providerUserId: rec.providerUserId };
      await putRec(P.store(aud), owner, rec);
    }
    const start = new Date(now() - 14 * 86400000).toISOString();
    const load = async token => {
      const r0 = { ...rec, accessToken: token };
      const paths = prov === 'whoop'
        ? [`/recovery?limit=25&start=${encodeURIComponent(start)}`,
           `/activity/sleep?limit=25&start=${encodeURIComponent(start)}`]
        : prov === 'huawei'
        ? [`/healthRecords?startTime=${(now() - 14 * 86400000) * 1000000}&endTime=${now() * 1000000}&dataType=com.huawei.health.record.sleep`]
        : ['/users/sleep', '/users/nightly-recharge'];
      const rs = await Promise.all(paths.map(path => providerApi(aud, prov, r0, path)));
      if (rs.some(r => r.status === 401)) { const e = new Error('unauthorized'); e.providerStatus = 401; throw e; }
      const ds = await Promise.all(rs.map(r => r.json().catch(() => ({}))));
      return prov === 'whoop' ? whoopDays(ds[0].records, ds[1].records)
        : prov === 'huawei' ? huaweiDays(ds[0])
        : polarDays(ds[0].nights, ds[1].recharges);
    };
    let days;
    try { days = await load(rec.accessToken); }
    catch (e) {
      if (e.providerStatus !== 401 || (prov !== 'whoop' && prov !== 'huawei') || !rec.refreshToken) throw e;
      const tokens = await providerToken(aud, prov, { grant_type: 'refresh_token',
        refresh_token: rec.refreshToken, scope: 'offline' });
      rec = { ...rec, ...tokens, refreshToken: tokens.refreshToken || rec.refreshToken,
        providerUserId: rec.providerUserId };
      await putRec(P.store(aud), owner, rec);
      days = await load(rec.accessToken);
    }
    rec = mergeDays(rec, days);
    await putRec(P.store(aud), owner, rec);
    return rec;
  }

  async function providerStatus(aud, prov, owner, coachOk) {
    const P = PROVIDERS[prov];
    let rec = owner ? await getRec(P.store(aud), owner) : null;
    const connected = !!(rec && rec.consent === true && rec.accessToken);
    if (connected && providerConfigured(aud, prov) && (aud !== 'club' || coachOk !== false)) {
      rec = await syncProvider(aud, prov, owner).catch(() => rec) || rec;
    }
    return { provider: prov, configured: providerConfigured(aud, prov), connected,
      coachConsent: coachOk === undefined ? undefined : !!coachOk, hrvStored: false, scope: P.scope,
      consentText: P.consentText, setupGuide: providerSetupGuide(aud, prov),
      connectedAt: connected ? rec.connectedAt || null : null,
      aggregates: connected ? summariseDays(rec.days) : null,
      detail: !providerConfigured(aud, prov) ? providerNotConfigured(aud, prov)
        : connected ? `Connected. Recovery/readiness and sleep aggregates help your coach; HRV and raw ${P.label} data are never stored, and tokens are encrypted and never shown to staff.`
        : `Connect ${P.label} so your coach can use recovery/readiness and sleep aggregates. HRV and raw ${P.label} data are never stored.` };
  }

  async function providerDisconnect(aud, prov, owner) {
    const P = PROVIDERS[prov];
    const rec = await getRec(P.store(aud), owner);
    await delRec(P.store(aud), owner); // delete first, always
    let revoked = false;
    if (rec && rec.accessToken && providerConfigured(aud, prov)) {
      try {
        const path = prov === 'whoop' ? '/user/access'
          : prov === 'huawei' ? null // no documented server revoke; local deletion + Huawei privacy settings
          : rec.providerUserId ? `/users/${encodeURIComponent(rec.providerUserId)}` : null;
        if (path) { const r = await providerApi(aud, prov, rec, path, { method: 'DELETE' }); revoked = !!r.ok; }
      } catch (e) { /* best-effort revoke; local deletion already done */ }
    }
    return { disconnected: !!rec, revoked, ...(await providerStatus(aud, prov, owner)) };
  }

  // ---- identity helpers ----------------------------------------------------
  const needMember = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  async function coachConsent(zwid) { const [c] = await redis([['HGET', 'cg:coach:consent', String(zwid)]]); return !!c; }
  async function customerForToken(token) {
    const t = clean(token).slice(0, 512);
    if (!t || !customers || typeof customers.byToken !== 'function') throw new HttpError(401, 'That Cadence link is not valid. Open the link from your welcome email.');
    const c = await customers.byToken(t);
    if (!c || !c.email) throw new HttpError(401, 'That Cadence link is not valid. Open the link from your welcome email.');
    return c;
  }
  const cadenceOwner = email => sha256(normEmail(email));
  const bearer = req => { const h = (req && req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
    return /^Bearer\s+/i.test(h) ? h.replace(/^Bearer\s+/i, '') : ''; };

  async function aggregatesFor(aud, owner) {
    if (aud === 'club' && !(await coachConsent(owner))) return null;
    const [g, a, hc] = await Promise.all([
      getRec(AUD[aud].garminStore, owner), getRec(AUD[aud].appleStore, owner),
      getRec(AUD[aud].healthConnectStore, owner)]);
    const out = {};
    if (g && g.consent === true) { const s = summariseDays(g.days); if (s) out.garmin = s; }
    if (a && a.consent === true) { const s = summariseDays(a.days); if (s) out.appleHealth = s; }
    if (hc && hc.consent === true) { const s = summariseDays(hc.days); if (s) out.healthConnect = s; }
    for (const prov of ['whoop', 'polar', 'huawei']) {
      const rec = await syncProvider(aud, prov, owner).catch(() => null)
        || await getRec(PROVIDERS[prov].store(aud), owner);
      if (rec && rec.consent === true) { const s = summariseDays(rec.days); if (s) out[prov] = s; }
    }
    return Object.keys(out).length ? out : null;
  }

  const routes = {
    // Public honest state, nothing about any rider/subscriber.
    'GET /api/garmin/status': async () => ({ configured: garminConfigured('club'), hrvStored: false, setupGuide: garminSetupGuide('club'),
      detail: garminConfigured('club') ? 'Garmin is configured. Opted-in coach riders can connect from the AI Coach page.' : AUD.club.notConfigured }),
    'GET /api/cadence/garmin/public-status': async () => ({ configured: garminConfigured('cadence'), hrvStored: false, setupGuide: garminSetupGuide('cadence'),
      detail: garminConfigured('cadence') ? 'Garmin is configured for Cadence. Subscribers can connect from their dashboard.' : AUD.cadence.notConfigured }),
    'GET /api/apple-health/status': async () => ({ configured: !!encKey(), hrvStored: false, setup: appleSetup('club', null),
      detail: 'Apple Health has no web API; opted-in coach riders connect via a personal iOS Shortcut token from the AI Coach page.' }),
    // Club (member session; coach opt-in + separate consent)
    'GET /api/coach/garmin': async req => { const m = needMember(req); return garminStatus('club', m.zwid, await coachConsent(m.zwid)); },
    'POST /api/coach/garmin/connect': async (req, body) => { const m = needMember(req);
      if (!(await coachConsent(m.zwid))) throw new HttpError(403, 'Say yes to the AI Coach first; Garmin is an optional extra for opted-in riders.');
      return garminConnect('club', m.zwid, !!(body && body.consent === true)); },
    'POST /api/coach/garmin/disconnect': async req => garminDisconnect('club', needMember(req).zwid),
    'GET /api/coach/apple-health': async req => { const m = needMember(req); return appleStatus('club', m.zwid, await coachConsent(m.zwid)); },
    'POST /api/coach/apple-health/connect': async (req, body) => { const m = needMember(req);
      if (!(await coachConsent(m.zwid))) throw new HttpError(403, 'Say yes to the AI Coach first; Apple Health is an optional extra for opted-in riders.');
      return appleConnect('club', m.zwid, !!(body && body.consent === true)); },
    'POST /api/coach/apple-health/disconnect': async req => appleDisconnect('club', needMember(req).zwid),
    'POST /api/apple-health/intake': async (req, body) => appleIntake('club', bearer(req) || (body && body.token), body || {}),
    'POST /api/garmin/webhook': async (req, body) => garminWebhook('club', body || {},
      req && req.headers && req.headers['x-garmin-webhook-secret']),
    'GET /api/whoop/status': async () => ({ configured: providerConfigured('club', 'whoop'), hrvStored: false, scope: PROVIDERS.whoop.scope, setupGuide: providerSetupGuide('club', 'whoop'),
      detail: providerConfigured('club', 'whoop') ? 'Whoop is configured (read:recovery + read:sleep). Opted-in coach riders can connect from the AI Coach page.' : providerNotConfigured('club', 'whoop') }),
    'GET /api/cadence/whoop/public-status': async () => ({ configured: providerConfigured('cadence', 'whoop'), hrvStored: false, scope: PROVIDERS.whoop.scope, setupGuide: providerSetupGuide('cadence', 'whoop'),
      detail: providerConfigured('cadence', 'whoop') ? 'Whoop is configured for Cadence. Subscribers can connect from their dashboard.' : providerNotConfigured('cadence', 'whoop') }),
    'GET /api/polar/status': async () => ({ configured: providerConfigured('club', 'polar'), hrvStored: false, scope: PROVIDERS.polar.scope, setupGuide: providerSetupGuide('club', 'polar'),
      detail: providerConfigured('club', 'polar') ? 'Polar is configured (AccessLink). Opted-in coach riders can connect from the AI Coach page.' : providerNotConfigured('club', 'polar') }),
    'GET /api/huawei/status': async () => ({ configured: providerConfigured('club', 'huawei'), hrvStored: false, scope: PROVIDERS.huawei.scope, setupGuide: providerSetupGuide('club', 'huawei'),
      detail: providerConfigured('club', 'huawei') ? 'Huawei Health is configured (sleep.read only). Opted-in coach riders can connect from the AI Coach page.' : providerNotConfigured('club', 'huawei') }),
    'GET /api/health-connect/status': async () => ({ configured: !!encKey(), hrvStored: false, setup: healthConnectSetup('club', null),
      detail: 'Android Health Connect has no web API; opted-in coach riders connect via a personal intake token from the AI Coach page.' }),
    'GET /api/cadence/polar/public-status': async () => ({ configured: providerConfigured('cadence', 'polar'), hrvStored: false, scope: PROVIDERS.polar.scope, setupGuide: providerSetupGuide('cadence', 'polar'),
      detail: providerConfigured('cadence', 'polar') ? 'Polar is configured for Cadence. Subscribers can connect from their dashboard.' : providerNotConfigured('cadence', 'polar') }),
    'GET /api/coach/whoop': async req => { const m = needMember(req); return providerStatus('club', 'whoop', m.zwid, await coachConsent(m.zwid)); },
    'POST /api/coach/whoop/connect': async (req, body) => { const m = needMember(req);
      if (!(await coachConsent(m.zwid))) throw new HttpError(403, 'Say yes to the AI Coach first; Whoop is an optional extra for opted-in riders.');
      return providerConnect('club', 'whoop', m.zwid, !!(body && body.consent === true)); },
    'POST /api/coach/whoop/sync': async req => { const m = needMember(req);
      if (!(await coachConsent(m.zwid))) throw new HttpError(403, 'AI Coach consent is off, so nothing was read.');
      await syncProvider('club', 'whoop', m.zwid, { force: true });
      return providerStatus('club', 'whoop', m.zwid, true); },
    'POST /api/coach/whoop/disconnect': async req => providerDisconnect('club', 'whoop', needMember(req).zwid),
    'GET /api/coach/polar': async req => { const m = needMember(req); return providerStatus('club', 'polar', m.zwid, await coachConsent(m.zwid)); },
    'POST /api/coach/polar/connect': async (req, body) => { const m = needMember(req);
      if (!(await coachConsent(m.zwid))) throw new HttpError(403, 'Say yes to the AI Coach first; Polar is an optional extra for opted-in riders.');
      return providerConnect('club', 'polar', m.zwid, !!(body && body.consent === true)); },
    'POST /api/coach/polar/sync': async req => { const m = needMember(req);
      if (!(await coachConsent(m.zwid))) throw new HttpError(403, 'AI Coach consent is off, so nothing was read.');
      await syncProvider('club', 'polar', m.zwid, { force: true });
      return providerStatus('club', 'polar', m.zwid, true); },
    'POST /api/coach/polar/disconnect': async req => providerDisconnect('club', 'polar', needMember(req).zwid),
    'GET /api/coach/huawei': async req => { const m = needMember(req); return providerStatus('club', 'huawei', m.zwid, await coachConsent(m.zwid)); },
    'POST /api/coach/huawei/connect': async (req, body) => { const m = needMember(req);
      if (!(await coachConsent(m.zwid))) throw new HttpError(403, 'Say yes to the AI Coach first; Huawei Health is an optional extra for opted-in riders.');
      return providerConnect('club', 'huawei', m.zwid, !!(body && body.consent === true)); },
    'POST /api/coach/huawei/sync': async req => { const m = needMember(req);
      if (!(await coachConsent(m.zwid))) throw new HttpError(403, 'AI Coach consent is off, so nothing was read.');
      await syncProvider('club', 'huawei', m.zwid, { force: true });
      return providerStatus('club', 'huawei', m.zwid, true); },
    'POST /api/coach/huawei/disconnect': async req => providerDisconnect('club', 'huawei', needMember(req).zwid),
    'GET /api/coach/health-connect': async req => { const m = needMember(req); return healthConnectStatus('club', m.zwid, await coachConsent(m.zwid)); },
    'POST /api/coach/health-connect/connect': async (req, body) => { const m = needMember(req);
      if (!(await coachConsent(m.zwid))) throw new HttpError(403, 'Say yes to the AI Coach first; Health Connect is an optional extra for opted-in riders.');
      return healthConnectConnect('club', m.zwid, !!(body && body.consent === true)); },
    'POST /api/coach/health-connect/disconnect': async req => healthConnectDisconnect('club', needMember(req).zwid),
    'POST /api/health-connect/intake': async (req, body) => healthConnectIntake('club', bearer(req) || (body && body.token), body || {}),
    // Cadence (personal token link; active/trialing connect, any may disconnect)
    'GET /api/cadence/garmin/status': async (req, body, query) => { const c = await customerForToken(query && query.token);
      return garminStatus('cadence', cadenceOwner(c.email)); },
    'POST /api/cadence/garmin/disconnect': async (req, body) => { const c = await customerForToken(body && body.token);
      return garminDisconnect('cadence', cadenceOwner(c.email)); },
    'POST /api/cadence/garmin/webhook': async (req, body) => garminWebhook('cadence', body || {},
      req && req.headers && req.headers['x-garmin-webhook-secret']),
    'GET /api/cadence/apple-health/status': async (req, body, query) => { const c = await customerForToken(query && query.token);
      return appleStatus('cadence', cadenceOwner(c.email)); },
    'POST /api/cadence/apple-health/connect': async (req, body) => { const c = await customerForToken(body && body.token);
      if (!ACTIVE.has(String(c.status || '').toLowerCase())) throw new HttpError(403, 'Your Cadence subscription is not active, so Apple Health cannot be connected. You can still disconnect.');
      return appleConnect('cadence', cadenceOwner(c.email), !!(body && body.consent === true)); },
    'POST /api/cadence/apple-health/disconnect': async (req, body) => { const c = await customerForToken(body && body.token);
      return appleDisconnect('cadence', cadenceOwner(c.email)); },
    'POST /api/cadence/apple-health/intake': async (req, body) => appleIntake('cadence', bearer(req) || (body && body.token), body || {}),
    'GET /api/cadence/whoop/status': async (req, body, query) => { const c = await customerForToken(query && query.token);
      return providerStatus('cadence', 'whoop', cadenceOwner(c.email)); },
    'POST /api/cadence/whoop/sync': async (req, body) => { const c = await customerForToken(body && body.token);
      if (!ACTIVE.has(String(c.status || '').toLowerCase())) throw new HttpError(403, 'Your Cadence subscription is not active, so Whoop cannot sync. You can still disconnect.');
      await syncProvider('cadence', 'whoop', cadenceOwner(c.email), { force: true });
      return providerStatus('cadence', 'whoop', cadenceOwner(c.email)); },
    'POST /api/cadence/whoop/disconnect': async (req, body) => { const c = await customerForToken(body && body.token);
      return providerDisconnect('cadence', 'whoop', cadenceOwner(c.email)); },
    'GET /api/cadence/polar/status': async (req, body, query) => { const c = await customerForToken(query && query.token);
      return providerStatus('cadence', 'polar', cadenceOwner(c.email)); },
    'POST /api/cadence/polar/sync': async (req, body) => { const c = await customerForToken(body && body.token);
      if (!ACTIVE.has(String(c.status || '').toLowerCase())) throw new HttpError(403, 'Your Cadence subscription is not active, so Polar cannot sync. You can still disconnect.');
      await syncProvider('cadence', 'polar', cadenceOwner(c.email), { force: true });
      return providerStatus('cadence', 'polar', cadenceOwner(c.email)); },
    'POST /api/cadence/polar/disconnect': async (req, body) => { const c = await customerForToken(body && body.token);
      return providerDisconnect('cadence', 'polar', cadenceOwner(c.email)); },
    'GET /api/cadence/huawei/status': async (req, body, query) => { const c = await customerForToken(query && query.token);
      return providerStatus('cadence', 'huawei', cadenceOwner(c.email)); },
    'POST /api/cadence/huawei/sync': async (req, body) => { const c = await customerForToken(body && body.token);
      if (!ACTIVE.has(String(c.status || '').toLowerCase())) throw new HttpError(403, 'Your Cadence subscription is not active, so Huawei Health cannot sync. You can still disconnect.');
      await syncProvider('cadence', 'huawei', cadenceOwner(c.email), { force: true });
      return providerStatus('cadence', 'huawei', cadenceOwner(c.email)); },
    'POST /api/cadence/huawei/disconnect': async (req, body) => { const c = await customerForToken(body && body.token);
      return providerDisconnect('cadence', 'huawei', cadenceOwner(c.email)); },
    'GET /api/cadence/health-connect/status': async (req, body, query) => { const c = await customerForToken(query && query.token);
      return healthConnectStatus('cadence', cadenceOwner(c.email)); },
    'POST /api/cadence/health-connect/connect': async (req, body) => { const c = await customerForToken(body && body.token);
      if (!ACTIVE.has(String(c.status || '').toLowerCase())) throw new HttpError(403, 'Your Cadence subscription is not active, so Health Connect cannot be connected. You can still disconnect.');
      return healthConnectConnect('cadence', cadenceOwner(c.email), !!(body && body.consent === true)); },
    'POST /api/cadence/health-connect/disconnect': async (req, body) => { const c = await customerForToken(body && body.token);
      return healthConnectDisconnect('cadence', cadenceOwner(c.email)); },
    'POST /api/cadence/health-connect/intake': async (req, body) => healthConnectIntake('cadence', bearer(req) || (body && body.token), body || {}),
  };

  return { routes, garminConnect, garminCallback, garminWebhook, garminDisconnect, garminStatus,
    appleConnect, appleIntake, appleDisconnect, appleStatus, aggregatesFor,
    providerConnect, providerCallback, providerStatus, providerDisconnect, syncProvider,
    providerConfigured, whoopDays, polarDays, huaweiDays,
    healthConnectConnect, healthConnectIntake, healthConnectDisconnect, healthConnectStatus, healthConnectSetup,
    garminConfigured, customerForToken, cadenceOwner, ACTIVE,
    appleSetup, garminSetupGuide, providerSetupGuide,
    GARMIN_CONSENT, APPLE_CONSENT, APPLE_INSTRUCTIONS, WHOOP_CONSENT, POLAR_CONSENT, HUAWEI_CONSENT, HEALTH_CONNECT_CONSENT, HEALTH_CONNECT_INSTRUCTIONS };
};
