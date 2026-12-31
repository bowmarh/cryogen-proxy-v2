'use strict';
// Zwift Link: a rider connects their Zwift account (OAuth), and Zwift tells the app when they finish an activity or workout (a webhook).
// This is the plumbing: connecting, keeping the tokens safe (encrypted), receiving and de-duplicating the notifications, and handling disconnecting.
// After connecting, the rider is subscribed to activity notifications; each ActivitySaved is fetched (summary only, no FIT file) and kept for the club.
// The Link API host defaults to https://us-or-rly101.zwift.com (override with ZWIFT_LINK_API_BASE). The webhook address is registered with Zwift, not sent per rider.
// Needs ZWIFT_LINK_CLIENT_ID and ZWIFT_LINK_CLIENT_SECRET (from Zwift). Optional: ZWIFT_LINK_WEBHOOK_KEY, a secret word the webhook URL must carry.
//
// AI Coach (club + Cadence): the same OAuth is surfaced on the coach page /
// Cadence dashboard behind a SEPARATE, revocable consent. Only aggregates
// reach the coach (zFTP, zMAP, VO2max, racing score, recommended category —
// never weight, name, email or tokens; tokens stay AES-256-GCM sealed and are
// never staff-visible). A club rider who already connected Zwift for racing
// is NOT fed to the coach until they tick the coach consent; revoking that
// consent stops the coach feed without disconnecting Zwift, and a full
// disconnect unsubscribes, revokes at Zwift and deletes tokens/profile.
// Cadence customers connect through the club engine with a separate Zwift
// app (CADENCE_ZWIFT_LINK_CLIENT_ID/SECRET in the club hPanel env; redirect
// https://cadenceclub.coach/api/zwift/callback via the static bridge in
// bowmarh/cadenceclub api/zwift/.htaccess -> /api/cadence/zwift/callback).
// Until those are set, Cadence status honestly reports configured:false.
// Club redirect to register: https://club.cryogen.team/api/zwiftlink/callback
const crypto = require('crypto');

const CONSENT_TEXT = {
  club: 'I explicitly consent to the club coach using my Zwift aggregates only (zFTP, zMAP, VO2max, racing score and recommended category) for my coaching. I understand my weight, name and contact details are never sent to the model, tokens are encrypted and never shown to staff, connecting is optional, and I can revoke this consent or disconnect at any time.',
  cadence: 'I explicitly consent to Cadence using my Zwift aggregates only (zFTP, zMAP, VO2max, racing score and recommended category) for my coaching. I understand my weight, name and contact details are never sent to the model, tokens are encrypted and never shown to staff, connecting is optional, and I can disconnect at any time, which revokes access at Zwift and deletes my tokens and aggregates.',
};
const ACTIVE = new Set(['active', 'trialing']);

