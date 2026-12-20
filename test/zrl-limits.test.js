'use strict';
// ZRL zFTP/zMAP division ceilings (WTRL 2026/27): flag only, Development stricter, unknown figures never pass.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const limits = require('../lib/zrllimits');
const h = require('./helpers');

test('standard ceilings: over either figure flags, under both passes, A has no ceiling', () => {
  assert.equal(limits.check({ cat: 'C', zftp: 3.0, zmap: 3.9 }).status, 'ok');
  assert.equal(limits.check({ cat: 'C', zftp: 3.36, zmap: 3.9 }).status, 'over');
  assert.equal(limits.check({ cat: 'C', zftp: 3.0, zmap: 4.1 }).status, 'over');
  assert.equal(limits.check({ cat: 'D', zftp: 2.63, zmap: 3.0 }).status, 'over');
  assert.equal(limits.check({ cat: 'A', zftp: 5.0, zmap: 6.0 }).status, 'ok');
  assert.equal(limits.check({ cat: 'B', women: true, zftp: 3.88, zmap: 4.0 }).status, 'over', "women's B ceiling is lower");
  assert.equal(limits.check({ cat: 'B', zftp: 3.88, zmap: 4.0 }).status, 'ok', 'open B ceiling is higher');
});

test('development ceilings are stricter than standard', () => {
  assert.equal(limits.check({ cat: 'C', zftp: 3.2, zmap: 3.8 }).status, 'ok');
  assert.equal(limits.check({ cat: 'C', dev: true, zftp: 3.2, zmap: 3.8 }).status, 'over');
  assert.equal(limits.check({ cat: 'C', dev: true, zftp: 3.07, zmap: 3.67 }).status, 'ok');
  assert.equal(limits.check({ cat: 'A', dev: true, zftp: 4.37, zmap: 5.0 }).status, 'over', 'even A Dev has a ceiling');
});

test('open wattage floor gates the w/kg ceiling; missing figures are unknown, never a pass', () => {
  assert.equal(limits.check({ cat: 'C', zftp: 3.5, zmap: 4.2, zftpW: 190 }).status, 'ok', 'under the 200W B floor');
  assert.equal(limits.check({ cat: 'C', zftp: 3.5, zmap: 4.2, zftpW: 210 }).status, 'over');
  assert.equal(limits.check({ cat: 'C' }).status, 'unknown');
  assert.equal(limits.check({ cat: 'C', zftp: 3.0 }).status, 'unknown', 'zMAP missing');
  assert.equal(limits.check({ cat: 'E', zftp: 2, zmap: 2 }).status, 'unknown', 'no published E limit');
  assert.equal(limits.isWomens({ league: "Women's Shamrock" }), true);
  assert.equal(limits.isWomens({ league: 'Open Shamrock' }), false);
});

h.setEnv();
let app, world, admin;
before(async () => { world = h.createWorld(); world.members = world.members.filter(m => m.status !== 'left'); app = await h.startApp(world); admin = await app.login('admin'); });
after(() => { delete process.env.ZWIFTRACING_API_KEY; app.close(); });
beforeEach(async () => {
  process.env.ZWIFTRACING_API_KEY = 'test-key';
  app.world.db = {};
  world.zr = { status: 200, seen: [], calls: [], byPath: { 'POST /api/public/riders': { body: [] } },
    body: { clubId: 2740, riders: [{ riderId: 1002, zpCategory: 'C', race: { current: { mixed: { category: { name: 'Gold' } } } } }] } };
  await app.post('/api/zrl/round', { name: 'Round 2', start: '2026-11-17', closes: h.ymd(10) }, { token: admin });
  await app.post('/api/zrl/teams', { teams: [{ name: 'CRYO-GEN Cee', region: 'eu', grade: 'Grade C' }, { name: 'CRYO-GEN Cee Dev', region: 'eu', grade: 'Grade C', dev: true }] }, { token: admin });
});

test('category check flags over-limit and unknown riders per team; declared figures editable; nobody moved', async () => {
  await app.post('/api/zrl/signup', { name: 'Strong Sue', zwid: '1002', regions: ['eu'], cat: 'C', zftp: 3.2, zmap: 3.8 });
  await app.post('/api/zrl/assign', { key: '1002', team: 'cryo-gen-cee-dev' }, { token: admin });
  await app.post('/api/zrl/signup', { name: 'No Numbers Ned', zwid: '1003', regions: ['eu'], cat: 'C' });
  await app.post('/api/zrl/assign', { key: '1003', team: 'cryo-gen-cee' }, { token: admin });
  let r = await app.get('/api/zrl/category-check', { token: admin });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.overLimits.map(x => [x.name, x.teamCat, x.dev, x.source]), [['Strong Sue', 'C', true, 'declared at sign-up']], 'ok for standard C, over C Dev');
  assert.deepEqual(r.body.unknownLimits.map(x => x.name), ['No Numbers Ned']);
  assert.match(r.body.limitsSource, /WTRL/);
  const v = (await app.get('/api/zrl', { token: admin })).body;
  assert.ok(v.assign['1002'].includes('cryo-gen-cee-dev'), 'flag only: still on the Dev team');
  // Staff correct the declared figures; the flag clears. Bad figures are refused.
  assert.equal((await app.post('/api/zrl/signup-edit', { key: '1002', zftp: 9 }, { token: admin })).status, 400);
  assert.equal((await app.post('/api/zrl/signup-edit', { key: '1002', zftp: 3.0, zmap: 3.6 }, { token: admin })).status, 200);
  r = await app.get('/api/zrl/category-check', { token: admin });
  assert.deepEqual(r.body.overLimits, []);
});

test('Zwift Link figures beat declared ones', async () => {
  await app.post('/api/zrl/signup', { name: 'Linked Lou', zwid: '1002', regions: ['eu'], cat: 'C', zftp: 2.5, zmap: 3.0 });
  await app.post('/api/zrl/assign', { key: '1002', team: 'cryo-gen-cee' }, { token: admin });
  app.world.db['cg:zwiftlink:profiles'] = { '1002': JSON.stringify({ zwid: '1002', zftp: 280, zmap: 340, kg: 80 }) };   // 3.50 / 4.25 w/kg
  const r = await app.get('/api/zrl/category-check', { token: admin });
  assert.deepEqual(r.body.overLimits.map(x => [x.name, x.source, x.zftp, x.zmap]), [['Linked Lou', 'Zwift Link', 3.5, 4.25]]);
});
