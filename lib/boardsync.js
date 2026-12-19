'use strict';
// Sheet -> app for the Ladder and the DIRT Series: the club's team tab (laid out like the ZRL one) fills each
// team's roster / squad. Safe by design: only teams that already exist in the app (matched by name) are touched,
// no team is created or removed, matches and stages are never changed, and a team the sheet shows no riders for is left alone.
module.exports = function createBoardSync({ redis, HttpError, fetchGrid, parseBoard, ladder, drs, riderNames }) {
  // Team names match ignoring case/punctuation and a leading "The" (the sheet's "The Spoke Breakers" is the app's "Spoke Breakers").
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '');
  const nameMap = async () => {
    const by = new Map();
    for (const [id, name] of await riderNames()) { const k = String(name || '').toLowerCase().replace(/\s+/g, ' ').trim(); by.set(k, by.has(k) ? '' : id); }
    return by;
  };
  async function board(tab, sheetId) {
    const [grid, byName] = await Promise.all([fetchGrid(tab, sheetId), nameMap()]);
    return parseBoard(grid, byName);
  }
  const find = (teams, name) => teams.find(t => norm(t.name) === norm(name));

  async function run({ lib, tab, sheetId, key, maxOf, canRemove, label }) {
    const found = await board(tab || 'TEAM LIST', sheetId);
    const all = await lib.load();
    const sum = { teams: 0, placed: 0, removed: 0, skipped: [], newOnSheet: [], notOnSheet: [] };
    const cmds = [], now = new Date().toISOString();
    const matched = new Set();
    for (const t of found.teams) {
      const mine = find(all.teams, t.name);
      if (!mine) { sum.newOnSheet.push(t.name); continue; }
      const listed = t.riders.filter(r => r.zwid);
      t.riders.filter(r => !r.zwid).forEach(r => sum.skipped.push({ name: r.name, team: mine.name, reason: 'No Zwift ID on the sheet' }));
      if (!listed.length) continue;   // a blank team on the sheet never empties a team in the app
      matched.add(mine.id); sum.teams++;
      const data = await lib.load(mine.id), have = (data.roster || data.squad), max = maxOf(data);
      const ids = new Set(listed.map(r => r.zwid));
      let count = Object.keys(have).length;
      if (canRemove(data)) for (const z of Object.keys(have)) if (!ids.has(z)) { cmds.push(['HDEL', key, `${mine.id}|${z}`], ...(mine.id === 'main' ? [['HDEL', key, z]] : [])); count--; sum.removed++; }
      for (const r of listed) {
        if (have[r.zwid]) continue;
        if (count >= max) { sum.skipped.push({ name: r.name, team: mine.name, reason: `The ${label} is full (${max})` }); continue; }
        cmds.push(['HSET', key, `${mine.id}|${r.zwid}`, JSON.stringify({ zwid: r.zwid, name: r.name, at: now, ...(label === 'squad' ? { entry: 0 } : {}) })]);
        count++; sum.placed++;
      }
    }
    sum.notOnSheet = all.teams.filter(t => !matched.has(t.id) && !find(found.teams, t.name)).map(t => t.name);
    if (!found.teams.some(t => find(all.teams, t.name))) throw new HttpError(409, `None of the teams on that sheet match the teams in the app, so nothing was changed. Check the "${tab || 'TEAM LIST'}" tab and the team names.`);
    if (cmds.length) await redis(cmds);
    return sum;
  }
  return {
    ladderPull: sheetId => run({ lib: ladder, tab: 'TEAM LIST', sheetId, key: ladder.KEYS.roster, maxOf: () => 15, canRemove: () => true, label: 'roster' }),
    drsPull: sheetId => run({ lib: drs, tab: 'Team List', sheetId, key: drs.KEYS.squad, maxOf: d => (d.season && d.season.squadMax) || 8, canRemove: d => !d.stages.some(x => x.status === 'played'), label: 'squad' }),
  };
};
