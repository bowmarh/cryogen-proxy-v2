'use strict';
const test = require('node:test'), assert = require('node:assert');
const { readTeamBoard, planBoardImport, normTeam } = require('../lib/tttboard');

const teams = [
  { id: 'hawks', name: 'Hawks', max: 6 },
  { id: 'owls', name: 'The Owls', max: 6 },
  { id: 'crows', name: 'Crows', max: 2 },
];
const block = (label, riders) => ({ cols: 'A:B', label, zone: '', riders: riders.map(([name, zwid]) => ({ name, zwid: zwid || '', sheetId: !!zwid })) });
const signup = (name, zwid) => ({ name, zwid: zwid || '', available: true });

test('a rider listed in two blocks is placed in both teams (double-up pulls through)', () => {
  const blocks = [block('Hawks', [['Ann Lee', '1111']]), block('Owls', [['Ann Lee', '1111']])];
  const signups = [signup('Ann Lee', '1111')];
  for (const [assign, want] of [[{ 'ann lee': ['hawks'] }, ['hawks', 'owls']], [{ 'ann lee': ['owls'] }, ['owls', 'hawks']], [{}, ['hawks', 'owls']]]) {
    const r = planBoardImport({ blocks, teams, signups, assign, overwrite: true, prune: true });
    assert.equal(r.placed, 1); assert.equal(r.pruned, 0);
    assert.deepEqual(r.changes.get('ann lee'), want);
    assert.equal(r.skipped.length, 0);
    assert.equal(r.counts['also-listed'], 0); assert.equal(r.counts.elsewhere, 0);
    // and a repeat pull converges: both listings now agree
    const again = planBoardImport({ blocks, teams, signups, assign: { 'ann lee': want }, overwrite: true, prune: true });
    assert.equal(again.placed, 0); assert.equal(again.changes.size, 0); assert.equal(again.counts.same, 2);
  }
});

test('applying the same board twice places and removes nobody the second time', () => {
  const blocks = [
    block('Hawks', [['Ann Lee', '1111'], ['Bo Dunn', '2222'], ['Cy Ray', '3333']]),
    block('Owls', [['Ann Lee', '1111'], ['Bo Dunn', '2222'], ['Di Fox', '4444']]),
    block('Crows', [['Cy Ray', '3333'], ['Ed Kim', '7777'], ['Fi Day', '8888']]),
  ];
  const signups = ['Ann Lee', 'Bo Dunn', 'Cy Ray', 'Di Fox', 'Ed Kim'].map((n, i) => signup(n, String(1111 * (i + 1))));
  let assign = { 'ann lee': ['owls'], 'bo dunn': ['hawks'], 'cy ray': ['crows'], 'ed kim': ['crows'] };
  const first = planBoardImport({ blocks, teams, signups, assign, overwrite: true, prune: true });
  assert.equal(first.placed, 4);   // Ann, Bo and Cy each gain their second listed team; Di Fox had no team
  assert.equal(first.pruned, 0);
  for (const [k, ids] of first.changes) assign = { ...assign, [k]: ids };
  const second = planBoardImport({ blocks, teams, signups, assign, overwrite: true, prune: true });
  assert.equal(second.placed, 0); assert.equal(second.pruned, 0); assert.equal(second.changes.size, 0);
  // Fi Day is new and Crows is full: skipped once, never created.
  assert.deepEqual(second.skipped.map(x => x.name), ['Fi Day']);
  assert.equal(second.created.length, 0);
});

test('a genuine move still works when the sheet lists the rider nowhere they are placed', () => {
  const blocks = [block('Hawks', [['Ann Lee', '1111']]), block('Owls', [['Bo Dunn', '2222']])];
  const signups = [signup('Ann Lee', '1111'), signup('Bo Dunn', '2222')];
  const assign = { 'ann lee': ['owls'], 'bo dunn': ['owls'] };
  const r = planBoardImport({ blocks, teams, signups, assign, overwrite: true, prune: true });
  assert.equal(r.placed, 1); assert.equal(r.pruned, 0);
  assert.deepEqual(r.changes.get('ann lee'), ['hawks']);
  assert.equal(r.counts.elsewhere, 1); assert.equal(r.counts.same, 1);
  // Without overwrite the rider is reported, not moved.
  const preview = planBoardImport({ blocks, teams, signups, assign, overwrite: false, prune: false });
  assert.equal(preview.placed, 0); assert.equal(preview.changes.size, 0); assert.equal(preview.counts.elsewhere, 1);
});

test('prune removes a rider from a listed team they are not listed in, and only that team', () => {
  const blocks = [block('Hawks', [['Ann Lee', '1111']]), block('Owls', [['Bo Dunn', '2222']])];
  const signups = [signup('Ann Lee', '1111'), signup('Bo Dunn', '2222'), signup('Cy Ray', '3333')];
  const assign = { 'ann lee': ['hawks', 'owls'], 'bo dunn': ['owls'], 'cy ray': ['crows'] };
  const r = planBoardImport({ blocks, teams, signups, assign, overwrite: true, prune: true });
  assert.equal(r.placed, 0); assert.equal(r.pruned, 1);
  assert.deepEqual(r.changes.get('ann lee'), ['hawks']);
  assert.ok(!r.changes.has('cy ray'));   // Crows has no block on the sheet: left alone
});

test('team names match ignoring a leading The and punctuation', () => {
  assert.equal(normTeam('The Owls'), normTeam('Owls'));
  const r = planBoardImport({ blocks: [block('Owls', [['Ann Lee', '1111']])], teams, signups: [signup('Ann Lee', '1111')], assign: { 'ann lee': ['owls'] }, overwrite: true, prune: true });
  assert.equal(r.counts.same, 1); assert.equal(r.placed, 0);
});

test('readTeamBoard stops a block at the summary rows and at a blank cell', () => {
  const grid = [
    ['', 'Zone 8', '', '', 'Zone 9'],
    ['', '(CRYO-GEN Hawks)', '', '', '(CRYO-GEN Condors)'],
    ['', 'PEN A'],
    ['', 'Ann Lee', '', '', ''],
    ['', 'Bo Dunn'],
    ['', 'Average Power / Riders', '', '', 'Average Power / Riders'],
    ['', 'Team Total W/Kg', '', '', 'Team Total W/Kg'],
    ['', 'Stray Name', '', '', 'Stray Name'],
  ];
  const blocks = readTeamBoard(grid);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].label, 'Hawks');
  assert.deepEqual(blocks[0].riders.map(r => r.name), ['Ann Lee', 'Bo Dunn']);
});
