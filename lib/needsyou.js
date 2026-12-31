'use strict';
// "Needs you": one list for staff of everything waiting on a person (the Gmail / Linear inbox idea), gathered from the parts of the app that already
// know: feedback, team-change requests, riders stuck on onboarding, the AI triage desk, sheet sync, and systems that need attention.
// Each source is a small function that returns items { id, text, tab }. A source that fails or is slow is skipped, never the whole list.
// Staff can snooze an item. An hourly job sends staff a daily summary (once a day, on the admin channel and as a phone push) and an instant alert
// for urgent items the first time they appear. Both are switches in Admin. Nothing is sent to riders.
const KEY = { snooze: 'cg:needs:snooze', settings: 'cg:needs:settings', state: 'cg:needs:state' };
const DAY = 86400000;
const parse = v => { try { return v ? JSON.parse(v) : null; } catch (e) { return null; } };
module.exports = function createNeedsYou({ redis, HttpError, requireRole, roleFromRequest, sources, discord = async () => false, pushStaff = async () => 0, siteUrl = '', now = () => Date.now(), timeoutMs = 8000 }) {
  const ids = sources.map(s => s.id);
  async function settings() { const [r] = await redis([['GET', KEY.settings]]), s = parse(r) || {}; return { daily: s.daily === true, instant: s.instant === true }; }   // both are opt-in
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('too slow')), ms))]);
  async function gather() {
    const [snoozeFlat] = await redis([['HGETALL', KEY.snooze]]), snooze = {}, t = now();
    for (let i = 0; i + 1 < (snoozeFlat || []).length; i += 2) snooze[snoozeFlat[i]] = Number(snoozeFlat[i + 1]) || 0;
    const groups = await Promise.all(sources.map(async s => {
      let items = [], error = '';
      try { items = (await withTimeout(Promise.resolve(s.list()), timeoutMs)) || []; } catch (e) { error = String((e && e.message) || e).slice(0, 120); }
      items = items.filter(x => x && x.id).map(x => ({ key: `${s.id}:${x.id}`, text: String(x.text || '').slice(0, 200), tab: x.tab || s.tab || '' }));
      const shown = items.filter(x => !(snooze[x.key] > t));
      return { id: s.id, label: s.label, tab: s.tab || '', urgent: !!s.urgent, total: items.length, snoozed: items.length - shown.length, items: shown.slice(0, 25), more: Math.max(0, shown.length - 25), count: shown.length, error };
    }));
    return { groups: groups.filter(g => g.count || g.error), count: groups.reduce((n, g) => n + g.count, 0), generated: new Date(t).toISOString() };
  }
  async function runSchedule() {
    const st = await settings(); if (!st.daily && !st.instant) return { skipped: 'both switched off' };
    const [sRaw] = await redis([['GET', KEY.state]]), state = parse(sRaw) || { alerted: {}, lastDaily: '' }, t = now(), today = new Date(t).toISOString().slice(0, 10);
    const data = await gather(), out = { count: data.count, instant: 0, daily: false };
    const urgent = data.groups.filter(g => g.urgent).flatMap(g => g.items.map(i => ({ ...i, group: g.label })));
    state.alerted = Object.fromEntries(Object.entries(state.alerted || {}).filter(([, at]) => t - at < 3 * DAY));
    const fresh = st.instant ? urgent.filter(i => !state.alerted[i.key]) : [];
    if (fresh.length) {
      const text = `🚨 **Needs you now**\n${fresh.slice(0, 8).map(i => `- ${i.group}: ${i.text}`).join('\n')}${fresh.length > 8 ? `\n…and ${fresh.length - 8} more` : ''}\n${siteUrl}`;
      await discord('admin', { content: text }).catch(() => false);
      await pushStaff({ title: 'CRYO-GEN needs you', body: fresh.slice(0, 3).map(i => i.text).join(' · '), url: siteUrl }).catch(() => 0);
      for (const i of fresh) state.alerted[i.key] = t;
      out.instant = fresh.length;
    }
    // The daily summary goes out once, from 07:00 UTC onwards, and only when there is something to say.
    if (st.daily && state.lastDaily !== today && new Date(t).getUTCHours() >= 7 && data.count) {
      const lines = data.groups.map(g => `- ${g.label}: ${g.count}${g.items[0] ? ` (${g.items[0].text})` : ''}`);
      await discord('admin', { content: `☀️ **Waiting on you today: ${data.count}**\n${lines.join('\n')}\n${siteUrl}` }).catch(() => false);
      state.lastDaily = today; out.daily = true;
    } else if (st.daily && new Date(t).getUTCHours() >= 7 && state.lastDaily !== today) state.lastDaily = today;   // nothing waiting: nothing to send, and do not look again today
    await redis([['SET', KEY.state, JSON.stringify(state)]]);
    return out;
  }
  const staff = req => requireRole(req, ['admin', 'mod']);
  const routes = {
    'GET /api/needs-you': async req => { staff(req); return { ...(await gather()), settings: await settings(), canChange: roleFromRequest(req) === 'admin' }; },
    'POST /api/needs-you/snooze': async (req, body) => {
      staff(req);
      const key = String(body.key || ''); if (!/^[a-z-]+:.{1,120}$/.test(key) || !ids.includes(key.split(':')[0])) throw new HttpError(400, 'That item is not on the list.');
      const days = Math.min(30, Math.max(0, Number(body.days) || 1));
      await redis([days ? ['HSET', KEY.snooze, key, String(now() + days * DAY)] : ['HDEL', KEY.snooze, key]]);
      return { ok: true };
    },
    'POST /api/needs-you/settings': async (req, body) => {
      requireRole(req, ['admin']);
      const s = await settings(); for (const k of ['daily', 'instant']) if (body[k] !== undefined) s[k] = body[k] === true;
      await redis([['SET', KEY.settings, JSON.stringify(s)]]); return { settings: s };
    },
  };
  Object.defineProperty(routes, 'runSchedule', { value: runSchedule });
  return routes;
};
