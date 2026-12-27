'use strict';
// New sign-ups waiting for approval, decided from Discord. cryogen.team tells the app (signed, like the members-changed ping) when someone signs up and
// needs approving; the app posts a message in the admin channel with three buttons: Full member, Associate, Decline. A tap is checked in
// lib/discord-interactions.js (only people who can manage the Discord server may decide), then passed on to the website, which approves or declines the
// account, makes the club record, sends the welcome and sets the roles. The website does the real work and is safe to ask twice.
const crypto = require('crypto');

module.exports = function createSignupApprovals({ redis, fetchImpl = (...a) => fetch(...a), wpBase, wpAuth, fallback = null, esc = t => String(t == null ? '' : t) }) {
  const API = 'https://discord.com/api/v10';
  const bot = () => (process.env.DISCORD_BOT_TOKEN || '').trim();
  const channel = () => (process.env.DISCORD_ADMIN_CHANNEL_ID || '').trim();

  // custom_id is "su|<WordPress user id>|full|assoc|no".
  const buttons = (uid, joined) => [{ type: 1, components: [
    { type: 2, style: 3, label: 'Full member', custom_id: `su|${uid}|full` },
    { type: 2, style: 1, label: joined ? 'Keep Associate' : 'Associate', custom_id: `su|${uid}|assoc` },
    { type: 2, style: 4, label: joined ? 'Remove' : 'Decline', custom_id: `su|${uid}|no` },
  ] }];

  const SERIES = ['zrl', 'ttt', 'ladder', 'dirt'], LABEL = { zrl: 'ZRL', ttt: 'TTT', ladder: 'Ladder', dirt: 'DIRT' };
  const seriesOf = b => SERIES.filter(id => Array.isArray(b && b.series) && b.series.map(x => String(x).toLowerCase()).includes(id));
  const text = b => {
    const name = esc(String(b.name || '').trim() || 'A new rider'), z = /^\d{3,12}$/.test(String(b.zwift_id || '')) ? `[Zwift ID ${b.zwift_id}](<https://zwiftpower.com/profile.php?z=${b.zwift_id}>)` : 'no Zwift ID given';
    if (b.status === 'joined') { const want = seriesOf(b); return `🆕 **${name}** (${z}) just joined as an Associate and has their welcome.${want.length ? `\nInterested in: ${want.map(id => LABEL[id]).join(', ')}` : ''}\nTap the Zwift ID to open their ZwiftPower profile, check they are in the CRYO-GEN team, then choose:`.slice(0, 1900); }
    const why = b.status === 'awaiting_email_confirmation' ? 'has not confirmed their email yet' : 'is waiting for approval';
    return `🆕 **${name}** (${z}) just signed up and ${why}.\nTap the Zwift ID to open their ZwiftPower profile, check they are in the CRYO-GEN team, then choose:`.slice(0, 1900);
  };

  // Called when the website pushes a pending sign-up. Posts once per person. posted:false tells the website to send its plain line instead.
  async function announce(b) {
    const uid = Number(b && b.uid);
    if (!Number.isInteger(uid) || uid <= 0) return { ok: false, error: 'bad user id' };
    // The races ticked on the join form are kept for the rider's first visit to the app (interest only; the rider confirms there).
    const want = seriesOf(b), zw = String(b.zwift_id || '');
    if (want.length && /^\d{3,12}$/.test(zw)) await redis([['HSET', 'cg:interest:hoped', zw, JSON.stringify(want)]]).catch(() => {});
    if (!bot() || !channel()) return { ok: true, posted: false, reason: 'DISCORD_BOT_TOKEN and DISCORD_ADMIN_CHANNEL_ID are needed for the buttons' };
    const [first] = await redis([['SET', `cg:su:${uid}`, new Date().toISOString(), 'NX', 'EX', 14 * 86400]]);
    if (!first) return { ok: true, posted: true, duplicate: true };
    let r;
    try {
      r = await fetchImpl(`${API}/channels/${channel()}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bot ${bot()}`, 'User-Agent': 'cryogen-proxy/2.0' },
        body: JSON.stringify({ content: text(b), allowed_mentions: { parse: [] }, components: buttons(uid, b.status === 'joined') }), signal: AbortSignal.timeout(5000) });
    } catch (e) { r = { ok: false }; }
    if (!r.ok) { await redis([['DEL', `cg:su:${uid}`]]).catch(() => {}); return { ok: true, posted: false, reason: 'Discord refused the message' }; }
    return { ok: true, posted: true };
  }

  // A button tap: ask the website to apply the decision. Returns { ok, message }.
  async function decide(uid, choice, by) {
    const auth = wpAuth();
    if (!auth) return { ok: false, message: 'The app is not connected to WordPress (WP_API_USER / WP_API_APP_PASSWORD).' };
    const decision = { full: 'full', assoc: 'assoc', no: 'decline' }[choice];
    if (!decision || !Number.isInteger(uid) || uid <= 0) return { ok: false, message: 'That button is not recognised.' };
    let r;
    try {
      r = await fetchImpl(`${wpBase()}/new-members/${uid}/decision`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'cryogen-proxy/2.0', Authorization: `Basic ${Buffer.from(auth).toString('base64')}` },
        body: JSON.stringify({ decision, by: String(by || '').slice(0, 60) }), signal: AbortSignal.timeout(20000) });
    } catch (e) { return { ok: false, message: 'The website did not answer. Try again in a minute, or use WordPress → Users.' }; }
    let j = {}; try { j = await r.json(); } catch (e) { /* not JSON */ }
    if (r.status === 404 && !j.message) return { ok: false, message: 'The website plugin is too old for this button (needs 1.78.0). Use WordPress → Users for now.' };
    if (r.status === 401 || r.status === 403) return { ok: false, message: 'WordPress refused the app\'s login. Check WP_API_USER and WP_API_APP_PASSWORD.' };
    return { ok: !!j.ok, message: String(j.message || (r.ok ? 'Done.' : `The website answered ${r.status}.`)).slice(0, 300) };
  }

  // The website's signed push. Same signature rule as members-changed: HMAC-SHA256 of the raw body with WP_SYNC_SECRET, five-minute window.
  function verify(raw, sig, secret, now = Date.now(), maxSkew = 5 * 60000) {
    if (!secret) return { status: 503, error: 'WP_SYNC_SECRET is not set' };
    const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex'), got = String(sig || '');
    if (got.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected))) return { status: 401, error: 'bad signature' };
    let body; try { body = JSON.parse(raw); } catch (e) { return { status: 400, error: 'not JSON' }; }
    const ts = Number(body.ts) * 1000;
    if (!ts || Math.abs(now - ts) > maxSkew) return { status: 401, error: 'stale request' };
    return { status: 200, body };
  }

  return { announce, decide, verify, buttons, text };
};
