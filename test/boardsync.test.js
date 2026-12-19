'use strict';
const test = require('node:test'), assert = require('node:assert');
const create = require('../lib/boardsync');
const mk = (teams, parsed, key, lib) => {
  const store = {}, cmds = [];
  const redis = async c => { cmds.push(...c); return c.map(() => null); };
  const api = create({ redis, HttpError: class extends Error { constructor(s, m) { super(m); this.status = s; } }, fetchGrid: async () => [], parseBoard: () => parsed, ladder: lib, drs: lib, riderNames: async () => [] });
  return { api, cmds };
};
const lib = (roster, extra = {}) => ({ KEYS: { roster: 'r', squad: 's' }, load: async id => ({ teams: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }], roster, stages: [], ...extra, team: { id } }) });
test('adds riders, removes unlisted, leaves unmatched and blank teams alone', async () => {
  const { api, cmds } = mk(0, { teams: [{ name: 'Alpha', riders: [{ name: 'X', zwid: '1' }, { name: 'Y', zwid: '2' }, { name: 'N', zwid: '' }] }, { name: 'Gamma', riders: [{ name: 'Z', zwid: '9' }] }, { name: 'Beta', riders: [] }] }, 'r', lib({ 2: {}, 3: {} }));
  const s = await api.ladderPull('sheet');
  assert.equal(s.placed, 1); assert.equal(s.removed, 1); assert.equal(s.teams, 1);
  assert.deepEqual(s.newOnSheet, ['Gamma']); assert.equal(s.skipped.length, 1);
  assert.ok(cmds.some(c => c[0] === 'HSET' && c[2] === 'a|1')); assert.ok(cmds.some(c => c[0] === 'HDEL' && c[2] === 'a|3'));
  assert.ok(!cmds.some(c => String(c[2]).startsWith('b|')));
});
test('nothing matches: 409 and no writes', async () => {
  const { api, cmds } = mk(0, { teams: [{ name: 'Nope', riders: [{ name: 'X', zwid: '1' }] }] }, 'r', lib({}));
  await assert.rejects(() => api.ladderPull('s'), e => e.status === 409); assert.equal(cmds.length, 0);
});
test('DIRT never removes once a stage is played, and respects squad size', async () => {
  const { api, cmds } = mk(0, { teams: [{ name: 'Alpha', riders: [{ name: 'X', zwid: '1' }, { name: 'Y', zwid: '2' }] }] }, 's', lib({ 5: {} }, { squad: { 5: {} }, stages: [{ status: 'played' }], season: { squadMax: 2 } }));
  const s = await api.drsPull('s');
  assert.equal(s.removed, 0); assert.equal(s.placed, 1); assert.equal(s.skipped.length, 1);
  assert.ok(!cmds.some(c => c[0] === 'HDEL'));
});
test('sheet team names match app teams ignoring a leading "The"', async () => {
  const { api, cmds } = mk(0, { teams: [{ name: 'The Alpha', riders: [{ name: 'X', zwid: '1' }] }] }, 'r', lib({}));
  const s = await api.ladderPull('sheet');
  assert.equal(s.teams, 1); assert.equal(s.placed, 1); assert.deepEqual(s.newOnSheet, []);
  assert.ok(cmds.some(c => c[0] === 'HSET' && c[2] === 'a|1'));
});
test('an empty matched team is reported as emptyOnSheet, not notOnSheet, and is left alone', async () => {
  const { api, cmds } = mk(0, { teams: [{ name: 'Alpha', riders: [{ name: 'X', zwid: '1' }] }, { name: 'Beta', riders: [] }, { name: 'Gamma', riders: [] }] }, 'r', lib({ 1: {} }));
  const s = await api.ladderPull('sheet');
  assert.equal(s.teams, 1); assert.equal(s.placed, 0); assert.equal(s.removed, 0);
  assert.deepEqual(s.emptyOnSheet, ['Beta', 'Gamma']);
  assert.deepEqual(s.notOnSheet, []); assert.deepEqual(s.newOnSheet, []);
  assert.equal(cmds.length, 0);
});
test('Ladder pull asks parseBoard for multi-team dedupe, DIRT does not', async () => {
  const seen = [];
  const redis = async c => c.map(() => null);
  const api = create({ redis, HttpError: class extends Error {}, fetchGrid: async () => [], parseBoard: (g, m, opts) => { seen.push(opts); return { teams: [{ name: 'Alpha', riders: [{ name: 'X', zwid: '1' }] }] }; }, ladder: lib({ 1: {} }), drs: lib({ 1: {} }, { squad: { 1: {} }, stages: [] }), riderNames: async () => [['1', 'X (CRYO-GEN)']] });
  await api.ladderPull('s'); await api.drsPull('s');
  assert.deepEqual(seen, [{ multiTeam: true }, { multiTeam: false }]);
});
