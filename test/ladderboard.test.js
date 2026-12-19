'use strict';
const test = require('node:test');
const assert = require('node:assert');
const createZrl = require('../lib/zrl');

const zrl = createZrl({
  redis: async () => [], HttpError: class extends Error { constructor(s, m) { super(m); this.status = s; } },
  text: v => v, requireRole: () => {}, roleFromRequest: () => 'admin', memberFromRequest: () => null,
  identify: () => {}, discord: async () => {}, discordEscape: s => s, fetchRoster: async () => ({ riders: [] }),
  validDate: () => true, ukTime: () => '', ukLabel: () => '',
  teamId: n => n.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  fetchGrid: async () => [], zrlSheetId: () => '', siteUrl: 'https://club.test', coverHonours: async () => {},
});

test('parseBoard reads the Ladder World Zone / Team Name layout', () => {
  const grid = [
    ['', '', 'World Zone >', '', 'EMEA Late', '', '', '', '', '', '', '', '', '', '', '', '', 'EMEA Late'],
    ['', '', 'Team Name', '', 'Cyclone Surge', '', '', '', '', '', '', '', '', '', '', '', '', 'Other Team'],
    ['', '', 'Team Category >'],
    ['', '', '', '', 'Rider', 'ID', 'ZP', '', '', '', '', '', '', '', '', '', '', 'Rider', 'ID', 'ZP'],
    ['', '', 'Team Captain >', '', 'Ann Lee', '123456', 'B', '', '', '', '', '', '', '', '', '', '', 'Bo Dunn', '234567', 'C'],
    ['', '', '', '', 'Cy Ray', '345678', 'C'],
    ['', '', '', '', '4 Cat Spread'],
    ['', '', '', '', 'Signed up', '', '2'],
  ];
  const { teams } = zrl.parseBoard(grid, new Map());
  assert.equal(teams.length, 2);
  assert.equal(teams[0].name, 'Cyclone Surge');
  assert.equal(teams[0].division, 'EMEA Late');
  assert.deepEqual(teams[0].riders.map(r => [r.name, r.zwid, r.cat]), [['Ann Lee', '123456', 'B'], ['Cy Ray', '345678', 'C']]);
  assert.equal(teams[1].riders[0].name, 'Bo Dunn');
});
