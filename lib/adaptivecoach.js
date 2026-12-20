'use strict';
// Optional Intervals.icu connection for riders who have already opted in to the AI Coach.
// The rider pastes their own API key + athlete ID and gives separate, revocable consent for
// (a) aggregate coaching context, (b) sharing only a load band with their captain, and
// (c) pushing structured plan workouts to their Intervals calendar. The key is sealed with
// AES-256-GCM before storage, is never returned by any route, and no staff route reads it.
// Only aggregates leave this module for the model: latest CTL/ATL/TSB and 7-day HRV/sleep
// trends. Name, weight and contact details are never read into the aggregate, even if the
// wellness payload contains them.
const crypto = require('crypto');

module.exports = function createAdaptiveCoach({ redis, HttpError, memberFromRequest, fetchImpl = (...a) => fetch(...a), env = process.env, now = () => Date.now() }) {
  const STORE = 'cg:coach:intervals', CONSENT = 'cg:coach:consent';
  const API = () => String(env.INTERVALS_ICU_BASE || 'https://intervals.icu/api/v1').replace(/\/+$/, '');
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const r1 = x => Math.round(x * 10) / 10;
  const ymd = ms => new Date(ms).toISOString().slice(0, 10);
  const cache = new Map(); // zwid -> {at, value}; aggregates only, short-lived, process-local

  let cachedKey; // scrypt is deliberately slow; derive once per process
  const encKey = () => {
    if (cachedKey !== undefined) return cachedKey;
    const s = env.AUTH_ENC_KEY || env.ADMIN_PASSWORD || '';
    cachedKey = s ? crypto.scryptSync(s, 'adaptive-coach-intervals', 32, { N: 16384, r: 8, p: 1 }) : null;
    return cachedKey;
  };
  function seal(obj) {
    const key = encKey(); if (!key) throw new HttpError(503, 'Secure storage is not configured yet, so Intervals.icu cannot be connected.');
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

  const need = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  async function coachConsent(zwid) { const [c] = await redis([['HGET', CONSENT, String(zwid)]]); return !!c; }
  async function record(zwid) {
    const [raw] = await redis([['HGET', STORE, String(zwid)]]);
    const rec = raw ? open(raw) : null;
    return rec && rec.apiKey && rec.athleteId && rec.consent === true ? rec : null;
  }
  const athleteId = v => {
    const s = String(v || '').trim();
    if (/^i\d{1,12}$/i.test(s)) return 'i' + s.slice(1);
    if (/^\d{1,12}$/.test(s)) return 'i' + s;
    return '';
  };
  const auth = rec => 'Basic ' + Buffer.from(`API_KEY:${rec.apiKey}`).toString('base64');

  async function wellness(rec) {
    const oldest = ymd(now() - 6 * 86400000), newest = ymd(now());
    let r;
    try {
      r = await fetchImpl(`${API()}/athlete/${encodeURIComponent(rec.athleteId)}/wellness?${new URLSearchParams({ oldest, newest })}`,
        { headers: { Authorization: auth(rec), Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    } catch (e) { throw new HttpError(502, 'Intervals.icu could not be reached just now.'); }
    if (r.status === 401 || r.status === 403) throw new HttpError(400, 'Intervals.icu rejected that API key or athlete ID. Check both and try again.');
    if (!r.ok) throw new HttpError(502, `Intervals.icu answered ${r.status}. Try again in a minute.`);
    const list = await r.json().catch(() => null);
    if (!Array.isArray(list)) throw new HttpError(502, 'Intervals.icu sent an unreadable reply.');
    return list;
  }

  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  function trend(values) {
    const clean = values.filter(v => v !== null);
    if (!clean.length) return null;
    const avg = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
    const half = Math.max(1, Math.floor(clean.length / 2));
    const first = avg(clean.slice(0, half)), last = avg(clean.slice(-half));
    return { average: r1(avg(clean)), trendPercent: first ? r1(((last - first) / first) * 100) : null, days: clean.length };
  }
  // Aggregates only. Deliberately ignores weight and every identifying field.
  function aggregate(days) {
    const rows = (Array.isArray(days) ? days : []).slice().sort((a, b) => String(a.id || '').localeCompare(String(b.id || ''))).slice(-7);
    const latest = [...rows].reverse().find(d => num(d.ctl) !== null || num(d.atl) !== null) || null;
    const ctl = latest ? num(latest.ctl) : null, atl = latest ? num(latest.atl) : null;
    const hrv = trend(rows.map(d => num(d.hrv)));
    const sleepRaw = trend(rows.map(d => { const s = num(d.sleepSecs); return s === null ? null : s / 3600; }));
    return {
      ctl: ctl === null ? null : r1(ctl), atl: atl === null ? null : r1(atl),
      tsb: ctl === null || atl === null ? null : r1(ctl - atl),
      hrv7d: hrv, sleep7dHours: sleepRaw ? { average: r1(sleepRaw.average), trendPercent: sleepRaw.trendPercent, days: sleepRaw.days } : null,
      days: rows.length,
    };
  }
  const bandOf = tsb => (tsb === null || tsb === undefined ? null : tsb >= 5 ? 'fresh' : tsb <= -10 ? 'fatigued' : 'neutral');

  async function aggregates(zwid, { force = false } = {}) {
    if (!(await coachConsent(zwid))) return null;
    const rec = await record(zwid); if (!rec) return null;
    const hit = cache.get(String(zwid));
    if (!force && hit && now() - hit.at < 3 * 3600000) return hit.value;
    const value = aggregate(await wellness(rec));
    cache.set(String(zwid), { at: now(), value });
    return value;
  }
  async function statusFor(zwid) {
    const [consent, rec] = await Promise.all([coachConsent(zwid), record(zwid)]);
    let agg = null;
    if (consent && rec) { try { agg = await aggregates(zwid); } catch (e) { agg = null; } }
    return {
      coachConsent: consent, connected: !!rec,
      athleteId: rec ? rec.athleteId : null, // the rider's own ID, shown only to themselves; never the key
      shareLoadBand: !!(rec && rec.shareLoadBand), calendarPush: !!(rec && rec.calendarPush),
      aggregates: agg, loadBand: agg ? bandOf(agg.tsb) : null,
    };
  }

  // Captain view: band only, and only for riders with coach consent + Intervals consent +
  // explicit load-band sharing. No numbers, no key, nothing for anyone else.
  async function loadBands(zwids) {
    const out = {};
    await Promise.all([...new Set((zwids || []).map(String))].map(async z => {
      try {
        if (!(await coachConsent(z))) return;
        const rec = await record(z); if (!rec || !rec.shareLoadBand) return;
        const agg = await aggregates(z); const band = agg ? bandOf(agg.tsb) : null;
        if (band) out[z] = band;
      } catch (e) { /* one rider's Intervals problem never breaks My team */ }
    }));
    return out;
  }

  async function pushWorkouts(zwid, week, workouts, already = {}) {
    if (!(await coachConsent(zwid))) throw new HttpError(403, 'Say yes to the coach first.');
    const rec = await record(zwid);
    if (!rec) throw new HttpError(403, 'Connect Intervals.icu first.');
    if (!rec.calendarPush) throw new HttpError(403, 'Turn on “Push to my Intervals calendar” first.');
    const pushed = { ...already }, results = [];
    for (let i = 0; i < workouts.length; i++) {
      if (pushed[i]) { results.push({ index: i, ok: true, already: true, id: pushed[i] }); continue; }
      const w = workouts[i], date = new Date(Date.parse(`${week}T00:00:00Z`) + (w.dayOffset || 0) * 86400000).toISOString().slice(0, 10);
      const description = w.steps.map(s => `- ${s.minutes}m ${Math.round(s.power * 100)}%`).join('\n');
      let r;
      try {
        r = await fetchImpl(`${API()}/athlete/${encodeURIComponent(rec.athleteId)}/events`, {
          method: 'POST', headers: { Authorization: auth(rec), 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ category: 'WORKOUT', type: 'Ride', name: w.name, start_date_local: `${date}T00:00:00`, moving_time: w.steps.reduce((a, s) => a + s.minutes * 60, 0), description }),
          signal: AbortSignal.timeout(10000),
        });
      } catch (e) { results.push({ index: i, ok: false, error: 'Intervals.icu could not be reached.' }); continue; }
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { results.push({ index: i, ok: false, error: `Intervals.icu answered ${r.status}.` }); continue; }
      pushed[i] = data.id || true;
      results.push({ index: i, ok: true, id: pushed[i] });
    }
    return { pushed, results };
  }

  const routes = {
    'GET /api/coach/intervals': async req => statusFor(need(req).zwid),
    'POST /api/coach/intervals/connect': async (req, body) => {
      const m = need(req);
      if (!(await coachConsent(m.zwid))) throw new HttpError(403, 'Say yes to the AI Coach first; Intervals.icu is an optional extra for opted-in riders.');
      if (body.consent !== true) throw new HttpError(400, 'Tick the separate Intervals.icu consent to connect.');
      const id = athleteId(body.athleteId), apiKey = String(body.apiKey || '').trim();
      if (!id) throw new HttpError(400, 'Enter your Intervals.icu athlete ID (for example i123456).');
      if (apiKey.length < 8 || apiKey.length > 200 || /\s/.test(apiKey)) throw new HttpError(400, 'Paste your Intervals.icu API key (no spaces).');
      const rec = { athleteId: id, apiKey, consent: true, shareLoadBand: body.shareLoadBand === true, calendarPush: body.calendarPush === true, at: new Date(now()).toISOString() };
      await wellness(rec); // verify before storing anything
      await redis([['HSET', STORE, String(m.zwid), seal(rec)]]);
      cache.delete(String(m.zwid));
      return statusFor(m.zwid);
    },
    'POST /api/coach/intervals/prefs': async (req, body) => {
      const m = need(req), rec = await record(m.zwid);
      if (!rec) throw new HttpError(404, 'Intervals.icu is not connected.');
      if (body.shareLoadBand !== undefined) rec.shareLoadBand = body.shareLoadBand === true;
      if (body.calendarPush !== undefined) rec.calendarPush = body.calendarPush === true;
      await redis([['HSET', STORE, String(m.zwid), seal(rec)]]);
      return statusFor(m.zwid);
    },
    'POST /api/coach/intervals/disconnect': async req => {
      const m = need(req);
      await redis([['HDEL', STORE, String(m.zwid)]]);
      cache.delete(String(m.zwid));
      return statusFor(m.zwid);
    },
  };

  return { routes, aggregates, loadBands, pushWorkouts, statusFor, aggregate, bandOf, STORE };
};
