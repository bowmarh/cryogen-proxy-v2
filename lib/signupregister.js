'use strict';
// Two-way race sign-ups between the app and a Google Sheet. Each series has one "sign-up register" tab that the app owns but anybody with sheet
// access may edit: one row per rider (Zwift ID, name, status, details). A run reads the tab, compares it and the app with what the two agreed on
// at the end of the last run, and carries each side's changes across, so a change made on either side sticks:
//   - added or marked In on the sheet  -> the rider is signed up in the app
//   - deleted or marked Out on the sheet -> the rider is withdrawn in the app
//   - signed up or withdrawn in the app -> the row appears or disappears on the sheet
//   - details (ZRL time zones, Ladder zMAP) follow whichever side changed them; if both changed, the app wins
// Two states (in / not in) can only differ because exactly one side changed since the last run, so the side that changed is the most recent edit.
// Nothing outside this tab is ever written. The club's own tabs are only read, as before.
const HEAD = ['Zwift ID', 'Name', 'Status', 'Details', 'Changed by app'];
const ID = /^\d{4,9}$/;
const OUT = /^(out|no|n|withdrawn?|x|✗|❌)\b/i;

// The register tab as { riders: Map(zwid -> { name, in, detail, extra }), bad: [rows we could not read] }.
function parseTab(values) {
  const riders = new Map(), bad = [];
  const hr = values.findIndex(r => r.some(c => /^zwift\s*id$/i.test(String(c || '').trim())));
  if (hr < 0) return { riders, bad, hasHeader: false };
  for (let i = hr + 1; i < values.length; i++) {
    const r = values[i] || [], id = String(r[0] || '').replace(/[\s,]/g, ''), name = String(r[1] || '').trim(), status = String(r[2] || '').trim(), detail = String(r[3] || '').trim();
    if (!id && !name && !status && !detail) continue;
    if (!ID.test(id)) { bad.push({ row: i + 1, why: id ? `"${id}" is not a Zwift ID` : 'no Zwift ID' }); continue; }
    const prev = riders.get(id);
    riders.set(id, { name: name || (prev && prev.name) || '', in: prev ? (prev.in || !OUT.test(status)) : !OUT.test(status), detail: detail || (prev && prev.detail) || '', stampKept: String(r[4] || ''), extra: r.slice(5).map(c => String(c == null ? '' : c)) });
  }
  return { riders, bad, hasHeader: true };
}

// Pure. app: Map(zwid -> { name, detail }) of riders who are in. sheet: Map from parseTab. snap: { zwid: { in, detail } } from the last run, or null the first time.
// Returns the changes for each side and the new agreed state.
function merge(app, sheet, snap) {
  const toApp = [], toSheet = [], notes = [];
  const ids = new Set([...app.keys(), ...sheet.keys(), ...Object.keys(snap || {})]);
  for (const z of ids) {
    const a = app.get(z), s = sheet.get(z), aIn = !!a, sIn = !!(s && s.in), p = snap ? snap[z] : null, pIn = !!(p && p.in);
    const name = (a && a.name) || (s && s.name) || '';
    if (!snap) {   // first run: nobody is removed, whoever is in on either side is in on both
      if (aIn && !sIn) toSheet.push({ zwid: z, name, in: true, detail: a.detail });
      else if (sIn && !aIn) toApp.push({ zwid: z, name, in: true, detail: s.detail });
      continue;
    }
    if (aIn === sIn) {
      if (aIn && a.detail !== s.detail) {   // both in, details differ
        const sheetMoved = s.detail !== (p ? p.detail : ''), appMoved = a.detail !== (p ? p.detail : '');
        if (sheetMoved && !appMoved && s.detail) toApp.push({ zwid: z, name, in: true, detail: s.detail, detailOnly: true });
        else toSheet.push({ zwid: z, name, in: true, detail: a.detail, detailOnly: true });   // the app changed it, both did (app wins) or the sheet blanked it
      }
      continue;
    }
    if (sIn === pIn) toSheet.push({ zwid: z, name, in: aIn, detail: a ? a.detail : '' });   // only the app changed
    else toApp.push({ zwid: z, name, in: sIn, detail: s ? s.detail : '' });                 // only the sheet changed
  }
  return { toApp, toSheet, notes };
}

// The rows to write: the riders who are in after the run, sorted by name. Extra columns people added to the right are kept.
function tabRows(label, final, sheet, stamp, changed) {
  const rows = [...final.entries()].map(([z, f]) => [z, f.name, 'In', f.detail || '', changed.has(z) ? stamp : ((sheet.get(z) && sheet.get(z).stampKept) || ''), ...((sheet.get(z) && sheet.get(z).extra) || [])]);
  rows.sort((x, y) => String(x[1]).localeCompare(String(y[1])));
  return [[`CRYO-GEN app · ${label} sign-ups · add a rider with their Zwift ID (status In), mark Out or delete a row to withdraw. The app and this tab are kept in step, and the newest change wins.`, '', '', '', `Synced ${stamp}`], HEAD, ...rows];
}

module.exports = { HEAD, parseTab, merge, tabRows };
