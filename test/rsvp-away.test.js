'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const create = require('../lib/rsvp');
function fake() { const h = {}; return async cmds => cmds.map(([c, k, f, v]) => { h[k] = h[k] || {}; if (c === 'HSET') { h[k][f] = v; return 1; } if (c === 'HGET') return h[k][f] || null; if (c === 'HDEL') { delete h[k][f]; return 1; } return null; }); }
const ymd = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
test('away mode marks the rider "no" for race weeks inside the dates, keeping answers already given', async () => {
  const redis = fake(), start = ymd(-1);   // weeks: start-1d (past), +6d, +13d, +20d
  const zrl = { KEYS: { weekly: 'w' }, load: async () => ({ round: { start, weeks: 4, teams: [{ id: 't1', name: 'T' }] }, signups: [{ in: true, zwid: '77', key: 'k', name: 'Al' }, { in: true, zwid: '88', key: 'k2' }], assign: { k: ['t1'] } }) };
  const api = create({ redis, zrl, readToken: () => null });
  await redis([['HSET', 'w', 'a:2:77', 'yes']]);
  assert.equal(await api.markAway('77', ymd(15)), 1, 'only week 1 (+6d) is free; week 0 is past, week 2 already answered, week 3 is after');
  assert.equal((await redis([['HGET', 'w', 'a:1:77']]))[0], 'no');
  assert.equal((await redis([['HGET', 'w', 'a:2:77']]))[0], 'yes');
  assert.equal((await redis([['HGET', 'w', 'a:0:77']]))[0], null);
  assert.equal((await redis([['HGET', 'w', 'a:3:77']]))[0], null);
  assert.equal(await api.markAway('88', ymd(30)), 0, 'not on a team');
});
