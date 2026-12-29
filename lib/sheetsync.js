'use strict';
// Keeps the club's Google Sheets and the app side by side while both are in use. Two directions, per race series (TTT, ZRL, Ladder and DIRT):
//  - pull: the sheet wins. The published teams on the sheet's TEAM LIST tab are read into the app (the series' own import does the work). 
//  - push: the app writes its teams to a mirror tab it owns ("CRYO-GEN App TTT" / "CRYO-GEN App ZRL" / "CRYO-GEN App Ladder" / "CRYO-GEN App DIRT"), replaced each time. The club's own tabs are never written.
// Writing needs a Google service account that the sheet has been shared with as an Editor (lib/gsheets.js). Everything is off until an administrator turns it
// on, and a run never overlaps another. Vercel's cron runs once a day, so a run also happens, at most every ten minutes, when staff open a series' page.
const crypto = require('crypto');
const register = require('./signupregister');

module.exports = function createSheetSync({ redis, HttpError, requireRole, roleFromRequest, gsheets, series, discord, now = () => Date.now() }) {
  const KEYS = { settings: 'cg:sync:settings', state: 'cg:sync:state' };
  const AUTO_EVERY_MS = 10 * 60000;
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  // A note to the admin channel is best-effort — a failure is still recorded in the state for the Admin panel — but it is
  // awaited, so a scheduled run has delivered it before it reports back.
  const tell = text => { try { const p = discord && discord('admin', { content: String(text).slice(0, 1900) }); return p && typeof p.catch === 'function' ? p.catch(() => {}) : Promise.resolve(); } catch (e) { return Promise.resolve(); } };
  const num = v => Number(v) || 0;
  const changedByPull = s => s && (num(s.placed) + num(s.removed) + num(s.created)) > 0;
  const describePull = (label, s) => {
    const bits = [`placed ${num(s.placed)}`, `removed ${num(s.removed)}`, `created ${num(s.created)}`];
    const skipped = Array.isArray(s.skipped) ? s.skipped.length : num(s.skipped);
    if (skipped) bits.push(`skipped ${skipped}`);
    const extra = s.signups !== undefined ? `${num(s.signups)} sign-up${num(s.signups) === 1 ? '' : 's'} imported` : `${num(s.teams)} team${num(s.teams) === 1 ? '' : 's'} on the sheet`;
    return `📥 **Sheet sync: ${label}** pull changed teams — ${bits.join(', ')} (${extra}).`;
  };
  const ids = Object.keys(series);
  const stamp = () => new Date(now()).toISOString();

  async function load() {
    const [sRaw, tRaw] = await redis([['GET', KEYS.settings], ['GET', KEYS.state]]);
    const st = parse(sRaw) || {}, state = parse(tRaw) || {};
    const appWins = st.appWins !== false;   // the app is the master: the sheet only receives a copy, and nothing is read back, until an admin says otherwise
    const settings = Object.fromEntries(ids.map(id => [id, { pull: !appWins && !!(series[id].pull && st[id] && st[id].pull), push: appWins || !!(st[id] && st[id].push), register: !!(series[id].register && st[id] && st[id].register), sheetId: String((st[id] && st[id].sheetId) || '') }]));
    return { settings, state, appWins };
  }
  const save = async ({ settings, state, appWins }) => { await redis([['SET', KEYS.settings, JSON.stringify({ ...settings, appWins: appWins !== false })], ['SET', KEYS.state, JSON.stringify(state)]]); };
  const sheetOf = (id, settings) => settings[id].sheetId || series[id].sheetId();

  // Writes the series' rows to its mirror tab, unless nothing changed since the last write.
  async function push(id, ctx, { force = false } = {}) {
    const s = series[id], sheetId = sheetOf(id, ctx.settings);
    const rows = await s.rows();
    const table = [[`CRYO-GEN app · ${s.label} · this tab is written by the app and replaced each time: change the club's own tabs instead`, '', '', `Updated ${stamp()}`], [], ...rows];
    const checksum = crypto.createHash('sha1').update(JSON.stringify(rows)).digest('hex');
    const last = (ctx.state[id] || {}).push || {};
    if (!force && last.ok && last.checksum === checksum && last.sheetId === sheetId) return { skipped: true, rows: rows.length };
    const out = await gsheets.writeTab(sheetId, s.mirrorTab, table);
    ctx.state[id] = { ...(ctx.state[id] || {}), push: { at: stamp(), ok: true, rows: rows.length, checksum, sheetId } };
    return { rows: rows.length, created: out.created };
  }
  async function pull(id, ctx) {
    const summary = await series[id].pull(sheetOf(id, ctx.settings));
    ctx.state[id] = { ...(ctx.state[id] || {}), pull: { at: stamp(), ok: true, summary } };
    return summary;
  }
  const fail = (id, ctx, dir, e) => { const old = (ctx.state[id] || {})[dir] || {}; ctx.state[id] = { ...(ctx.state[id] || {}), [dir]: { ...(dir === 'register' ? { snap: old.snap, sheetId: old.sheetId, scope: old.scope } : {}), at: stamp(), ok: false, error: String((e && e.message) || e).slice(0, 300) } }; };   // a failed register run keeps what the two sides last agreed on

  // Two-way sign-ups: the series' register tab and the app are brought into step (lib/signupregister.js). A rider the app refuses (for example
  // ZRL sign-ups are closed, or a Ladder rider with no zMAP) is listed in the summary and tried again next run; nothing else is held up.
  async function reg(id, ctx) {
    const s = series[id], r = s.register, sheetId = sheetOf(id, ctx.settings);
    const [appMap, values] = [await r.read(), await gsheets.readTab(sheetId, r.tab)];
    const sheet = register.parseTab(values);
    if (r.norm) for (const v of sheet.riders.values()) v.detail = r.norm(v.detail);
    const prev = (ctx.state[id] || {}).register || {}, scope = r.scope ? await r.scope() : '';
    // A new TTT week or ZRL round starts with a clean register: last week's rows on the sheet are not carried into it.
    const stale = !!prev.at && prev.sheetId === sheetId && prev.scope !== scope;
    const snap = prev.sheetId === sheetId && prev.scope === scope ? prev.snap || null : null;
    if (stale) sheet.riders.clear();
    const { toApp, toSheet } = register.merge(appMap, sheet.riders, stale ? {} : snap);
    const sum = { toApp: 0, toSheet: toSheet.length, failed: [], bad: sheet.bad.length };
    const final = new Map([...appMap].map(([z, a]) => [z, { name: a.name, detail: a.detail }])), agreed = {}, changed = new Set(toSheet.map(x => x.zwid));
    for (const c of toApp) {
      try {
        await r.apply(c.zwid, c.name, c.in, c.detail);
        sum.toApp++;
        if (c.in) final.set(c.zwid, { name: c.name || (sheet.riders.get(c.zwid) || {}).name || '', detail: c.detail }); else final.delete(c.zwid);
      } catch (e) { sum.failed.push({ zwid: c.zwid, name: c.name, why: String((e && e.message) || e).slice(0, 120) }); if (snap && snap[c.zwid]) agreed[c.zwid] = snap[c.zwid]; }
    }
    // Re-read the app so the agreed state is what the app really holds now (an apply that was refused changes nothing).
    const nowApp = await r.read();
    for (const [z, a] of nowApp) { agreed[z] = { in: true, detail: a.detail }; final.set(z, { name: a.name, detail: a.detail }); }
    for (const z of [...final.keys()]) if (!nowApp.has(z)) final.delete(z);
    const failedIds = new Set(sum.failed.map(f => f.zwid));
    for (const z of failedIds) { const sr = sheet.riders.get(z); if (sr && sr.in) final.set(z, { name: sr.name, detail: sr.detail }); }   // keep their row so it is retried and not lost
    const rows = register.tabRows(s.label, final, sheet.riders, stamp(), changed);
    const shown = rows.slice(2).map(x => x.slice(0, 4).join('|')).join('\n');
    const had = [...sheet.riders.entries()].filter(([, v]) => v.in).map(([z, v]) => [z, v.name, 'In', v.detail]).sort((x, y) => String(x[1]).localeCompare(String(y[1]))).map(x => x.join('|')).join('\n');
    if (!sheet.hasHeader || stale || sum.toApp || sum.toSheet || shown !== had) await gsheets.writeTab(sheetId, r.tab, rows);
    ctx.state[id] = { ...(ctx.state[id] || {}), register: { at: stamp(), ok: true, summary: sum, snap: agreed, sheetId, scope } };
    return sum;
  }

  // One run: pull then push, each only if asked for. A failure in one direction is recorded and does not stop the other.
  async function run(id, directions, opts = {}) {
    if (!series[id]) throw new HttpError(404, 'Unknown series.');
    const [locked] = await redis([['SET', `cg:sync:lock:${id}`, '1', 'NX', 'EX', '60']]);
    if (!locked) throw new HttpError(409, 'A sync of that series is already running. Try again in a minute.');
    const ctx = await load(), out = {};
    try {
      for (const dir of directions) {
        try {
          if (dir === 'pull') out.pull = await pull(id, ctx);
          else if (dir === 'register') out.register = await reg(id, ctx);
          else out.push = await push(id, ctx, opts);
        } catch (e) { fail(id, ctx, dir, e); out[dir] = { error: ctx.state[id][dir].error }; }
      }
      await save(ctx);
    } finally { await redis([['DEL', `cg:sync:lock:${id}`]]); }
    return out;
  }

  async function view(req) {
    const { settings, state, appWins } = await load();
    return { appWins, google: gsheets.status(), canChange: roleFromRequest(req) === 'admin', series: Object.fromEntries(ids.map(id => [id, {
      canPull: !!series[id].pull, label: series[id].label, mirrorTab: series[id].mirrorTab, pullTab: series[id].pullTab, sheetId: sheetOf(id, settings), customSheet: !!settings[id].sheetId, canRegister: !!series[id].register, registerTab: series[id].register ? series[id].register.tab : '', settings: { pull: settings[id].pull, push: settings[id].push, register: settings[id].register }, state: state[id] ? { ...state[id], ...(state[id].register ? { register: { at: state[id].register.at, ok: state[id].register.ok, summary: state[id].register.summary } } : {}) } : {} }])) };
  }
  const check = id => { if (!series[id]) throw new HttpError(404, 'Unknown series.'); return id; };

  const routes = {
    'GET /api/sync': async req => { requireRole(req, ['admin', 'mod']); return view(req); },
    'POST /api/sync/settings': async (req, body) => {
      requireRole(req, ['admin']);
      if (body.appWins !== undefined) { const ctx0 = await load(); ctx0.appWins = body.appWins !== false; await save(ctx0); return view(req); }
      const id = check(String(body.series || '')), ctx = await load();
      if (body.pull !== undefined) { if (body.pull === true && !series[id].pull) throw new HttpError(400, `${series[id].label} is published to the sheet only: the sheet cannot change the app.`); ctx.settings[id].pull = body.pull === true; }
      if (body.push !== undefined) ctx.settings[id].push = body.push === true;
      if (body.register !== undefined) ctx.settings[id].register = body.register === true && !!series[id].register;
      if (body.sheetId !== undefined) {
        const v = String(body.sheetId || '').trim(), m = /\/d\/([A-Za-z0-9_-]{20,})/.exec(v), sid = m ? m[1] : v;
        if (sid && !/^[A-Za-z0-9_-]{20,}$/.test(sid)) throw new HttpError(400, 'That is not a Google Sheet link or ID.');
        ctx.settings[id].sheetId = sid === series[id].sheetId() ? '' : sid;
      }
      // Turning publishing on is allowed before the Google key exists: it is remembered, and nothing is written until the key is added.
      await save(ctx);
      return view(req);
    },
    'POST /api/sync/run': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      const id = check(String(body.series || ''));
      const dir = String(body.direction || 'both'), directions = (dir === 'pull' ? ['pull'] : dir === 'push' ? ['push'] : dir === 'register' ? ['register'] : ['pull', 'push', 'register']).filter(d => d === 'push' || (d === 'register' ? !!series[id].register : series[id].pull));
      if (!directions.length) throw new HttpError(400, `${series[id].label} is published to the sheet only.`);
      if ((directions.includes('push') || directions.includes('register')) && !gsheets.status().configured) throw new HttpError(409, 'Add the Google service account first (GOOGLE_SERVICE_ACCOUNT_JSON): publishing to the sheet needs it.');
      const result = await run(id, directions, { force: body.force === true });
      return { result, ...(await view(req)) };
    },
    // Runs what is switched on for the series, if the last run was more than ten minutes ago: called when staff open the series' page.
    'POST /api/sync/auto': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      const id = check(String(body.series || '')), { settings, state } = await load(), s = settings[id], st = state[id] || {};
      const lastAt = Math.max(Date.parse((st.pull || {}).at || 0) || 0, Date.parse((st.push || {}).at || 0) || 0, Date.parse((st.register || {}).at || 0) || 0);
      const directions = [s.pull && series[id].pull && 'pull', s.push && gsheets.status().configured && 'push', s.register && gsheets.status().configured && 'register'].filter(Boolean);
      if (!directions.length || now() - lastAt < AUTO_EVERY_MS) return { ran: [] };
      try { return { ran: directions, result: await run(id, directions) }; } catch (e) { return { ran: [], busy: true }; }
    },
  };

  // The scheduled run: pull then push what is switched on (a push is skipped when nothing changed). A failure, or a pull that
  // changes teams, is also told to the admin channel: until now both only sat in the Admin panel, where nobody looks. A run
  // that changes nothing stays quiet, and a run that is already running is skipped without a note.
  async function runSchedule() {
    const done = [];
    for (const id of ids) {
      const { settings } = await load(), s = settings[id];
      const directions = [s.pull && 'pull', s.push && gsheets.status().configured && 'push', s.register && gsheets.status().configured && 'register'].filter(Boolean);
      if (!directions.length) continue;
      try {
        const out = await run(id, directions);
        done.push(`${id}:${directions.join('+')}`);
        for (const dir of directions) if (out[dir] && out[dir].error) await tell(`⚠️ **Sheet sync: ${series[id].label}** ${dir} failed — ${out[dir].error}`);
        if (out.pull && !out.pull.error && changedByPull(out.pull)) await tell(describePull(series[id].label, out.pull));
        const g = out.register;
        if (g && !g.error && (g.toApp || g.failed.length)) await tell(`🔁 **Sheet sync: ${series[id].label} sign-ups** — ${g.toApp} change${g.toApp === 1 ? '' : 's'} came in from the sheet${g.failed.length ? `; could not apply: ${g.failed.slice(0, 5).map(f => `${f.name || f.zwid} (${f.why})`).join('; ')}` : ''}.`);
      } catch (e) { /* recorded in the state, or busy */ }
    }
    return done;
  }

  async function healthRow() {
    const { settings, state } = await load(), on = ids.filter(id => settings[id].pull || settings[id].push);
    if (!on.length) return ['info', 'Sheet sync is off. Turn it on in Admin when the Google service account is set up.'];
    const bad = on.map(id => ({ id, e: [(state[id] || {}).pull, (state[id] || {}).push, (state[id] || {}).register].find(x => x && x.ok === false) })).filter(x => x.e);
    if (bad.length) return ['warn', bad.map(b => `${series[b.id].label}: ${b.e.error}`).join(' · ')];
    return ['ok', `On for ${on.map(id => series[id].label).join(' and ')}.`];
  }
  return { routes, run, runSchedule, healthRow, KEYS, load };
};
