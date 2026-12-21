'use strict';
// The TTT TEAM LIST board: reading the published team blocks, and planning an import of them into the app.
//
// A rider is often listed in more than one block (a double-up, or a name left in last week's team), and the
// app lets a rider ride for up to two teams, so the import places them in every listed team that fits under
// that cap (sheet order, room permitting); further listings are reported as "also-listed". A rider placed
// nowhere the sheet lists them is moved only with overwrite. Applying the same board twice therefore places
// and removes nobody the second time.

const colLetters = i => { let s = ''; for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const ID_CELL = /^\d{4,9}$/;
// Summary rows under the riders (averages, totals, time-zone tables) end a block, as does a blank cell once
// riders have started: names further down the column are not riders of this team.
const NOT_A_RIDER = /^(chart|zp cat|w\/kg|cp w\/kg|average|team average|team total|makeup|spread|team overall|time zones?|pen [a-e]|zone \d+|n\/a|unavailable)\b/i;
// The summary block under the riders: reaching it ends the block even if nobody was listed, so stray names
// further down an empty team's column never invent riders for it.
const SUMMARY = /^(average|team average|team total|makeup|spread|team overall|time zones?)\b/i;
const HEADER_WORD = /^(riders?|names?|id|zwift ?id|total|cat|category|captain|latte\+?|mocha|frappe|espresso)$/i;
const looksLikeName = v => /[a-z]/i.test(v) && !/^\d/.test(v) && v.length <= 60 && !NOT_A_RIDER.test(v) && !HEADER_WORD.test(v) && !/^\(.*\)$/.test(v);
const tagLabel = inner => String(inner).replace(/^(toyota\s+)?cryo[\s-]*(gen|rdt)\s*/i, '').trim() || String(inner).trim();

// Team names match ignoring case/punctuation and a leading "The" (as in lib/boardsync.js).
const normTeam = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '');

function readTeamBoard(grid) {
  const cell = (r, c) => String((grid[r] || [])[c] || '').trim();
  const width = Math.max(0, ...grid.map(r => r.length)), blocks = [];
  for (let r = 0; r < Math.min(grid.length, 12); r++) {
    for (let c = 0; c < width; c++) {
      const m = /^\((.{2,40})\)$/.exec(cell(r, c));
      if (!m || !/cryo/i.test(m[1])) continue;
      const riders = [];
      for (let rr = r + 1, started = false; rr < Math.min(grid.length, r + 26); rr++) {
        const v = cell(rr, c).replace(/\s+/g, ' ');
        if (!v) { if (started) break; continue; }
        if (SUMMARY.test(v)) break;
        if (!looksLikeName(v)) { if (started) break; continue; }
        started = true;
        const id = cell(rr, c + 1);
        riders.push({ row: rr, name: v, zwid: ID_CELL.test(id) ? id : '', sheetId: ID_CELL.test(id) });
      }
      if (riders.length) blocks.push({ cols: `${colLetters(c)}:${colLetters(c + 1)}`, label: tagLabel(m[1]), zone: r > 0 ? cell(r - 1, c) : '', riders });
    }
  }
  if (blocks.length) return blocks;
  for (let c = 1; c < width; c++) {   // no tag cells: a column of IDs with a column of names beside it
    const rows = [];
    for (let r = 0; r < grid.length; r++) {
      const name = cell(r, c - 1).replace(/\s+/g, ' '), id = cell(r, c);
      if (ID_CELL.test(id) && looksLikeName(name)) rows.push({ row: r, name, zwid: id, sheetId: true });
    }
    if (rows.length < 2) continue;
    let label = '';
    for (let r = rows[0].row - 1; r >= Math.max(0, rows[0].row - 8) && !label; r--) for (const cc of [c - 1, c]) { const v = cell(r, cc); if (v && !ID_CELL.test(v) && looksLikeName(v)) { label = v; break; } }
    blocks.push({ cols: `${colLetters(c - 1)}:${colLetters(c)}`, label, zone: '', riders: rows });
  }
  return blocks;
}

