'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const zrl = require('../lib/zrl')({ redis: async () => [], HttpError: class extends Error {}, text: s => s, requireRole: () => 'admin', teamId: s => String(s).toLowerCase().replace(/\W+/g, '-') });
const grid = () => { const g = Array.from({ length: 8 }, () => Array(12).fill('')); const put = (r, c, v) => { g[r][c] = v; };
  put(1, 0, 'Tourmalet'); put(2, 0, 'Division 1'); put(3, 0, 'Open B'); put(2, 6, 'Division 2'); put(1, 6, 'Etna'); put(4, 0, 'Rider'); put(5, 0, 'David Hunkemöller'); return g; };
test('a sheet name with accents finds the roster rider (matched without accents) and their Zwift ID', () => {
  const map = new Map([['david hunkemoller', '12345']]);   // the app's roster side is matched without accents too
  const b = zrl.parseBoard(grid(), map);
  const t = b.teams.find(x => x.name === 'Tourmalet');
  assert.equal(t.riders[0].zwid, '12345'); assert.equal(t.riders[0].idFrom, 'roster');
});
test('a sheet name with a (CRYO-GEN) or [CRYO-GEN] suffix finds the roster rider', () => {
  for (const name of ['David Hunkemöller (CRYO-GEN)', 'David Hunkemöller [CRYO-GEN]']) {
    const g = grid(); g[5][0] = name;
    const b = zrl.parseBoard(g, new Map([['david hunkemoller', '12345']]));
    assert.equal(b.teams.find(x => x.name === 'Tourmalet').riders[0].zwid, '12345', name);
  }
});
