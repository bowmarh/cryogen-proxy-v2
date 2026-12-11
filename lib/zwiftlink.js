'use strict';
// Zwift Link: a rider connects their Zwift account to the club app (OAuth), and Zwift tells the app when they finish an activity or workout (a webhook).
// This is the plumbing: connecting, keeping the tokens safe (encrypted), receiving and de-duplicating the notifications, and handling a rider disconnecting.
// After connecting, the rider is subscribed to activity notifications; each ActivitySaved is fetched (summary only, no FIT file) and kept for the club.
// The Link API host defaults to https://us-or-rly101.zwift.com (override with ZWIFT_LINK_API_BASE). The webhook address is registered with Zwift, not sent per rider.
// Needs ZWIFT_LINK_CLIENT_ID and ZWIFT_LINK_CLIENT_SECRET (from Zwift). Optional: ZWIFT_LINK_WEBHOOK_KEY, a secret word the webhook URL must carry.
const crypto = require('crypto');

module.exports = function createZwiftLink({ redis, HttpError, requireRole, memberFromRequest, signState, readState, siteUrl = '', fetchImpl = (...a) => fetch(...a), env = process.env, now = () => Date.now() }) {
  const AUTH = 'https://secure.zwift.com/auth/realms/zwift/protocol/openid-connect';
  const K = { links: 'cg:zwiftlink:links', byUser: 'cg:zwiftlink:byuser', events: 'cg:zwiftlink:events', seen: 'cg:zwiftlink:seen' };
  const API = () => String(env.ZWIFT_LINK_API_BASE || 'https://us-or-rly101.zwift.com').replace(/\/+$/, '');
  K.acts = 'cg:zwiftlink:acts'; K.prof = 'cg:zwiftlink:profiles';
  const SCOPE = 'activity profile:read fitness_metrics:read';
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const cfg = () => ({ id: env.ZWIFT_LINK_CLIENT_ID || '', secret: env.ZWIFT_LINK_CLIENT_SECRET || '', redirect: `${siteUrl}/api/zwiftlink/callback` });
  const configured = () => { const c = cfg(); return !!(c.id && c.secret && siteUrl && encKey()); };
  const encKey = () => { const s = env.AUTH_ENC_KEY || env.ADMIN_PASSWORD || ''; return s ? crypto.createHash('sha256').update(`zwiftlink|${s}`).digest() : null; };
  function seal(obj) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', encKey(), iv), d = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]); return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.'); }
  function open(s) { try { const [iv, tag, d] = String(s).split('.').map(x => Buffer.from(x, 'base64')), c = crypto.createDecipheriv('aes-256-gcm', encKey(), iv); c.setAuthTag(tag); return JSON.parse(Buffer.concat([c.update(d), c.final()]).toString('utf8')); } catch (e) { return null; } }
  // The Zwift user id is the "sub" of the access token.
  const subOf = jwt => { try { return String((JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString()) || {}).sub || ''); } catch (e) { return ''; } };
  const uuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));
  const me = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };

  async function token(params) {
    const c = cfg(), r = await fetchImpl(`${AUTH}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, ...params }), signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`Zwift answered ${r.status}`);
    return r.json();
  }

  // A working access token for a rider: refreshed when it has expired (refresh tokens are single-use, so the new one is saved at once).
  async function access(zwid, force) {
    const [raw] = await redis([['HGET', K.links, String(zwid)]]), l = parse(raw), t = l && open(l.tokens); if (!t) return null;
    if (!force && t.exp - now() > 120000) return { l, access: t.access };
    const r = await token({ grant_type: 'refresh_token', refresh_token: t.refresh }), n = { access: r.access_token, refresh: r.refresh_token || t.refresh, exp: now() + (Number(r.expires_in) || 1800) * 1000, scope: r.scope || t.scope };
    l.tokens = seal(n); await redis([['HSET', K.links, String(zwid), JSON.stringify(l)]]);
    return { l, access: n.access };
  }
  async function api(zwid, method, path, body) {
    if (!API()) throw new Error('no API base');
    for (let tryNo = 0; tryNo < 2; tryNo++) {
      const a = await access(zwid, tryNo > 0); if (!a) throw new Error('not connected');
      const r = await fetchImpl(`${API()}${path}`, { method, headers: { Authorization: `Bearer ${a.access}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000) });
      if (r.status === 401 && tryNo === 0) continue;
      if (!r.ok) throw new Error(`Zwift answered ${r.status}`);
      return r.status === 204 ? {} : r.json().catch(() => ({}));
    }
  }
  const FEEDS = ['activity', 'racing-score', 'power-curve'];
  const subscribe = zwid => Promise.all(FEEDS.map(f => api(zwid, 'POST', `/api/thirdparty/${f}/subscribe`).then(() => true, () => false))).then(r => r.some(Boolean));
  // Keep a short summary of a fetched activity (never the FIT download link: it expires and is private).
  async function pullActivity(zwid, activityId) {
    const a = await api(zwid, 'GET', `/api/thirdparty/activity/${activityId}`), n = v => (Number.isFinite(Number(v)) ? Number(v) : null);
    const rec = { id: String(a.activityId || activityId), zwid: String(zwid), name: String(a.activityName || '').slice(0, 120), start: String(a.startDateTime || ''), sport: String(a.sport || ''), ms: n(a.totalDurationInMilliSec), m: n(a.distanceInMeters), up: n(a.elevationInMeters), w: n(a.avgWatts), hr: n(a.avgHeartRateinBPM), eventId: a.eventId == null ? '' : String(a.eventId) };
    await redis([['HSET', K.acts, `${zwid}:${rec.id}`, JSON.stringify(rec)]]);
    return rec;
  }
  // The rider's power profile (zFTP, zMAP, VO2max, recommended category): what zwiftracing.app-style tools show, straight from Zwift.
  async function pullProfile(zwid) {
    const [p0, r0] = await Promise.allSettled([api(zwid, 'GET', '/api/link/power-curve/power-profile'), api(zwid, 'GET', '/api/link/racing-profile?includeCompetitionMetrics=true')]);
    if (p0.status !== 'fulfilled' && r0.status !== 'fulfilled') throw p0.reason;
    const p = p0.status === 'fulfilled' ? p0.value : {}, cm = r0.status === 'fulfilled' ? (r0.value.competitionMetrics || {}) : {}, n = v => (Number.isFinite(Number(v)) && v !== null ? Number(v) : null);
    const rec = { zwid: String(zwid), zftp: n(p.zftp != null ? p.zftp : cm.zftp), zmap: n(p.zmap != null ? p.zmap : cm.zmap), vo2max: n(p.vo2max != null ? p.vo2max : cm.vo2max), racingScore: n(cm.racingScore), category: String(p.category || cm.category || '').slice(0, 1), categoryWomen: String(p.categoryWomen || cm.categoryWomen || '').slice(0, 1), kg: (p.weightInGrams || cm.weightInGrams) ? Math.round((p.weightInGrams || cm.weightInGrams) / 100) / 10 : null, valid: p.validPowerProfile !== false, at: new Date(now()).toISOString() };
    await redis([['HSET', K.prof, String(zwid), JSON.stringify(rec)]]);
    return rec;
  }
  // Zwift sends the rider back here with a code; the state we signed says who started it. Returns 'ok', 'denied', 'expired' or 'failed'.
  async function callback(query = {}) {
    if (!configured()) return 'failed';
    if (query.error) return 'denied';
    const st = readState(String(query.state || ''));
    if (!st || !st.zwid || !st.nonce) return 'expired';
    const [fresh] = await redis([['SET', `cg:zwiftlink:oauth:${st.nonce}`, '1', 'EX', 900, 'NX']]);
    if (fresh !== 'OK') return 'expired';   // each connect link works once
    try {
      const t = await token({ grant_type: 'authorization_code', code: String(query.code || ''), redirect_uri: cfg().redirect }), user = subOf(t.access_token);
      if (!t.access_token || !t.refresh_token || !uuid(user)) return 'failed';
      await redis([['HSET', K.links, String(st.zwid), JSON.stringify({ user, tokens: seal({ access: t.access_token, refresh: t.refresh_token, exp: now() + (Number(t.expires_in) || 1800) * 1000, scope: t.scope || '' }), at: new Date(now()).toISOString() })], ['HSET', K.byUser, user, String(st.zwid)]]);
      subscribe(st.zwid).then(() => pullProfile(st.zwid)).catch(() => {});   // not awaited: the rider is back on the site at once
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
    const [zwid] = await redis([['HGET', K.byUser, n.userId]]);
    if (n.notificationType === 'UserDisconnected') { if (zwid) await redis([['HDEL', K.links, zwid], ['HDEL', K.byUser, n.userId], ['HDEL', K.prof, zwid]]); }
    const rec = { id, type: n.notificationType, user: n.userId, zwid: zwid || '', activityId: String(n.activityId || '').replace(/\D/g, '').slice(0, 20), eventId: String((n.metadata || {}).eventId || '').replace(/\D/g, '').slice(0, 20), subgroupId: String((n.metadata || {}).eventSubgroupId || '').replace(/\D/g, '').slice(0, 20), at: new Date(now()).toISOString() };
    await redis([['LPUSH', K.events, JSON.stringify(rec)], ['LTRIM', K.events, 0, 499]]);
    if (n.notificationType === 'ActivitySaved' && zwid && rec.activityId) pullActivity(zwid, rec.activityId).then(() => pullProfile(zwid)).catch(() => {});   // after answering Zwift
    if (zwid && (n.notificationType === 'RacingScoreUpdated' || n.notificationType === 'PowerCurveMetricsUpdated')) pullProfile(zwid).catch(() => {});
    return { status: 204 };
  }

  const routes = {
    'GET /api/me/zwiftlink': async req => { const m = me(req), [raw] = await redis([['HGET', K.links, m.zwid]]), l = parse(raw); return { configured: configured(), connected: !!l, since: l ? l.at : '' }; },
    'GET /api/me/zwiftlink/start': async req => {
      const m = me(req); if (!configured()) throw new HttpError(409, 'Connecting Zwift is not switched on for the club yet.');
      const c = cfg(), state = signState({ zwid: m.zwid, nonce: Math.random().toString(36).slice(2) + now().toString(36) });
      return { url: `${AUTH}/auth?${new URLSearchParams({ client_id: c.id, response_type: 'code', scope: SCOPE, redirect_uri: c.redirect, state })}` };
    },
    'POST /api/me/zwiftlink/disconnect': async req => {
      const m = me(req), [raw] = await redis([['HGET', K.links, m.zwid]]), l = parse(raw);
      if (l) { for (const f of FEEDS) await api(m.zwid, 'DELETE', `/api/thirdparty/${f}/subscribe`).catch(() => {}); const t = open(l.tokens), c = cfg(); if (t) await fetchImpl(`${AUTH}/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, token: t.refresh }), signal: AbortSignal.timeout(6000) }).catch(() => {}); }
      await redis([['HDEL', K.links, m.zwid], ...(l ? [['HDEL', K.byUser, l.user]] : [])]);
      return { connected: false };
    },
    'GET /api/me/zwiftlink/activities': async req => {
      const m = me(req), [h] = await redis([['HGETALL', K.acts]]), out = [];
      for (let i = 0; i < (h || []).length; i += 2) if (String(h[i]).startsWith(`${m.zwid}:`)) { const v = parse(h[i + 1]); if (v) out.push(v); }
      return { activities: out.sort((a, b) => String(b.start).localeCompare(String(a.start))).slice(0, 50) };
    },
    'GET /api/me/zwiftlink/profile': async req => { const m = me(req), [raw] = await redis([['HGET', K.prof, m.zwid]]); return { profile: parse(raw) }; },
    // Staff: how many riders are connected and the latest notifications.
    'GET /api/zwiftlink/events': async req => {
      requireRole(req, ['admin', 'mod']);
      const [n, list, ph] = await redis([['HLEN', K.links], ['LRANGE', K.events, 0, 49], ['HGETALL', K.prof]]), profiles = [];
      for (let i = 1; i < (ph || []).length; i += 2) { const v = parse(ph[i]); if (v) profiles.push(v); }
      return { configured: configured(), connected: Number(n) || 0, profiles, events: (list || []).map(parse).filter(Boolean) };
    },
  };
  // What Zwift says about a connected rider (racing score, zFTP, recommended category), or null. Used to fill in a rider's category when nobody has set one.
  const profileOf = async zwid => { const [raw] = await redis([['HGET', K.prof, String(zwid)]]); return parse(raw); };
  // All Zwift activities for a rider, newest first, same store as the activities route.
  const activitiesOf = async zwid => { const [h] = await redis([['HGETALL', K.acts]]), out = []; for (let i = 0; i < (h || []).length; i += 2) if (String(h[i]).startsWith(`${zwid}:`)) { const v = parse(h[i + 1]); if (v) out.push(v); } return out.sort((a, b) => String(b.start).localeCompare(String(a.start))); };
  // Everyone connected and their latest Zwift numbers, for the cryogen.team plugin (signed server-to-server call). Numbers only: no names, emails or tokens.
  const allProfiles = async () => {
    const [keys, ph] = await redis([['HKEYS', K.links], ['HGETALL', K.prof]]), profiles = [];
    for (let i = 1; i < (ph || []).length; i += 2) {
      const v = parse(ph[i]); if (!v || !/^\d{1,12}$/.test(String(v.zwid))) continue;
      profiles.push({ zwid: String(v.zwid), zftp: v.zftp, zmap: v.zmap, vo2max: v.vo2max, racingScore: v.racingScore, category: v.category || '', kg: v.kg, at: v.at || '' });
    }
    return { connected: (keys || []).filter(k => /^\d{1,12}$/.test(String(k))).map(String), profiles };
  };
  return { routes, profileOf, activitiesOf, allProfiles, subscribe, callback, webhook, configured, redirectUrl: () => cfg().redirect };
};
