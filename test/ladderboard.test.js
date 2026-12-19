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
    ['', '', '', '', 'Team OK'],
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

test('parseBoard reads the DIRT Division > layout', () => {
  const row = cells => { const r = Array(60).fill(''); for (const [c, v] of Object.entries(cells)) r[+c] = v; return r; };
  const grid = [
    row({ 27: 'EMEA C - 18:15 UTC' }),
    row({ 26: 'Time zone >', 28: 'EMEA', 42: 'EMEA' }),
    row({ 26: 'Zwiftpower name tag >', 28: 'EMEA-SAPPHIRE-BLIZZARD', 42: 'EMEA-PLATINUM-ICE-COLD' }),
    row({ 26: 'Division >', 28: 'Sapphire', 42: 'Platinum' }),
    row({ 26: 'Category >', 28: 'Sapphire', 42: 'Platinum' }),
    row({ 28: 'Rider', 30: 'Gender', 31: 'ID', 40: 'Cat', 42: 'Rider', 44: 'Gender', 45: 'ID', 54: 'Cat' }),
    row({ 26: 'Team Captain >', 28: 'Sander Pricker', 30: 'M', 31: '67788', 40: 'B' }),
    row({ 28: 'R ick', 30: 'M', 31: '24650', 40: 'C' }),
    row({ 28: 'Av WKG / Power / Riders', 40: '2' }),
  ];
  const { teams } = zrl.parseBoard(grid, new Map());
  assert.equal(teams.length, 1);
  assert.equal(teams[0].name, 'EMEA-SAPPHIRE-BLIZZARD');
  assert.equal(teams[0].division, 'Sapphire');
  assert.equal(teams[0].region, 'eu');
  assert.deepEqual(teams[0].riders.map(r => [r.name, r.zwid, r.cat]), [['Sander Pricker', '67788', 'B'], ['R ick', '24650', 'C']]);
});
