'use strict';
// Slice A2 — Cadence Club daily fetch + day computation for one pilot customer.
//
// For a customer who has connected Intervals.icu (Slice 1, PR #333), this pulls
// their wellness + activities + profile, computes one dashboard day record per
// date in exactly the shape of data/history.json in bowmarh/coaching-dashboard,
// and stores the days in Redis so a re-run never duplicates a day and a later
// slice (A3, coaching-note generation) never has its note text overwritten.
//
// The token comes from the Slice 1 store: server.js injects tokenFor/lastAthlete
// from the intervals factory (Slice 1 follow-up: lib/intervals.js must export
// storedToken and lastAthlete — see PATCHES.md). This factory never sees the
// Intervals.icu client secret and never logs or returns a token.
//
// Readiness is a transparent formula (see readiness() below) — no Claude, no
// hidden inputs. Note text is NOT generated here (that is Slice A3): the note
// fields are null on every computed day, which the dashboard app renders as
// empty. Never invent numbers or note wording.
//
// Intervals.icu field names: ctl / atl / spo2 / id are confirmed by Slice 1's
// verify step. hrv, restingHR, sleepSecs and weight are the published
// Intervals.icu wellness field names and are treated as unconfirmed until the
// first live run: a missing field degrades to null (never an invented value),
// and sync() reports which fields were actually present so the live check can
// confirm them. FTP / LTHR on GET /athlete/0 are read from the cycling entry
// of profile.sportSettings first (Slice A3, athletedata audit: the top-level
// ftp can be a stale anchor), falling back to the top-level fields, then null
// — never a hard-coded value. Overlapping activity recordings (the same ride
// from Zwift and a Garmin, say) are deduplicated before the 7-day load and
// session counts, for the same audit reason.

