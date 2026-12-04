'use strict';
// The community desk: newcomer buddies (a volunteer looks after a new rider for their first rides), member anniversaries ("1 year with CRYO-GEN") and a
// records board (the club's bests, entered by staff). Staff keep all three; a rider sees the records, their own buddy and their own anniversary, nothing else.
// Nothing here messages anyone: it is a list for staff to act on, so it can never trip Discord's or the mail provider's anti-spam rules.
module.exports = function createCommunity({ redis, HttpError, requireRole, memberFromRequest, now = () => Date.now() }) {
  const K = { buddies: 'cg:community:buddies', since: 'cg:community:since', records: 'cg:community:records' };
  const MAX = 400, STEPS = ['hello', 'ride1', 'ride2', 'ride3'];
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const text = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  const zwidOf = v => { const z = String(v == null ? '' : v).trim(); return /^\d{1,12}$/.test(z) ? z : ''; };
  const ymd = v => { const s = String(v || ''); return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s ? s : ''; };
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const idOf = () => `${now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  async function all(key) {
    const [raw] = await redis([['HGETALL', key]]), out = [];
    for (let i = 0; i < (raw || []).length; i += 2) { const v = parse(raw[i + 1]); if (v) out.push(v); }
    return out;
  }
  const person = (z, n, what) => { const zwid = zwidOf(z), name = text(n, 80); if (!zwid && !name) throw new HttpError(400, `Give the ${what}'s Zwift ID or name.`); return { zwid, name: name || zwid }; };
  const count = async key => Number((await redis([['HLEN', key]]))[0]) || 0;

  // The next anniversary of a date on or after `from`, and how many years it is. Someone who joined on 29 Feb has 28 Feb in common years.
  function anniversary(date, from) {
    const [y, m, d] = date.split('-').map(Number), fy = Number(from.slice(0, 4));
    for (const yr of [fy, fy + 1]) {
      const day = m === 2 && d === 29 && !(yr % 4 === 0 && (yr % 100 !== 0 || yr % 400 === 0)) ? 28 : d;
      const on = `${yr}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      if (on >= from) return { on, years: yr - y };
    }
    return null;
  }
  const dayDiff = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 864e5);
  // Anniversaries from 3 days ago to `ahead` days away, with at least one full year.
  function upcoming(list, ahead = 30) {
    const t = today(), back = new Date(Date.parse(`${t}T00:00:00Z`) - 3 * 864e5).toISOString().slice(0, 10);
    return list.map(s => { const a = anniversary(s.date, back); return a && a.years >= 1 && dayDiff(a.on, t) <= ahead ? { zwid: s.zwid, name: s.name, since: s.date, on: a.on, years: a.years, inDays: dayDiff(a.on, t) } : null; })
      .filter(Boolean).sort((a, b) => a.on.localeCompare(b.on) || a.name.localeCompare(b.name));
  }
  const progress = b => STEPS.filter(s => b.steps && b.steps[s]).length;
  const view = b => ({ ...b, done: progress(b), of: STEPS.length, complete: progress(b) === STEPS.length });

  const routes = {
    // ── Staff ──
    'GET /api/community/staff': async req => {
      requireRole(req, ['admin', 'mod']);
      const [buddies, since, records] = await Promise.all([all(K.buddies), all(K.since), all(K.records)]);
      return {
        buddies: buddies.map(view).sort((a, b) => Number(a.complete) - Number(b.complete) || String(b.at).localeCompare(String(a.at))),
        since: since.sort((a, b) => a.name.localeCompare(b.name)), anniversaries: upcoming(since),
        records: records.sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title)),
        steps: STEPS,
      };
    },
    'POST /api/community/buddy': async (req, body) => {
      const role = requireRole(req, ['admin', 'mod']);
      if (await count(K.buddies) >= MAX) throw new HttpError(400, 'There are too many buddy pairs: finish or remove some first.');
      const newcomer = person(body.newcomerZwid, body.newcomerName, 'newcomer'), buddy = person(body.buddyZwid, body.buddyName, 'buddy');
      if (newcomer.zwid && newcomer.zwid === buddy.zwid) throw new HttpError(400, 'A rider cannot be their own buddy.');
      const b = { id: idOf(), newcomer, buddy, note: text(body.note, 200), steps: {}, at: today(), by: role === 'admin' ? 'admin' : 'mod' };
      await redis([['HSET', K.buddies, b.id, JSON.stringify(b)]]);
      return view(b);
    },
    'POST /api/community/buddy/step': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      if (!STEPS.includes(body.step)) throw new HttpError(400, 'That step is not one of ' + STEPS.join(', ') + '.');
      const [raw] = await redis([['HGET', K.buddies, String(body.id || '')]]), b = parse(raw);
      if (!b) throw new HttpError(404, 'That buddy pair was not found.');
      b.steps = { ...(b.steps || {}), [body.step]: body.done !== false ? today() : false };
      await redis([['HSET', K.buddies, b.id, JSON.stringify(b)]]);
      return view(b);
    },
    'POST /api/community/buddy/delete': async (req, body) => { requireRole(req, ['admin', 'mod']); await redis([['HDEL', K.buddies, String(body.id || '')]]); return { ok: true }; },
    'POST /api/community/since': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      const p = person(body.zwid, body.name, 'member'), date = ymd(body.date);
      if (!p.zwid) throw new HttpError(400, 'A Zwift ID is needed so the rider can be matched.');
      if (!date) throw new HttpError(400, 'The join date must look like 2025-03-14.');
      if (date > today()) throw new HttpError(400, 'The join date cannot be in the future.');
      if (await count(K.since) >= 2000) throw new HttpError(400, 'There are too many entries.');
      const rec = { zwid: p.zwid, name: p.name, date };
      await redis([['HSET', K.since, p.zwid, JSON.stringify(rec)]]);
      return rec;
    },
    'POST /api/community/since/delete': async (req, body) => { requireRole(req, ['admin', 'mod']); await redis([['HDEL', K.since, zwidOf(body.zwid)]]); return { ok: true }; },
    'POST /api/community/record': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      const title = text(body.title, 80), holder = text(body.holder, 80), value = text(body.value, 60), category = text(body.category, 30) || 'Club';
      if (!title || !holder || !value) throw new HttpError(400, 'A record needs a title, who holds it and the result.');
      const date = body.date ? ymd(body.date) : '';
      if (body.date && !date) throw new HttpError(400, 'The date must look like 2026-11-30.');
      const id = text(body.id, 20).replace(/[^a-z0-9]/gi, '') || idOf();
      if (!body.id && await count(K.records) >= MAX) throw new HttpError(400, 'There are too many records.');
      const rec = { id, title, holder, value, date, category, at: today() };
      await redis([['HSET', K.records, id, JSON.stringify(rec)]]);
      return rec;
    },
    'POST /api/community/record/delete': async (req, body) => { requireRole(req, ['admin', 'mod']); await redis([['HDEL', K.records, text(body.id, 20).replace(/[^a-z0-9]/gi, '')]]); return { ok: true }; },
    // ── Riders: the records, and what concerns them ──
    'GET /api/me/community': async req => {
      const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const [buddies, since, records] = await Promise.all([all(K.buddies), all(K.since), all(K.records)]);
      const mine = buddies.filter(b => b.newcomer.zwid === m.zwid || b.buddy.zwid === m.zwid).map(b => ({ role: b.newcomer.zwid === m.zwid ? 'newcomer' : 'buddy', with: b.newcomer.zwid === m.zwid ? b.buddy.name : b.newcomer.name, done: progress(b), of: STEPS.length }));
      const own = since.find(s => s.zwid === m.zwid), a = own && upcoming([own], 0)[0];
      return { records: records.sort((x, y) => x.category.localeCompare(y.category) || x.title.localeCompare(y.title)).map(({ id, title, holder, value, date, category }) => ({ id, title, holder, value, date, category })),
        buddies: mine, anniversary: a ? { years: a.years, on: a.on, today: a.on === today() } : null, memberSince: own ? own.date : '' };
    },
  };
  // For the Monday club post: anniversaries in the coming 7 days and records set in the last 7 (first names only).
  async function weekLine() {
    const [since, records] = await Promise.all([all(K.since), all(K.records)]), t = today(), from = new Date(Date.parse(`${t}T00:00:00Z`) - 7 * 864e5).toISOString().slice(0, 10), first = n => String(n).replace(/\s*[\[(].*$/, '').trim().split(/\s+/)[0];
    const ann = upcoming(since, 7).filter(a => a.inDays >= 0).map(a => `${first(a.name)} (${a.years} year${a.years === 1 ? '' : 's'})`), rec = records.filter(r => r.at >= from).map(r => `${r.title}: ${first(r.holder)} ${r.value}`);
    return [ann.length ? `🎂 Anniversaries this week: ${ann.join(', ')}.` : '', rec.length ? `🏆 New records: ${rec.join('; ')}.` : ''].filter(Boolean).join(' ');
  }
  return { routes, upcoming, anniversary, weekLine, K };
};
