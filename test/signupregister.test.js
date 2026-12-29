'use strict';
// Two-way race sign-ups: the register tab and the app are kept in step, and a change on either side sticks.
const test = require('node:test'), assert = require('node:assert/strict');
const reg = require('../lib/signupregister');
const createSheetSync = require('../lib/sheetsync');

const sheetOf = rows => reg.parseTab([['note'], reg.HEAD, ...rows]).riders;
const appOf = o => new Map(Object.entries(o).map(([z, v]) => [z, { name: v[0], detail: v[1] || '' }]));

test('parseTab: reads rows, treats a blank or In status as in and Out or Withdrawn as out, flags rows with no Zwift ID', () => {
  const t = reg.parseTab([['note'], reg.HEAD, ['12345', 'Ann', 'In', 'eu'], ['23456', 'Bo', 'Out'], ['34567', 'Cy', ''], ['', 'No Id', 'In'], ['abc', 'Bad', 'In'], ['', '', '']]);
  assert.deepEqual([...t.riders.entries()].map(([z, v]) => [z, v.name, v.in, v.detail]), [['12345', 'Ann', true, 'eu'], ['23456', 'Bo', false, ''], ['34567', 'Cy', true, '']]);
  assert.equal(t.bad.length, 2); assert.equal(t.hasHeader, true);
  assert.equal(reg.parseTab([]).hasHeader, false);
});

test('merge: the first run adds whoever is in on either side and removes nobody', () => {
  const m = reg.merge(appOf({ 1111: ['A'] }), sheetOf([['2222', 'B', 'In']]), null);
  assert.deepEqual(m.toSheet.map(x => x.zwid), ['1111']); assert.deepEqual(m.toApp.map(x => x.zwid), ['2222']);
});
test('merge: after a run, a change on either side sticks', () => {
  const snap = { 1111: { in: true, detail: '' }, 2222: { in: true, detail: '' } };
  // the sheet deleted 1111, the app withdrew 2222, the sheet added 3333, the app signed up 4444
  const m = reg.merge(appOf({ 1111: ['A'], 4444: ['D'] }), sheetOf([['2222', 'B', 'In'], ['3333', 'C', 'In']]), snap);
  assert.deepEqual(m.toApp.map(x => [x.zwid, x.in]).sort(), [['1111', false], ['3333', true]]);
  assert.deepEqual(m.toSheet.map(x => [x.zwid, x.in]).sort(), [['2222', false], ['4444', true]]);
});
test('merge: marking Out on the sheet withdraws; nothing to do when both agree', () => {
  const snap = { 1111: { in: true, detail: '' } };
  assert.deepEqual(reg.merge(appOf({ 1111: ['A'] }), sheetOf([['1111', 'A', 'Out']]), snap).toApp.map(x => [x.zwid, x.in]), [['1111', false]]);
  const same = reg.merge(appOf({ 1111: ['A'] }), sheetOf([['1111', 'A', 'In']]), snap);
  assert.deepEqual([same.toApp, same.toSheet], [[], []]);
});
test('merge: details follow whichever side changed them, and the app wins if both did', () => {
  const snap = { 1111: { in: true, detail: 'eu' } };
  const sheetChanged = reg.merge(appOf({ 1111: ['A', 'eu'] }), sheetOf([['1111', 'A', 'In', 'eu,am']]), snap);
  assert.deepEqual(sheetChanged.toApp.map(x => x.detail), ['eu,am']);
  const appChanged = reg.merge(appOf({ 1111: ['A', 'am'] }), sheetOf([['1111', 'A', 'In', 'eu']]), snap);
  assert.deepEqual(appChanged.toSheet.map(x => x.detail), ['am']);
  const both = reg.merge(appOf({ 1111: ['A', 'am'] }), sheetOf([['1111', 'A', 'In', 'ap']]), snap);
  assert.deepEqual([both.toSheet.map(x => x.detail), both.toApp.length], [['am'], 0]);
});

// ── the whole run, with a fake sheet and a fake app ──
function rig({ appRiders = {}, fail = {} } = {}) {
  const db = {}, tabs = {}, calls = [];
  const redis = async cmds => cmds.map(([c, k, v]) => (c === 'GET' ? (db[k] === undefined ? null : db[k]) : c === 'SET' ? (db[k] = v, 'OK') : c === 'DEL' ? (delete db[k], 1) : null));
  const app = new Map(Object.entries(appRiders).map(([z, n]) => [z, { name: n, detail: '' }]));
  const gsheets = { status: () => ({ configured: true }), readTab: async (sid, t) => (tabs[t] || []).map(r => [...r]), writeTab: async (sid, t, rows) => { tabs[t] = rows.map(r => [...r]); calls.push(['write', t]); return { created: false }; } };
  const register = { tab: 'REG', scope: async () => 'w1', read: async () => new Map(app), apply: async (z, name, wantIn) => { if (fail[z]) throw new Error(fail[z]); if (wantIn) app.set(z, { name: name || `Rider ${z}`, detail: '' }); else app.delete(z); calls.push(['apply', z, wantIn]); } };
  const ss = createSheetSync({ redis, HttpError: Error, requireRole() {}, roleFromRequest: () => 'admin', gsheets, series: { ttt: { label: 'TTT', mirrorTab: 'M', pullTab: 'P', sheetId: () => 'S'.repeat(24), rows: async () => [], register } }, discord: null, now: () => Date.parse('2026-12-29T10:00:00Z') });
  return { ss, app, tabs, calls, db };
}
const ridersOnTab = tabs => (tabs.REG || []).slice(2).map(r => [r[0], r[1], r[2]]);

