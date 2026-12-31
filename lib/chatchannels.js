'use strict';
// Slack and Telegram as extra places the club can speak (next to Discord and WhatsApp). Each channel and each kind of message has its own switch in Admin, all off
// until an admin turns them on. Slack needs one incoming-webhook address (SLACK_WEBHOOK_URL); Telegram reuses the Studio bot (TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID).
// A failure never blocks the original action: it is logged and shown in Admin. Nothing here is ever sent to a rider directly.
const KEY = 'cg:chat:settings';
const CHANNELS = { slack: 'Slack', telegram: 'Telegram' };
const TOPICS = { callouts: 'Ride cover call-outs (a ride that still needs a leader or sweeper)', staff: 'Staff alerts: the "Needs you" summary and urgent items' };
module.exports = function createChatChannels({ redis, HttpError, requireRole, roleFromRequest, now = Date.now, fetchImpl = (...a) => fetch(...a) }) {
  const env = k => String(process.env[k] || '').trim();
  const ready = {
    slack: () => /^https:\/\/hooks\.slack\.com\/services\//.test(env('SLACK_WEBHOOK_URL')),
    telegram: () => !!(env('TELEGRAM_BOT_TOKEN') && env('TELEGRAM_CHAT_ID')),
  };
  const parse = s => { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } };
  async function load() {
    const [raw] = await redis([['GET', KEY]]), st = parse(raw) || {}, out = { on: {}, last: st.last || {} };
    for (const c of Object.keys(CHANNELS)) out.on[c] = Object.fromEntries(Object.keys(TOPICS).map(t => [t, !!(st.on && st.on[c] && st.on[c][t])]));
    return out;
  }
  const save = st => redis([['SET', KEY, JSON.stringify(st)]]);
  async function post(channel, text) {
    const t = String(text).slice(0, 3500);
    if (channel === 'slack') {
      const r = await fetchImpl(env('SLACK_WEBHOOK_URL'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: t.replace(/\*\*/g, '*') }), signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`Slack answered ${r.status}.`);
    } else {
      const r = await fetchImpl(`https://api.telegram.org/bot${env('TELEGRAM_BOT_TOKEN')}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: env('TELEGRAM_CHAT_ID'), text: t.replace(/\*\*/g, ''), disable_web_page_preview: true }), signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`Telegram answered ${r.status}.`);
    }
  }
  // Sends to every channel that is set up and switched on for this kind of message. Resolves true if at least one went; never throws.
  async function send(topic, text) {
    if (!TOPICS[topic] || !text) return false;
    const channels = Object.keys(CHANNELS).filter(c => ready[c]()); if (!channels.length) return false;
    const st = await load().catch(() => null); if (!st) return false;
    const live = channels.filter(c => st.on[c][topic]); if (!live.length) return false;
    let any = false;
    for (const c of live) {
      try { await post(c, text); st.last[c] = { at: new Date(now()).toISOString(), ok: true, topic }; any = true; }
      catch (e) { console.error(`${CHANNELS[c]} post failed:`, e.message); st.last[c] = { at: new Date(now()).toISOString(), ok: false, topic, error: String(e.message).slice(0, 160) }; }
    }
    await save({ on: st.on, last: st.last }).catch(() => {});
    return any;
  }
  const view = async req => { const st = await load(); return { canChange: roleFromRequest(req) === 'admin', topics: Object.entries(TOPICS).map(([id, label]) => ({ id, label })), channels: Object.entries(CHANNELS).map(([id, label]) => ({ id, label, ready: ready[id](), on: st.on[id], last: st.last[id] || null })) }; };
  const routes = {
    'GET /api/chat-channels': async req => { requireRole(req, ['admin', 'mod']); return view(req); },
    'POST /api/chat-channels/settings': async (req, body) => {
      requireRole(req, ['admin']);
      const c = String(body.channel || ''), t = String(body.topic || ''); if (!CHANNELS[c] || !TOPICS[t]) throw new HttpError(400, 'Unknown channel or message type.');
      const st = await load(); st.on[c][t] = body.on === true; await save({ on: st.on, last: st.last }); return view(req);
    },
    'POST /api/chat-channels/test': async (req, body) => {
      requireRole(req, ['admin']);
      const c = String(body.channel || ''); if (!CHANNELS[c]) throw new HttpError(400, 'Unknown channel.');
      if (!ready[c]()) throw new HttpError(409, `${CHANNELS[c]} is not set up yet.`);
      try { await post(c, `✅ CRYO-GEN club app: ${CHANNELS[c]} test message.`); } catch (e) { throw new HttpError(502, e.message); }
      return { ok: true };
    },
  };
  return { routes, send, CHANNELS, TOPICS };
};
