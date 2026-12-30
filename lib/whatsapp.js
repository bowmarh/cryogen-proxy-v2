'use strict';
// WhatsApp through a relay that runs on a computer signed in to Beeper (Beeper's API only exists on that computer, so the app cannot call it directly).
// The app posts a small JSON message to WHATSAPP_RELAY_URL (header X-Relay-Secret from WHATSAPP_RELAY_SECRET) and the relay sends it into the club's WhatsApp group.
// Each kind of message has its own switch in Admin, all off until an admin turns them on. A failure never blocks the original action: it is logged and shown in Admin.
const KEY = 'cg:wa:settings';
const TOPICS = {
  callouts: 'Ride cover call-outs (a ride that still needs a leader or sweeper)',
  studio: 'Studio posts: race sign-ups, results and announcements once staff approve them',
};
module.exports = function createWhatsApp({ redis, HttpError, requireRole, roleFromRequest, now = Date.now, fetchImpl = (...a) => fetch(...a) }) {
  const url = () => { const u = String(process.env.WHATSAPP_RELAY_URL || '').trim(); return /^https:\/\//i.test(u) ? u : ''; };
  const parse = s => { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } };
  async function load() {
    const [raw] = await redis([['GET', KEY]]), st = parse(raw) || {};
    return { topics: Object.fromEntries(Object.keys(TOPICS).map(t => [t, !!(st.topics && st.topics[t])])), last: st.last || null };
  }
  const save = st => redis([['SET', KEY, JSON.stringify(st)]]);
  async function post(topic, text) {
    const u = url(); if (!u) throw new Error('The relay address is not set (WHATSAPP_RELAY_URL).');
    const headers = { 'Content-Type': 'application/json' }; if (process.env.WHATSAPP_RELAY_SECRET) headers['X-Relay-Secret'] = process.env.WHATSAPP_RELAY_SECRET;
    const r = await fetchImpl(u, { method: 'POST', headers, body: JSON.stringify({ source: 'cryogen-club', topic, text: String(text).slice(0, 3500) }), signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`The relay answered ${r.status}.`);
  }
  // Sends one message if that topic is on and the relay is set up. Returns true when sent; never throws.
  async function send(topic, text) {
    if (!TOPICS[topic] || !text || !url()) return false;
    const st = await load().catch(() => null); if (!st || !st.topics[topic]) return false;
    let last;
    try { await post(topic, text); last = { at: new Date(now()).toISOString(), ok: true, topic }; }
    catch (e) { console.error('WhatsApp relay failed:', e.message); last = { at: new Date(now()).toISOString(), ok: false, topic, error: String(e.message).slice(0, 160) }; }
    await save({ topics: st.topics, last }).catch(() => {});
    return last.ok;
  }
  const view = async req => { const st = await load(); return { relay: !!url(), secret: !!process.env.WHATSAPP_RELAY_SECRET, canChange: roleFromRequest(req) === 'admin', topics: Object.entries(TOPICS).map(([id, label]) => ({ id, label, on: st.topics[id] })), last: st.last }; };
  const routes = {
    'GET /api/whatsapp': async req => { requireRole(req, ['admin', 'mod']); return view(req); },
    'POST /api/whatsapp/settings': async (req, body) => {
      requireRole(req, ['admin']);
      const t = String(body.topic || ''); if (!TOPICS[t]) throw new HttpError(400, 'Unknown message type.');
      const st = await load(); st.topics[t] = body.on === true; await save(st); return view(req);
    },
    'POST /api/whatsapp/test': async req => {
      requireRole(req, ['admin']);
      if (!url()) throw new HttpError(409, 'The relay address is not set yet.');
      try { await post('test', '✅ CRYO-GEN club app: WhatsApp test message.'); } catch (e) { throw new HttpError(502, e.message); }
      return { ok: true };
    },
  };
  return { routes, send, TOPICS };
};