test('a full cycle: app sign-up reaches the sheet, a sheet edit reaches the app, withdrawals go both ways', async () => {
  const r = rig({ appRiders: { 1111: 'Ann' } });
  await r.ss.run('ttt', ['register']);
  assert.deepEqual(ridersOnTab(r.tabs), [['1111', 'Ann', 'In']], 'app -> sheet');
  r.tabs.REG.push(['2222', 'Bo', 'In', '', '']);                      // a captain types a rider on the sheet
  await r.ss.run('ttt', ['register']);
  assert.ok(r.app.has('2222'), 'sheet -> app'); assert.deepEqual(ridersOnTab(r.tabs).map(x => x[0]), ['1111', '2222']);
  r.app.delete('1111');                                              // the rider withdraws in the app
  r.tabs.REG = r.tabs.REG.map(x => (x[0] === '2222' ? [x[0], x[1], 'Out', '', ''] : x));   // and a captain marks Bo Out on the sheet
  await r.ss.run('ttt', ['register']);
  assert.equal(r.app.has('2222'), false, 'sheet Out -> withdrawn in app'); assert.deepEqual(ridersOnTab(r.tabs), [], 'app withdrawal -> row gone');
  await r.ss.run('ttt', ['register']);
  assert.equal(r.app.size, 0, 'stays that way on the next run');
});

test('a refused sign-up is reported, kept on the sheet and retried; the rest still go through', async () => {
  const r = rig({ fail: { 3333: 'ZRL sign-ups are closed.' } });
  await r.ss.run('ttt', ['register']);
  r.tabs.REG.push(['3333', 'Cy', 'In', '', ''], ['4444', 'Di', 'In', '', '']);
  const out = await r.ss.run('ttt', ['register']);
  assert.equal(out.register.toApp, 1); assert.deepEqual(out.register.failed.map(f => f.zwid), ['3333']);
  assert.ok(r.app.has('4444') && !r.app.has('3333'));
  assert.ok(ridersOnTab(r.tabs).some(x => x[0] === '3333'), 'their row is not thrown away');
});

test('a new week starts a clean register: last week\'s rows are not signed up again', async () => {
  const r = rig({ appRiders: { 1111: 'Ann' } });
  await r.ss.run('ttt', ['register']);
  r.app.clear();                                                      // a new TTT week begins, empty
  const ss2 = r.ss; const st = JSON.parse(r.db['cg:sync:state']); st.ttt.register.scope = 'w0'; r.db['cg:sync:state'] = JSON.stringify(st);
  await ss2.run('ttt', ['register']);
  assert.equal(r.app.size, 0, 'old rows on the sheet do not sign anyone up'); assert.deepEqual(ridersOnTab(r.tabs), []);
});

test('a failed run keeps what both sides last agreed on, so a later run does not undo deletions', async () => {
  const r = rig({ appRiders: { 1111: 'Ann' } });
  await r.ss.run('ttt', ['register']);
  const keep = JSON.parse(r.db['cg:sync:state']).ttt.register.snap;
  const orig = r.ss; // make the sheet unreachable for one run
  const bad = createSheetSync({ redis: async cmds => cmds.map(([c, k, v]) => (c === 'GET' ? (r.db[k] === undefined ? null : r.db[k]) : c === 'SET' ? (r.db[k] = v, 'OK') : 1)), HttpError: Error, requireRole() {}, roleFromRequest: () => 'admin', gsheets: { status: () => ({ configured: true }), readTab: async () => { throw new Error('Google Sheets could not be reached.'); }, writeTab: async () => ({}) }, series: { ttt: { label: 'TTT', mirrorTab: 'M', pullTab: 'P', sheetId: () => 'S'.repeat(24), rows: async () => [], register: { tab: 'REG', scope: async () => 'w1', read: async () => new Map(), apply: async () => {} } } }, discord: null });
  const out = await bad.run('ttt', ['register']);
  assert.match(out.register.error, /could not be reached/); void orig;
  assert.deepEqual(JSON.parse(r.db['cg:sync:state']).ttt.register.snap, keep);
});
