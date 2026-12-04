'use strict';
// Zwift Link: a rider connects their Zwift account to the club app (OAuth), and Zwift tells the app when they finish an activity or workout (a webhook).
// This is the plumbing: connecting, keeping the tokens safe (encrypted), receiving and de-duplicating the notifications, and handling a rider disconnecting.
// Reading the activity itself needs the Zwift activity endpoints, which are added once those docs are available; until then the notification is stored as a record.
// Needs ZWIFT_LINK_CLIENT_ID and ZWIFT_LINK_CLIENT_SECRET (from Zwift). Optional: ZWIFT_LINK_WEBHOOK_KEY, a secret word the webhook URL must carry.
const crypto = require('crypto');

module.exports = function createZwiftLink({ redis, HttpError, requireRole, memberFromRequest, signState, readState, siteUrl = '', fetchImpl = (...a) => fetch(...a), env = process.env, now = () => Date.now() }) {
  const AUTH = 'https://secure.zwift.com/auth/realms/zwift/protocol/openid-connect';
  const K = { links: 'cg:zwiftlink:links', byUser: 'cg:zwiftlink:byuser', events: 'cg:zwiftlink:events', seen: 'cg:zwiftlink:seen' };
  const SCOPE = 'activity profile:read';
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
      return 'ok';
    } catch (e) { return 'failed'; }
  }
  // The notification from Zwift. Always cheap: record it and say OK (Zwift retries anything that is not a 200, and gives up after four seconds).
  async function webhook(body, key) {
    const want = env.ZWIFT_LINK_WEBHOOK_KEY || ''; if (want && String(key || '') !== want) return { status: 403 };
    const n = body && typeof body === 'object' ? body : {}, id = String(n.notificationId || '');
    if (!['ActivitySaved', 'WorkoutProgressChanged', 'UserDisconnected'].includes(n.notificationType) || !uuid(n.userId) || !uuid(id)) return { status: 200, ignored: true };   // never make Zwift retry rubbish
    const [fresh] = await redis([['HSETNX', K.seen, id, '1']]);
    if (!fresh) return { status: 200, duplicate: true };
    const [zwid] = await redis([['HGET', K.byUser, n.userId]]);
    if (n.notificationType === 'UserDisconnected') { if (zwid) await redis([['HDEL', K.links, zwid], ['HDEL', K.byUser, n.userId]]); }
    const rec = { id, type: n.notificationType, user: n.userId, zwid: zwid || '', activityId: String(n.activityId || '').replace(/\D/g, '').slice(0, 20), eventId: String((n.metadata || {}).eventId || '').replace(/\D/g, '').slice(0, 20), subgroupId: String((n.metadata || {}).eventSubgroupId || '').replace(/\D/g, '').slice(0, 20), at: new Date(now()).toISOString() };
    await redis([['LPUSH', K.events, JSON.stringify(rec)], ['LTRIM', K.events, 0, 499]]);
    return { status: 200 };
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
      await redis([['HDEL', K.links, m.zwid], ...(l ? [['HDEL', K.byUser, l.user]] : [])]);
      return { connected: false };
    },
    // Staff: how many riders are connected and the latest notifications.
    'GET /api/zwiftlink/events': async req => {
      requireRole(req, ['admin', 'mod']);
      const [n, list] = await redis([['HLEN', K.links], ['LRANGE', K.events, 0, 49]]);
      return { configured: configured(), connected: Number(n) || 0, events: (list || []).map(parse).filter(Boolean) };
    },
  };
  return { routes, callback, webhook, configured, redirectUrl: () => cfg().redirect };
};