// Plan an import. `blocks` are readTeamBoard blocks (riders may carry a roster-matched zwid), `teams` the app's
// teams ({id, name, max}), `signups` the app's sign-ups, `assign` name-key -> [team ids].
// Returns the preview plan (one row per sheet listing), counts, and, for applying, the final assignment per
// rider key that changes, new sign-ups to create, and who was skipped because every listed team is full.
function planBoardImport({ blocks, teams, signups, assign, overwrite = false, prune = false, defaultMax = 6 }) {
  const teamByName = new Map(teams.map(t => [normTeam(t.name), t]));
  const signupOf = r => signups.find(s => (r.zwid && s.zwid === r.zwid) || s.name.toLowerCase() === r.name.toLowerCase());
  const maxOf = id => (teams.find(t => t.id === id) || {}).max || defaultMax;

  // Every listing, grouped by rider. A listing in a block with no matching app team cannot place anyone.
  const listings = [], byRider = new Map();
  const seen = new Set();
  for (const b of blocks) {
    const team = teamByName.get(normTeam(b.label)) || null;
    for (const r of b.riders) {
      const key = `${r.zwid || r.name.toLowerCase()}|${normTeam(b.label)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const su = signupOf(r);
      const row = { name: r.name, zwid: r.zwid, block: b.cols, label: b.label, zone: b.zone, team: team ? team.id : '', status: '', signup: su || null,
        appTeams: (su ? (assign[su.name.toLowerCase()] || []) : []).map(id => (teams.find(t => t.id === id) || { name: id }).name) };
      listings.push(row);
      const riderKey = su ? su.name.toLowerCase() : (r.zwid ? `id:${r.zwid}` : r.name.toLowerCase());
      if (!byRider.has(riderKey)) byRider.set(riderKey, []);
      byRider.get(riderKey).push(row);
    }
  }

  const fill = {};
  for (const ids of Object.values(assign)) for (const id of ids) fill[id] = (fill[id] || 0) + 1;
  const changes = new Map();   // rider key -> final [team ids]
  const created = [], skipped = [];
  let placed = 0;

  for (const [riderKey, rows] of byRider) {
    const su = rows[0].signup;
    const current = su ? [...(assign[riderKey] || [])] : [];
    const listedIds = [...new Set(rows.filter(r => r.team).map(r => r.team))];
    const kept = current.filter(id => listedIds.includes(id));
    for (const row of rows) {
      if (!row.team) row.status = 'no-team';
      else if (kept.includes(row.team)) row.status = 'same';
    }
    const open = rows.filter(r => !r.status);
    if (!open.length) {
      // Listed only where they already are (or in blocks with no app team). With prune, an app team whose
      // block does not list them still comes off.
      if (prune && kept.length) {
        const listedTeams = new Set(blocks.map(b => (teamByName.get(normTeam(b.label)) || {}).id).filter(Boolean));
        const next = current.filter(id => kept.includes(id) || !listedTeams.has(id));
        if (next.length !== current.length) {
          for (const id of current) if (!next.includes(id)) fill[id] = Math.max(0, (fill[id] || 0) - 1);
          changes.set(riderKey, next);
        }
      }
      continue;
    }
    if (current.length && !kept.length && !overwrite) { open.forEach(r => { r.status = 'elsewhere'; }); continue; }
    // Target: teams they keep, then listed teams in sheet order up to the two-team cap.
    let base;
    if (kept.length) {
      const listedTeams = new Set(blocks.map(b => (teamByName.get(normTeam(b.label)) || {}).id).filter(Boolean));
      base = prune ? current.filter(id => kept.includes(id) || !listedTeams.has(id)) : [...current];
    } else base = [];   // overwrite move, or not placed yet
    for (const id of current) if (!base.includes(id)) fill[id] = Math.max(0, (fill[id] || 0) - 1);
    const target = [...base], added = [];
    for (const row of open) {
      if (target.includes(row.team)) { row.status = 'same'; continue; }
      if (target.length >= 2) { row.status = 'also-listed'; continue; }
      if ((fill[row.team] || 0) >= maxOf(row.team)) {
        row.status = 'also-listed';
        skipped.push({ name: row.name, reason: 'That team is full' });
        continue;
      }
      target.push(row.team); added.push(row);
      fill[row.team] = (fill[row.team] || 0) + 1;
      row.status = su ? (current.length && !kept.length ? 'elsewhere' : 'unplaced') : 'new';
    }
    if (!su && added.length) created.push({ name: added[0].name, zwid: added[0].zwid });
    if (added.length) placed++;
    const sameTarget = target.length === current.length && target.every(id => current.includes(id));
    if (!sameTarget && (su || added.length)) changes.set(su ? riderKey : added[0].name.toLowerCase(), target);
  }

  // Prune: a rider the app has on a team whose block is on the sheet, but who is not listed in that block,
  // comes off that team (unless the plan above already settled them).
  let pruned = 0;
  if (prune) {
    const listed = new Map();   // team id -> set of rider keys/names/ids listed there
    for (const row of listings) if (row.team) {
      if (!listed.has(row.team)) listed.set(row.team, new Set());
      const su = row.signup;
      listed.get(row.team).add(su ? su.name.toLowerCase() : row.name.toLowerCase()).add(row.name.toLowerCase());
      if (row.zwid) listed.get(row.team).add(row.zwid);
    }
    for (const su of signups) {
      const key = su.name.toLowerCase(), cur = assign[key] || [];
      if (changes.has(key)) {
        const next = changes.get(key);
        if (next.length < cur.length && !next.some(id => !cur.includes(id))) pruned++;
        continue;
      }
      const next = cur.filter(id => !listed.has(id) || listed.get(id).has(key) || (su.zwid && listed.get(id).has(su.zwid)));
      if (next.length !== cur.length) { changes.set(key, next); pruned++; }
    }
  }

  const counts = Object.fromEntries(['same', 'new', 'unplaced', 'elsewhere', 'also-listed', 'no-team'].map(k => [k, listings.filter(p => p.status === k).length]));
  const plan = listings.map(({ signup, ...row }) => row);
  return { plan, counts, changes, created, skipped, placed, pruned };
}

module.exports = { readTeamBoard, planBoardImport, normTeam };