module.exports = function createCadenceDaily({ redis, HttpError, tokenFor, lastAthlete, requireRole, fetchImpl = (...a) => fetch(...a), env = process.env, now = () => Date.now() }) {
  const API = () => String(env.INTERVALS_ICU_BASE || 'https://intervals.icu/api/v1').replace(/\/+$/, '');
  const K = { history: id => `cg:cadence:history:${id}` };
  const DAY = 86400000;
  const MAX_STORED_DAYS = 180;   // the dashboard charts the last 42 days; 180 keeps the file small
  const ymd = ms => new Date(ms).toISOString().slice(0, 10);
  const round1 = v => Math.round(v * 10) / 10;
  const round2 = v => Math.round(v * 100) / 100;
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // ── Form ─────────────────────────────────────────────────────────────────
  // Bands fitted to Rick's own 62 days of history (all 62 rows fit):
  //   TSB > 25 Very Fresh, > 5 Fresh, > -10 Neutral, > -25 Fatigued, else Very Fatigued.
  // The dashboard's own tsbLabel() agrees except it has no Very Fresh band and
  // puts the Fresh boundary at 10; the history's own labels are the authority.
  function formLabel(tsb) {
    if (tsb === null || tsb === undefined) return null;
    if (tsb > 25) return 'Very Fresh';
    if (tsb > 5) return 'Fresh';
    if (tsb > -10) return 'Neutral';
    if (tsb > -25) return 'Fatigued';
    return 'Very Fatigued';
  }

  // ── Readiness (transparent formula — this is the Cadence definition) ─────
  //   hrvScore   = 50 * clamp((hrv / hrvAvg - 0.4) / 0.7, 0.2, 1)
  //                HRV against your own 7-day average: at your average you score
  //                ~43/50, 10% above it is the full 50, 40% below it is 10.
  //                (HRV is personal — an absolute number would punish athletes
  //                whose healthy baseline is 20 and flatter athletes at 60.)
  //   sleepScore = 30 * clamp((sleepHrs - 3) / 5, 0, 1)
  //                8h or more is the full 30, 6h is 18, 5h is 12, 3h or less is 0.
  //   tsbScore   = clamp(10 + tsb, 0, 20)
  //                Form: TSB +10 is 20, TSB 0 is 10, TSB -10 or worse is 0.
  //   readiness  = clamp(round(hrvScore + sleepScore + tsbScore), 5, 99)
  // Missing inputs fall back to neutral (half marks: 25 / 15 / 10) so a day with
  // partial data still gets a number instead of failing. The total never claims
  // 0 or 100 — no day is ever certainly perfect or certainly ruined.
  //
  // Checked against Rick's own generator on 8 sampled days (Dec 2026): the
  // formula lands within ~7 points on 6 of them (10 Dec: 67 vs his 67; 3 Dec: 78
  // vs 79; 5 Dec: 53 vs 54; 2 Dec: 55 vs 59). It diverges where his generator
  // contradicts its own note — 7 Dec (his 73 beside a "MANDATORY REST DAY"
  // note) and 8 Dec (his 69 beside "HARD STOP ON INTENSITY"). The formula sides
  // with the note, which is the right call for a customer product: a readiness
  // of 73 on a mandatory-rest day would be dangerous.
  function readiness(hrv, hrvAvg, sleepHrs, tsb) {
    const hrvScore = (hrv !== null && hrvAvg !== null && hrvAvg > 0)
      ? 50 * clamp((hrv / hrvAvg - 0.4) / 0.7, 0.2, 1) : 25;
    const sleepScore = sleepHrs !== null
      ? 30 * clamp((sleepHrs - 3) / 5, 0, 1) : 15;
    const tsbScore = tsb !== null ? clamp(10 + tsb, 0, 20) : 10;
    return clamp(Math.round(hrvScore + sleepScore + tsbScore), 5, 99);
  }

  // ── Warnings ─────────────────────────────────────────────────────────────
  // Same vocabulary as Rick's history, joined with ' / ' in this order:
  // readiness, then HRV, then sleep. Thresholds fitted to his 62 days — the
  // rule reproduces his warning on 61 of 62 days. The one miss is 10 Dec 2026
  // (HRV 19, 2.9 below its 7-day average: his generator called it SUPPRESSED,
  // this rule needs a gap of 3.0 for LOW and 5.0 for SUPPRESSED, so it says
  // nothing). A borderline gap either side of 3.0 is a judgement call, not a bug.
  function warningFor({ readiness: r, hrv, hrvAvg, sleepHrs }) {
    const parts = [];
    if (r !== null && r !== undefined) {
      if (r <= 30) parts.push('CRITICAL READINESS');
      else if (r < 45) parts.push('LOW READINESS');
    }
    if (hrv !== null && hrvAvg !== null) {
      const gap = hrvAvg - hrv;
      if (gap >= 5) parts.push('HRV SUPPRESSED');
      else if (gap >= 3) parts.push('HRV LOW');
    }
    if (sleepHrs !== null) {
      if (sleepHrs < 4.5) parts.push('SEVERE SLEEP DEFICIT');
      else if (sleepHrs < 5.5) parts.push('SLEEP DEFICIT');
    }
    return parts.length ? parts.join(' / ') : null;
  }

  // ── Duplicate recordings ─────────────────────────────────────────────────
  // The same ride often lands twice (Zwift + Garmin overlapping). Counting
  // both inflates tss7d/sessions7d and the coaching note built on them
  // (athletedata audit, 10 Dec: one Wednesday ride counted as three sessions).
  // An activity that overlaps a kept one is a duplicate of it; the recording
  // with the higher icu_training_load is kept. Duration comes from
  // elapsed_time, else moving_time (seconds; either may be absent). With no
  // duration to overlap, a start within 5 minutes of a kept start (or inside
  // a kept activity's span) is a duplicate. Distinct sessions hours apart
  // are untouched.
  function activityStart(a) {
    const s = a && (a.start_date_local || a.start_date);
    if (typeof s !== 'string' || !s) return null;
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : null;
  }
  function activitySpan(a) {
    const start = activityStart(a);
    if (start === null) return null;
    const secs = num(a.elapsed_time) !== null && a.elapsed_time > 0 ? a.elapsed_time
      : (num(a.moving_time) !== null && a.moving_time > 0 ? a.moving_time : null);
    return { start, end: secs !== null ? start + secs * 1000 : null, load: num(a.icu_training_load) || 0 };
  }
  function isDuplicate(span, keptSpan) {
    if (span.end !== null && keptSpan.end !== null) {
      return span.start < keptSpan.end && keptSpan.start < span.end;
    }
    if (Math.abs(span.start - keptSpan.start) <= 5 * 60000) return true;
    // One side has no duration: a start inside the other's span is the same ride.
    if (span.end === null && keptSpan.end !== null) return span.start >= keptSpan.start && span.start < keptSpan.end;
    if (keptSpan.end === null && span.end !== null) return keptSpan.start >= span.start && keptSpan.start < span.end;
    return false;
  }
  function dedupeActivities(activities) {
    const withSpan = (activities || []).map(a => ({ a, span: activitySpan(a) }));
    // Activities with no parseable start cannot be shown to overlap anything;
    // keep them (activityDate already filtered the window in computeDay).
    const kept = [];
    const sorted = withSpan.filter(x => x.span).sort((x, y) => x.span.start - y.span.start);
    for (const item of sorted) {
      const idx = kept.findIndex(k => isDuplicate(item.span, k.span));
      if (idx === -1) kept.push(item);
      else if (item.span.load > kept[idx].span.load) kept[idx] = item;   // keep the fuller recording
    }
    return [...kept.map(k => k.a), ...withSpan.filter(x => !x.span).map(x => x.a)];
  }

  // FTP / LTHR: the cycling entry of profile.sportSettings (its types include
  // Ride / VirtualRide) is the current anchor; the top-level fields are the
  // fallback; absent both, null. Each field falls back independently.
  function profileAnchors(profile) {
    if (!profile) return { ftp: null, lthr: null };
    const settings = Array.isArray(profile.sportSettings) ? profile.sportSettings : [];
    const cycling = settings.find(e => e && Array.isArray(e.types)
      && e.types.some(t => /^(ride|virtualride)$/i.test(String(t))));
    const pick = f => (cycling && num(cycling[f]) !== null ? num(cycling[f]) : num(profile[f]));
    return { ftp: pick('ftp'), lthr: pick('lthr') };
  }

  // ── One history-shaped day ───────────────────────────────────────────────
  // wellness: the Intervals.icu wellness record for this date (or null).
  // prior: wellness records for the 6 days before this date (for the trailing
  //   7-day averages). activities: all activities in [date-6d, date].
  // profile: GET /athlete/0 (or null — best effort).
  // Returns the day record, or null when the date has no usable wellness
  // (no record, or no ctl/atl — a day without fitness numbers is not a usable
  // dashboard day, and inventing them would be worse than skipping the date).
  function computeDay({ date, wellness, prior, activities, profile }) {
    const ctl = wellness ? num(wellness.ctl) : null;
    const atl = wellness ? num(wellness.atl) : null;
    if (!wellness || ctl === null || atl === null) return null;
    const tsb = round1(ctl - atl);
    const label = formLabel(tsb);

    const hrv = num(wellness.hrv);
    const rhr = num(wellness.restingHR);
    const sleepSecs = num(wellness.sleepSecs);
    const sleepHrs = sleepSecs !== null ? round1(sleepSecs / 3600) : num(wellness.sleepHrs);
    const spo2 = num(wellness.spo2);
    const weightKg = num(wellness.weight) !== null ? num(wellness.weight) : (profile ? num(profile.weight) : null);

    const window = [...(prior || []), wellness];
    const avg = f => {
      const vals = window.map(w => num(w[f])).filter(v => v !== null);
      return vals.length ? round1(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    };
    const hrvAvg = avg('hrv');
    const sleepAvg = (() => {
      const vals = window.map(w => {
        const s = num(w.sleepSecs);
        return s !== null ? round1(s / 3600) : num(w.sleepHrs);
      }).filter(v => v !== null);
      return vals.length ? round1(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    })();

    const dayActs = activities === null ? null : dedupeActivities((activities || []).filter(a => {
      const d = activityDate(a);
      return d && d >= addDays(date, -6) && d <= date;
    }));
    const tss7d = dayActs === null ? null : Math.round(dayActs.reduce((sum, a) => sum + (num(a.icu_training_load) || 0), 0));
    const sessions7d = dayActs === null ? null : dayActs.length;

    const { ftp, lthr } = profileAnchors(profile);
    const wkg = (ftp !== null && weightKg !== null && weightKg > 0) ? round2(ftp / weightKg) : null;

    const r = readiness(hrv, hrvAvg, sleepHrs, tsb);
    return {
      date,
      tsb, ctl: round1(ctl), atl: round1(atl),
      formLabel: label, statusTag: label ? label.toUpperCase() : null,
      readiness: r,
      hrv, hrvAvg, rhr, sleepHrs, sleepAvg, spo2, weightKg,
      ftp, lthr, wkg,
      tss7d, sessions7d,
      warning: warningFor({ readiness: r, hrv, hrvAvg, sleepHrs }),
      races: null,   // the events endpoint is not called in this slice; null is
                     // the value on 58 of Rick's 62 days, and the app renders it as empty
      noteStatus: null, noteSessionTitle: null, noteSession: null,
      noteFocusTitle: null, noteFocus: null, noteFull: null,   // Slice A3 fills these
    };
  }

  function addDays(iso, n) {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function activityDate(a) {
    const s = a.start_date_local || a.start_date || '';
    return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
  }

  async function getJson(url, headers) {
    const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Intervals.icu answered ${r.status}`);
    return r.json().catch(() => []);
  }
  async function getJsonBestEffort(url, headers) {
    try { return await getJson(url, headers); } catch (e) { return null; }
  }

  async function loadHistory(athleteId) {
    const [raw] = await redis([['GET', K.history(athleteId)]]);
    if (!raw) return [];
    try { const list = JSON.parse(raw); return Array.isArray(list) ? list : []; } catch (e) { return []; }
  }
  async function saveHistory(athleteId, days) {
    const kept = days.slice(0, MAX_STORED_DAYS);
    await redis([['SET', K.history(athleteId), JSON.stringify(kept)]]);
    return kept;
  }

  // The core: fetch, compute, merge. windowDays is how many days ending today
  // to (re)compute — 14 for the daily run, 60 for the connect backfill.
  // Idempotent by construction: a date already in the stored history is never
  // recomputed or overwritten (Slice A3's note text must survive a re-run).
  async function sync({ athlete, days = 14 } = {}) {
    const athleteId = String(athlete || '') || (lastAthlete ? await lastAthlete() : '');
    if (!athleteId) throw new HttpError(503, 'No Intervals.icu athlete connected yet.');
    const tok = tokenFor ? await tokenFor(athleteId) : null;
    if (!tok || !tok.access) throw new HttpError(503, 'No Intervals.icu athlete connected yet.');
    const windowDays = clamp(Math.floor(Number(days) || 14), 1, 90);
    const today = ymd(now());
    const oldest = ymd(now() - (windowDays + 5) * DAY);   // 6 extra days: the earliest
    const newest = today;                                  // day's trailing averages
    const auth = { Authorization: `Bearer ${tok.access}` };
    const wellnessRaw = await getJson(`${API()}/athlete/0/wellness?${new URLSearchParams({ oldest, newest })}`, auth);
    const wellness = Array.isArray(wellnessRaw) ? wellnessRaw : [];
    const [activitiesRaw, profile] = await Promise.all([
      getJsonBestEffort(`${API()}/athlete/0/activities?${new URLSearchParams({ oldest, newest })}`, auth),
      getJsonBestEffort(`${API()}/athlete/0`, auth),
    ]);
    const activities = Array.isArray(activitiesRaw) ? activitiesRaw : null;   // null = the fetch failed:
    const partial = { activities: activitiesRaw !== null, profile: profile !== null };   // TSS/sessions are unknown, not zero

    const byDate = new Map(wellness.map(w => [String(w.id || ''), w]).filter(([id]) => id));
    const fields = {};
    for (const f of ['ctl', 'atl', 'spo2', 'hrv', 'restingHR', 'sleepSecs', 'weight']) {
      fields[f] = wellness.some(w => w[f] !== undefined && w[f] !== null);
    }

    const stored = await loadHistory(athleteId);
    const have = new Set(stored.map(d => d.date));
    const added = [], skipped = [], missing = [];
    for (let i = windowDays - 1; i >= 0; i--) {   // oldest first, so trailing averages use computed order
      const date = ymd(now() - i * DAY);
      if (have.has(date)) { skipped.push(date); continue; }
      const w = byDate.get(date);
      if (!w) { missing.push(date); continue; }
      const prior = [];
      for (let back = 6; back >= 1; back--) {
        const pw = byDate.get(addDays(date, -back));
        if (pw) prior.push(pw);
      }
      const day = computeDay({ date, wellness: w, prior, activities, profile });
      if (!day) { missing.push(date); continue; }
      added.push(day);
    }
    const merged = [...added, ...stored].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const kept = await saveHistory(athleteId, merged);
    return {
      athlete: athleteId, athleteName: tok.name || '',
      added: added.map(d => d.date), skipped, missing,
      total: kept.length, latest: kept.length ? kept[0].date : null,
      fields, partial,
    };
  }

  async function history({ athlete } = {}) {
    const athleteId = String(athlete || '') || (lastAthlete ? await lastAthlete() : '');
    if (!athleteId) return [];
    return loadHistory(athleteId);
  }

  async function status({ athlete } = {}) {
    const athleteId = String(athlete || '') || (lastAthlete ? await lastAthlete() : '');
    if (!athleteId) return { connected: false, athleteId: null, athleteName: '', days: 0, latest: null };
    const tok = tokenFor ? await tokenFor(athleteId) : null;
    if (!tok || !tok.access) return { connected: false, athleteId, athleteName: '', days: 0, latest: null };
    const days = await loadHistory(athleteId);
    return { connected: true, athleteId, athleteName: tok.name || '', days: days.length, latest: days.length ? days[0].date : null };
  }

  // Slice A3 writes its coaching note through here: only the six note fields
  // may change, every computed field stays exactly as computed. Returns false
  // when the date is not in the stored history (nothing is created).
  const NOTE_FIELDS = ['noteStatus', 'noteSessionTitle', 'noteSession', 'noteFocusTitle', 'noteFocus', 'noteFull'];
  async function applyNote(athleteId, date, fields) {
    if (!athleteId || !date || !fields) return false;
    const days = await loadHistory(String(athleteId));
    const day = days.find(d => d.date === date);
    if (!day) return false;
    for (const f of NOTE_FIELDS) if (fields[f] !== undefined) day[f] = fields[f];
    await saveHistory(String(athleteId), days);
    return true;
  }

  const routes = {
    'GET /api/cadence/daily/status': async (req, body, query) => status(query || {}),
    'POST /api/cadence/daily/sync': async (req, body) => {
      if (requireRole) requireRole(req, ['admin', 'mod']);   // manual pilot trigger only;
      return sync(body || {});                               // the scheduled daily job (later slice)
    },                                                       // calls sync() directly, not over HTTP
  };
  return { routes, sync, history, status, computeDay, readiness, formLabel, warningFor, dedupeActivities, applyNote };
};