module.exports = function createZwiftLink({ redis, HttpError, requireRole, memberFromRequest, customers = null, signState, readState, siteUrl = '', fetchImpl = (...a) => fetch(...a), env = process.env, now = () => Date.now() }) {
  const AUTH = 'https://secure.zwift.com/auth/realms/zwift/protocol/openid-connect';
  const API = () => String(env.ZWIFT_LINK_API_BASE || 'https://us-or-rly101.zwift.com').replace(/\/+$/, '');
  const SCOPE = 'activity profile:read fitness_metrics:read';
  const clean = v => String(v || '').trim();
  const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  // audience: 'club' (owner = Zwift ID) | 'cadence' (owner = sha256(email))
  const AUD = {
    club: {
      cfg: () => ({ id: clean(env.ZWIFT_LINK_CLIENT_ID), secret: clean(env.ZWIFT_LINK_CLIENT_SECRET),
        redirect: clean(env.ZWIFT_LINK_REDIRECT_URI) || `${siteUrl}/api/zwiftlink/callback` }),
      links: 'cg:zwiftlink:links', prof: 'cg:zwiftlink:profiles', consent: 'cg:coach:zwiftlink-consent',
      notConfigured: 'Zwift Link is not configured yet. It needs ZWIFT_LINK_CLIENT_ID and ZWIFT_LINK_CLIENT_SECRET in hPanel and a redeploy. Nothing is connected.',
    },
    cadence: {
      cfg: () => ({ id: clean(env.CADENCE_ZWIFT_LINK_CLIENT_ID), secret: clean(env.CADENCE_ZWIFT_LINK_CLIENT_SECRET),
        redirect: clean(env.CADENCE_ZWIFT_LINK_REDIRECT_URI) || 'https://cadenceclub.coach/api/zwift/callback' }),
      links: 'cg:cadence:zwiftlink:links', prof: 'cg:cadence:zwiftlink:profiles', consent: 'cg:cadence:zwiftlink-consent',
      notConfigured: 'Zwift Link is not configured yet. A separate Cadence Zwift Link app needs creating, then CADENCE_ZWIFT_LINK_CLIENT_ID and CADENCE_ZWIFT_LINK_CLIENT_SECRET in the club hPanel env and a redeploy. Nothing is connected.',
    },
  };
  const K = { byUser: 'cg:zwiftlink:byuser', events: 'cg:zwiftlink:events', seen: 'cg:zwiftlink:seen', acts: 'cg:zwiftlink:acts', shape: 'cg:zwiftlink:shape' };
  const encKey = () => { const s = env.AUTH_ENC_KEY || env.ADMIN_PASSWORD || ''; return s ? crypto.createHash('sha256').update(`zwiftlink|${s}`).digest() : null; };
  const configured = (aud = 'club') => { const c = AUD[aud].cfg(); return !!(c.id && c.secret && (aud === 'cadence' || siteUrl) && encKey()); };
  function seal(obj) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', encKey(), iv), d = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]); return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.'); }
  function open(s) { try { const [iv, tag, d] = String(s).split('.').map(x => Buffer.from(x, 'base64')), c = crypto.createDecipheriv('aes-256-gcm', encKey(), iv); c.setAuthTag(tag); return JSON.parse(Buffer.concat([c.update(d), c.final()]).toString('utf8')); } catch (e) { return null; } }
  // The Zwift user id is the "sub" of the access token.
  const subOf = jwt => { try { return String((JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString()) || {}).sub || ''); } catch (e) { return ''; } };
  const uuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));
  const me = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  const cadenceOwner = email => sha256(clean(email).toLowerCase());
  async function customerForToken(token) {
    const t = clean(token).slice(0, 512);
    if (!t || !customers || typeof customers.byToken !== 'function') throw new HttpError(401, 'That Cadence link is not valid. Open the link from your welcome email.');
    const c = await customers.byToken(t);
    if (!c || !c.email) throw new HttpError(401, 'That Cadence link is not valid. Open the link from your welcome email.');
    return c;
  }
  async function coachOptIn(zwid) { const [c] = await redis([['HGET', 'cg:coach:consent', String(zwid)]]); return !!c; }
  async function consentOf(aud, owner) { const [raw] = await redis([['HGET', AUD[aud].consent, String(owner)]]); return parse(raw); }
  async function linkOf(aud, owner) { const [raw] = await redis([['HGET', AUD[aud].links, String(owner)]]); return parse(raw); }

  async function token(aud, params) {
    const c = AUD[aud].cfg(), r = await fetchImpl(`${AUTH}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, ...params }), signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`Zwift answered ${r.status}`);
    return r.json();
  }

  // A working access token: refreshed when it has expired (refresh tokens are single-use, so the new one is saved at once).
  async function access(aud, owner, force) {
    const l = await linkOf(aud, owner), t = l && open(l.tokens); if (!t) return null;
    if (!force && t.exp - now() > 120000) return { l, access: t.access };
    const r = await token(aud, { grant_type: 'refresh_token', refresh_token: t.refresh }), n = { access: r.access_token, refresh: r.refresh_token || t.refresh, exp: now() + (Number(r.expires_in) || 1800) * 1000, scope: r.scope || t.scope };
    l.tokens = seal(n); await redis([['HSET', AUD[aud].links, String(owner), JSON.stringify(l)]]);
    return { l, access: n.access };
  }
  async function api(aud, owner, method, path, body) {
    if (!API()) throw new Error('no API base');
    for (let tryNo = 0; tryNo < 2; tryNo++) {
      const a = await access(aud, owner, tryNo > 0); if (!a) throw new Error('not connected');
      const r = await fetchImpl(`${API()}${path}`, { method, headers: { Authorization: `Bearer ${a.access}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000) });
      if (r.status === 401 && tryNo === 0) continue;
      if (!r.ok) throw new Error(`Zwift answered ${r.status}`);
      return r.status === 204 ? {} : r.json().catch(() => ({}));
    }
  }
  // What fields Zwift really sends, so new features are built on facts: only the NAMES of fields (nested one level, no values) are kept, per endpoint, in one small hash.
  const keysOf = (v, depth = 0) => !v || typeof v !== 'object' || Array.isArray(v) ? [] : Object.keys(v).sort().flatMap(k => (depth < 1 && v[k] && typeof v[k] === 'object' && !Array.isArray(v[k]) ? [k, ...keysOf(v[k], depth + 1).map(x => `${k}.${x}`)] : [k])).slice(0, 80);
  const noteShape = (name, v) => redis([['HSET', K.shape, name, JSON.stringify({ at: new Date(now()).toISOString(), keys: keysOf(v) })]]).catch(() => {});
  const FEEDS = ['activity', 'racing-score', 'power-curve'];
  const subscribe = (aud, owner) => Promise.all(FEEDS.map(f => api(aud, owner, 'POST', `/api/thirdparty/${f}/subscribe`).then(() => true, () => false))).then(r => r.some(Boolean));
  // Keep a short summary of a fetched activity (never the FIT download link: it expires and is private). Club only:
  // Cadence keeps aggregates only, so no activity summaries are stored for subscribers.
  async function pullActivity(zwid, activityId) {
    const a = await api('club', zwid, 'GET', `/api/thirdparty/activity/${activityId}`), n = v => (Number.isFinite(Number(v)) ? Number(v) : null);
    noteShape('activity', a);
    const rec = { id: String(a.activityId || activityId), zwid: String(zwid), name: String(a.activityName || '').slice(0, 120), start: String(a.startDateTime || ''), sport: String(a.sport || ''), ms: n(a.totalDurationInMilliSec), m: n(a.distanceInMeters), up: n(a.elevationInMeters), w: n(a.avgWatts), hr: n(a.avgHeartRateinBPM), eventId: a.eventId == null ? '' : String(a.eventId) };
    await redis([['HSET', K.acts, `${zwid}:${rec.id}`, JSON.stringify(rec)]]);
    return rec;
  }
  // The rider's power profile (zFTP, zMAP, VO2max, recommended category): what zwiftracing.app-style tools show, straight from Zwift.
  async function pullProfile(aud, owner) {
    const [p0, r0] = await Promise.allSettled([api(aud, owner, 'GET', '/api/link/power-curve/power-profile'), api(aud, owner, 'GET', '/api/link/racing-profile?includeCompetitionMetrics=true')]);
    if (p0.status !== 'fulfilled' && r0.status !== 'fulfilled') throw p0.reason;
    if (p0.status === 'fulfilled') noteShape('power-profile', p0.value); if (r0.status === 'fulfilled') noteShape('racing-profile', r0.value);
    const p = p0.status === 'fulfilled' ? p0.value : {}, cm = r0.status === 'fulfilled' ? (r0.value.competitionMetrics || {}) : {}, n = v => (Number.isFinite(Number(v)) && v !== null ? Number(v) : null);
    const rec = { zwid: String(owner), zftp: n(p.zftp != null ? p.zftp : cm.zftp), zmap: n(p.zmap != null ? p.zmap : cm.zmap), vo2max: n(p.vo2max != null ? p.vo2max : cm.vo2max), racingScore: n(cm.racingScore), category: String(p.category || cm.category || '').slice(0, 1), categoryWomen: String(p.categoryWomen || cm.categoryWomen || '').slice(0, 1), valid: p.validPowerProfile !== false, at: new Date(now()).toISOString() };
    // Weight is kept club-side only (existing racing checks use it); Cadence
    // stores aggregates only, and the coach feed drops it for both.
    if (aud === 'club') rec.kg = (p.weightInGrams || cm.weightInGrams) ? Math.round((p.weightInGrams || cm.weightInGrams) / 100) / 10 : null;
    // Keep a dated snapshot whenever a figure changes, so the rider can see their power profile trend over time (club only).
    if (aud === 'club') {
      const [prev] = await redis([['HGET', AUD[aud].prof, String(owner)]]), o = parse(prev) || {}, keys = ['zftp', 'zmap', 'vo2max', 'racingScore'];
      if (keys.some(k => o[k] !== rec[k])) await redis([['LPUSH', `cg:zwiftlink:hist:${owner}`, JSON.stringify({ at: new Date(now()).toISOString(), zftp: rec.zftp, zmap: rec.zmap, vo2max: rec.vo2max, racingScore: rec.racingScore })], ['LTRIM', `cg:zwiftlink:hist:${owner}`, 0, 399]]).catch(() => {});
    }
    await redis([['HSET', AUD[aud].prof, String(owner), JSON.stringify(rec)]]);
    return rec;
  }
  // Aggregates only, for the coach. Never weight, identity or tokens.
  function aggregatesOf(rec) {
    if (!rec) return null;
    const out = {};
    if (rec.zftp != null) out.zftpW = Math.round(rec.zftp);
    if (rec.zmap != null) out.zmapW = Math.round(rec.zmap);
    if (rec.vo2max != null) out.vo2max = Math.round(rec.vo2max * 10) / 10;
    if (rec.racingScore != null) out.racingScore = Math.round(rec.racingScore);
    if (/^[A-E]$/.test(rec.category || '')) out.category = rec.category;
    if (rec.at) out.updatedAt = rec.at;
    return Object.keys(out).length ? out : null;
  }
  async function aggregates(aud, owner) {
    if (aud === 'club' && !(await coachOptIn(owner))) return null;
    if (!(await consentOf(aud, owner))) return null;   // separate coach consent, revocable
    const [raw] = await redis([['HGET', AUD[aud].prof, String(owner)]]);
    return aggregatesOf(parse(raw));
  }
  const aggregatesForCadence = email => aggregates('cadence', cadenceOwner(email));

  function setupGuide(aud) {
    const pre = aud === 'club' ? '' : 'CADENCE_';
    return { provider: 'zwift', label: 'Zwift Link',
      portalLabel: 'Zwift Link developer portal', portalUrl: 'https://www.zwift.com/link',
      redirectUri: AUD[aud].cfg().redirect,
      envNames: [pre + 'ZWIFT_LINK_CLIENT_ID', pre + 'ZWIFT_LINK_CLIENT_SECRET',
        pre + 'ZWIFT_LINK_REDIRECT_URI (optional override — leave unset to use the redirect below)'],
      steps: [
        'In the Zwift Link developer portal, ' + (aud === 'club' ? 'use the club app' : 'create a separate Cadence app') + ' and register this exact redirect URI (character for character, no trailing slash): ' + AUD[aud].cfg().redirect,
        'Scopes requested: ' + SCOPE + ' (activity notifications, profile and fitness metrics; the coach only ever receives zFTP/zMAP/VO2max/racing-score/category aggregates).',
        'Copy the Client ID and Client Secret into hPanel (club site env) as ' + pre + 'ZWIFT_LINK_CLIENT_ID and ' + pre + 'ZWIFT_LINK_CLIENT_SECRET, then redeploy. Never paste the secret into chat or the app.',
        'The webhook URL registered with Zwift stays https://club.cryogen.team/api/zwiftlink/webhook for both audiences; notifications are routed by the connected account.',
        'Come back here: the card switches to Connect Zwift.',
      ] };
  }
  async function status(aud, owner, coachOk) {
    const l = owner ? await linkOf(aud, owner) : null;
    const consent = owner ? await consentOf(aud, owner) : null;
    const connected = !!l;
    const [raw] = owner ? await redis([['HGET', AUD[aud].prof, String(owner)]]) : [null];
    return { provider: 'zwift', configured: configured(aud), connected,
      coachConsent: !!consent, coachOptIn: coachOk === undefined ? undefined : !!coachOk,
      scope: SCOPE, consentText: CONSENT_TEXT[aud], setupGuide: setupGuide(aud),
      connectedAt: connected ? l.at || null : null,
      aggregates: consent ? aggregatesOf(parse(raw)) : null,
      detail: !configured(aud) ? AUD[aud].notConfigured
        : connected && consent ? 'Connected. Your coach uses Zwift aggregates only (zFTP, zMAP, VO2max, racing score, category); weight and raw Zwift data never reach the model, and tokens are encrypted and never shown to staff.'
        : connected ? 'Zwift is connected, but your coach is not using it yet. Tick the separate consent to let the coach use your Zwift aggregates — no need to reconnect.'
        : 'Connect Zwift so your coach can use zFTP, zMAP, VO2max, racing score and category aggregates. Weight and raw Zwift data never reach the model.' };
  }
  function authorizeUrl(aud, owner, coach) {
    const c = AUD[aud].cfg();
    const state = signState({ aud, owner: String(owner), ...(aud === 'club' ? { zwid: String(owner) } : {}), coach: coach ? 1 : 0,
      consentAt: coach ? new Date(now()).toISOString() : '', nonce: crypto.randomBytes(18).toString('base64url') });
    return `${AUTH}/auth?${new URLSearchParams({ client_id: c.id, response_type: 'code', scope: SCOPE, redirect_uri: c.redirect, state })}`;
  }
  // Coach connect: separate consent required. Already connected (e.g. for
  // club racing) -> record consent only, no second OAuth round-trip.
  async function coachConnect(aud, owner, consentOk) {
    if (!configured(aud)) throw new HttpError(503, AUD[aud].notConfigured);
    if (!consentOk) throw new HttpError(400, 'Tick the separate Zwift consent to connect.');
    if (aud === 'club' && !(await coachOptIn(owner))) throw new HttpError(403, 'Say yes to the AI Coach first; Zwift is an optional extra for opted-in riders.');
    if (await linkOf(aud, owner)) {
      await redis([['HSET', AUD[aud].consent, String(owner), JSON.stringify({ consent: true, consentAt: new Date(now()).toISOString(), version: 1 })]]);
      pullProfile(aud, owner).catch(() => {});
      return { authorizeUrl: null, ...(await status(aud, owner)) };
    }
    return { authorizeUrl: authorizeUrl(aud, owner, true) };
  }
  async function disconnect(aud, owner) {
    const l = await linkOf(aud, owner);
    if (l) {
      for (const f of FEEDS) await api(aud, owner, 'DELETE', `/api/thirdparty/${f}/subscribe`).catch(() => {});
      const t = open(l.tokens), c = AUD[aud].cfg();
      if (t && c.id) await fetchImpl(`${AUTH}/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, token: t.refresh }), signal: AbortSignal.timeout(6000) }).catch(() => {});
    }
    const cmds = [['HDEL', AUD[aud].links, String(owner)], ['HDEL', AUD[aud].prof, String(owner)], ['HDEL', AUD[aud].consent, String(owner)],
      ...(l && l.user ? [['HDEL', K.byUser, l.user]] : [])];
    if (aud === 'club') {   // activity summaries go too
      const [h] = await redis([['HGETALL', K.acts]]);
      for (let i = 0; i < (h || []).length; i += 2) if (String(h[i]).startsWith(`${owner}:`)) cmds.push(['HDEL', K.acts, h[i]]);
    }
    await redis(cmds);
    return { disconnected: !!l, ...(await status(aud, owner)) };
  }

  // Zwift sends the rider back here with a code; the state we signed says who started it. Returns
  // 'ok', 'denied', 'expired', 'consent_required', 'not_configured' or 'failed'.
  async function callback(query = {}) {
    const st = readState(String(query.state || ''));
    const aud = st && st.aud === 'cadence' ? 'cadence' : 'club';
    if (!configured(aud)) return aud === 'cadence' ? 'not_configured' : 'failed';
    if (query.error) return 'denied';
    const owner = st && (st.owner || st.zwid);
    if (!st || !owner || !st.nonce) return 'expired';
    const [fresh] = await redis([['SET', `cg:zwiftlink:oauth:${st.nonce}`, '1', 'EX', 900, 'NX']]);
    if (fresh !== 'OK') return 'expired';   // each connect link works once
    if (st.coach && aud === 'club' && !(await coachOptIn(owner))) return 'consent_required';
    try {
      const t = await token(aud, { grant_type: 'authorization_code', code: String(query.code || ''), redirect_uri: AUD[aud].cfg().redirect }), user = subOf(t.access_token);
      if (!t.access_token || !t.refresh_token || !uuid(user)) return 'failed';
      const cmds = [['HSET', AUD[aud].links, String(owner), JSON.stringify({ user, tokens: seal({ access: t.access_token, refresh: t.refresh_token, exp: now() + (Number(t.expires_in) || 1800) * 1000, scope: t.scope || '' }), at: new Date(now()).toISOString() })],
        ['HSET', K.byUser, user, aud === 'club' ? String(owner) : `cadence:${owner}`]];
      if (st.coach) cmds.push(['HSET', AUD[aud].consent, String(owner), JSON.stringify({ consent: true, consentAt: st.consentAt || new Date(now()).toISOString(), version: 1 })]);
      await redis(cmds);
      subscribe(aud, owner).then(() => pullProfile(aud, owner)).catch(() => {});   // not awaited: the rider is back on the site at once
      return 'ok';
    } catch (e) { return 'failed'; }
  }
  // The notification from Zwift. Always cheap: record it and say OK (Zwift wants a 204 and retries anything else).
  async function webhook(body, key) {
    const want = env.ZWIFT_LINK_WEBHOOK_KEY || ''; if (want && String(key || '') !== want) return { status: 403 };
    const n = body && typeof body === 'object' ? body : {}, id = String(n.notificationId || '');
    if (!['ActivitySaved', 'RacingScoreUpdated', 'PowerCurveMetricsUpdated', 'WorkoutProgressChanged', 'UserDisconnected'].includes(n.notificationType) || !uuid(n.userId) || !uuid(id)) return { status: 204, ignored: true };   // never make Zwift retry rubbish
    const [fresh] = await redis([['HSETNX', K.seen, id, '1']]);
    if (!fresh) return { status: 204, duplicate: true };
    const [mapped] = await redis([['HGET', K.byUser, n.userId]]);
    const aud = mapped && String(mapped).startsWith('cadence:') ? 'cadence' : 'club';
    const owner = mapped ? String(mapped).replace(/^cadence:/, '') : '';
    if (n.notificationType === 'UserDisconnected' && owner) {
      await redis([['HDEL', AUD[aud].links, owner], ['HDEL', K.byUser, n.userId], ['HDEL', AUD[aud].prof, owner], ['HDEL', AUD[aud].consent, owner]]);
    }
    const rec = { id, type: n.notificationType, user: n.userId, zwid: aud === 'club' ? owner : '', activityId: String(n.activityId || '').replace(/\D/g, '').slice(0, 20), eventId: String((n.metadata || {}).eventId || '').replace(/\D/g, '').slice(0, 20), subgroupId: String((n.metadata || {}).eventSubgroupId || '').replace(/\D/g, '').slice(0, 20), at: new Date(now()).toISOString() };
    await redis([['LPUSH', K.events, JSON.stringify(rec)], ['LTRIM', K.events, 0, 499]]);
    if (owner && n.notificationType === 'ActivitySaved') {
      if (aud === 'club' && rec.activityId) pullActivity(owner, rec.activityId).then(() => pullProfile('club', owner)).catch(() => {});   // after answering Zwift
      else pullProfile(aud, owner).catch(() => {});   // Cadence: aggregates refresh only, no activity stored
    }
    if (owner && (n.notificationType === 'RacingScoreUpdated' || n.notificationType === 'PowerCurveMetricsUpdated')) pullProfile(aud, owner).catch(() => {});
    return { status: 204 };
  }

  const routes = {
    // Public honest state, nothing about any rider/subscriber.
    'GET /api/zwiftlink/status': async () => ({ configured: configured('club'), scope: SCOPE, setupGuide: setupGuide('club'),
      detail: configured('club') ? 'Zwift Link is configured. Opted-in coach riders can connect from the AI Coach page.' : AUD.club.notConfigured }),
    'GET /api/cadence/zwiftlink/public-status': async () => ({ configured: configured('cadence'), scope: SCOPE, setupGuide: setupGuide('cadence'),
      detail: configured('cadence') ? 'Zwift Link is configured for Cadence. Subscribers can connect from their dashboard.' : AUD.cadence.notConfigured }),
    'GET /api/me/zwiftlink': async req => { const m = me(req), l = await linkOf('club', m.zwid); return { configured: configured('club'), connected: !!l, since: l ? l.at : '' }; },
    'GET /api/me/zwiftlink/start': async req => {
      const m = me(req); if (!configured('club')) throw new HttpError(409, 'Connecting Zwift is not switched on for the club yet.');
      return { url: authorizeUrl('club', m.zwid, false) };
    },
    'POST /api/me/zwiftlink/disconnect': async req => { const m = me(req); await disconnect('club', m.zwid); return { connected: false }; },
    'GET /api/me/zwiftlink/activities': async req => {
      const m = me(req), [h] = await redis([['HGETALL', K.acts]]), out = [];
      for (let i = 0; i < (h || []).length; i += 2) if (String(h[i]).startsWith(`${m.zwid}:`)) { const v = parse(h[i + 1]); if (v) out.push(v); }
      return { activities: out.sort((a, b) => String(b.start).localeCompare(String(a.start))).slice(0, 50) };
    },
    'GET /api/me/zwiftlink/profile': async req => { const m = me(req), [raw] = await redis([['HGET', AUD.club.prof, m.zwid]]); return { profile: parse(raw) }; },
    // AI Coach (club): separate consent, aggregates only.
    'GET /api/coach/zwiftlink': async req => { const m = me(req); return status('club', m.zwid, await coachOptIn(m.zwid)); },
    'POST /api/coach/zwiftlink/connect': async (req, body) => { const m = me(req); return coachConnect('club', m.zwid, !!(body && body.consent === true)); },
    'POST /api/coach/zwiftlink/sync': async req => { const m = me(req);
      if (!(await coachOptIn(m.zwid)) || !(await consentOf('club', m.zwid))) throw new HttpError(403, 'Zwift coach consent is off, so nothing was read.');
      await pullProfile('club', m.zwid).catch(() => {});
      return status('club', m.zwid, true); },
    // Revoke coach consent only: Zwift stays connected for racing, coach feed stops.
    'POST /api/coach/zwiftlink/revoke-coach': async req => { const m = me(req);
      await redis([['HDEL', AUD.club.consent, m.zwid]]);
      return status('club', m.zwid, await coachOptIn(m.zwid)); },
    'POST /api/coach/zwiftlink/disconnect': async req => disconnect('club', me(req).zwid),
    // Cadence (personal token link; active/trialing connect+sync, any may disconnect)
    'GET /api/cadence/zwiftlink/status': async (req, body, query) => { const c = await customerForToken(query && query.token);
      return status('cadence', cadenceOwner(c.email)); },
    'POST /api/cadence/zwiftlink/sync': async (req, body) => { const c = await customerForToken(body && body.token);
      if (!ACTIVE.has(String(c.status || '').toLowerCase())) throw new HttpError(403, 'Your Cadence subscription is not active, so Zwift cannot sync. You can still disconnect.');
      if (!(await consentOf('cadence', cadenceOwner(c.email)))) throw new HttpError(403, 'Zwift consent is off, so nothing was read.');
      await pullProfile('cadence', cadenceOwner(c.email)).catch(() => {});
      return status('cadence', cadenceOwner(c.email)); },
    'POST /api/cadence/zwiftlink/disconnect': async (req, body) => { const c = await customerForToken(body && body.token);
      return disconnect('cadence', cadenceOwner(c.email)); },
    // Aliases under the slug the merged Cadence dashboard card uses (ZWIFT_SLUG='zwift').
    'GET /api/cadence/zwift/status': async (req, body, query) => routes['GET /api/cadence/zwiftlink/status'](req, body, query),
    'GET /api/cadence/zwift/public-status': async () => routes['GET /api/cadence/zwiftlink/public-status'](),
    'POST /api/cadence/zwift/sync': async (req, body) => routes['POST /api/cadence/zwiftlink/sync'](req, body),
    'POST /api/cadence/zwift/disconnect': async (req, body) => routes['POST /api/cadence/zwiftlink/disconnect'](req, body),
    // Staff: how many riders are connected and the latest notifications. Numbers only, never tokens.
    'GET /api/zwiftlink/events': async req => {
      requireRole(req, ['admin', 'mod']);
      const [n, list, ph, sh] = await redis([['HLEN', AUD.club.links], ['LRANGE', K.events, 0, 49], ['HGETALL', AUD.club.prof], ['HGETALL', K.shape]]), profiles = [], fields = {};
      for (let i = 1; i < (sh || []).length; i += 2) fields[sh[i - 1]] = parse(sh[i]);
      for (let i = 1; i < (ph || []).length; i += 2) { const v = parse(ph[i]); if (v) profiles.push(v); }
      return { configured: configured('club'), connected: Number(n) || 0, profiles, fields, events: (list || []).map(parse).filter(Boolean) };
    },
  };
  // What Zwift says about a connected rider (racing score, zFTP, recommended category), or null. Used to fill in a rider's category when nobody has set one.
  const profileOf = async zwid => { const [raw] = await redis([['HGET', AUD.club.prof, String(zwid)]]); return parse(raw); };
  // All Zwift activities for a rider, newest first, same store as the activities route.
  const activitiesOf = async zwid => { const [h] = await redis([['HGETALL', K.acts]]), out = []; for (let i = 0; i < (h || []).length; i += 2) if (String(h[i]).startsWith(`${zwid}:`)) { const v = parse(h[i + 1]); if (v) out.push(v); } return out.sort((a, b) => String(b.start).localeCompare(String(a.start))); };
  // Everyone connected and their latest Zwift numbers, for the cryogen.team plugin (signed server-to-server call). Numbers only: no names, emails or tokens.
  const allProfiles = async () => {
    const [keys, ph] = await redis([['HKEYS', AUD.club.links], ['HGETALL', AUD.club.prof]]), profiles = [];
    for (let i = 1; i < (ph || []).length; i += 2) {
      const v = parse(ph[i]); if (!v || !/^\d{1,12}$/.test(String(v.zwid))) continue;
      profiles.push({ zwid: String(v.zwid), zftp: v.zftp, zmap: v.zmap, vo2max: v.vo2max, racingScore: v.racingScore, category: v.category || '', kg: v.kg, at: v.at || '' });
    }
    return { connected: (keys || []).filter(k => /^\d{1,12}$/.test(String(k))).map(String), profiles };
  };
  return { routes, profileOf, activitiesOf, allProfiles, callback, webhook, configured, status, coachConnect, disconnect,
    aggregates, aggregatesForCadence, cadenceOwner, customerForToken, ACTIVE, CONSENT_TEXT,
    subscribe: zwid => subscribe('club', zwid), redirectUrl: () => AUD.club.cfg().redirect };
};
