'use strict';
// Two-way sign-ups through the real app for all four series, with the Google Sheets API stubbed.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const h = require('./helpers');

h.setEnv();
const IDS = { ttt: '1HvE7eyOYaWYdJL8zj1GoZIxVa5Qhlx1UTdSHcC0VIbw', zrl: '1s8lrYj3f-nD3qSmlA_kaSRJxzvun7-ZJfIl8kR5Pjsc', ladder: '1HYsatRxKkPtV78uIpiZsl1bwboiRMtWtViFeqDPgOUY', drs: '1AjxdWtxzwAhnksxHZCiZf9Fjkk-TFKJtKaAJgaOCOxA' };
const TAB = { ttt: 'CRYO-GEN Sign-ups TTT', zrl: 'CRYO-GEN Sign-ups ZRL', ladder: 'CRYO-GEN Sign-ups Ladder', drs: 'CRYO-GEN Sign-ups DIRT' };
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
let app, world, admin;
before(async () => { world = h.createWorld(); app = await h.startApp(world); admin = await app.login('admin'); });
after(() => { delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON; return app.close(); });
beforeEach(async () => {
  app.world.db = {};
  process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: 'sync@cryogen-test.iam.gserviceaccount.com', private_key: privateKey });
  world.gs = { sheets: Object.fromEntries(Object.values(IDS).map(id => [id, { tabs: {} }])), calls: [], tokenCalls: 0 };
  for (const id of Object.keys(IDS)) await app.post('/api/sync/settings', { series: id, register: true }, { token: admin });
  await app.post('/api/ttt/new-week', { date: h.ymd(10) }, { token: admin });
  app.world.db['cg:zrl:round'] = JSON.stringify({ id: 'r1', name: 'Round 1', open: true, published: false, weeks: 4, start: h.ymd(3), teams: [{ id: 't1', name: 'Alpha', division: 'A', grade: 'B', region: 'eu', slot: 'Sat 17:00 UTC' }] });
});
const run = (series, direction = 'register') => app.post('/api/sync/run', { series, direction }, { token: admin });
const tab = s => (world.gs.sheets[IDS[s]].tabs[TAB[s]] || []);
const listed = s => tab(s).slice(2).map(r => [r[0], r[1], r[2], r[3]]);
const rider = (z, n) => app.memberSession(z, { name: n });

test('Ladder: a sign-up in the app reaches the sheet; a rider typed on the sheet (with a zMAP) is put forward in the app; deleting the row takes the name off', async () => {
  const t = await rider('3001', 'Lad One');
  assert.equal((await app.post('/api/me/signups', { series: 'ladder', zmap: 4.2 }, { token: t })).status, 200);
  assert.equal((await run('ladder')).status, 200);
  assert.deepEqual(listed('ladder'), [['3001', 'Lad One', 'In', '4.2']]);
  world.gs.sheets[IDS.ladder].tabs[TAB.ladder].push(['3002', 'Lad Two', 'In', '3.8', '']);
  await run('ladder');
  const list = (await app.get('/api/ladder/interest', { token: admin })).body.riders.map(r => r.zwid || r.name);
  assert.equal(list.length, 2, 'both names are on the interest list now');
  world.gs.sheets[IDS.ladder].tabs[TAB.ladder] = world.gs.sheets[IDS.ladder].tabs[TAB.ladder].filter(r => r[0] !== '3001');
  await run('ladder');
  assert.equal((await app.get('/api/ladder/interest', { token: admin })).body.riders.length, 1, 'removed on the sheet, removed in the app');
  assert.deepEqual(listed('ladder').map(x => x[0]), ['3002']);
});

test('Ladder: a sheet row with no zMAP is refused, listed, and does not block the rest', async () => {
  await run('ladder');
  world.gs.sheets[IDS.ladder].tabs[TAB.ladder].push(['3003', 'No Map', 'In', '', ''], ['3004', 'Has Map', 'In', '4', '']);
  const out = (await run('ladder')).body.result.register;
  assert.equal(out.toApp, 1); assert.deepEqual(out.failed.map(f => f.zwid), ['3003']); assert.match(out.failed[0].why, /zMAP/);
});

test('DIRT: both ways', async () => {
  const t = await rider('3010', 'Dirt One');
  await app.post('/api/me/signups', { series: 'dirt' }, { token: t });
  await run('drs');
  assert.deepEqual(listed('drs'), [['3010', 'Dirt One', 'In', '']]);
  world.gs.sheets[IDS.drs].tabs[TAB.drs].push(['3011', 'Dirt Two', 'Out', '', ''], ['3012', 'Dirt Three', 'In', '', '']);
  await run('drs');
  assert.equal((await app.get('/api/drs/interest', { token: admin })).body.riders.length, 2, 'the Out row is ignored, the In row is added');
});

test('ZRL: sign-up with time zones both ways (the sheet reads "EU, am" as both zones)', async () => {
  const t = await rider('3020', 'Zed One');
  await app.post('/api/me/signups', { series: 'zrl', regions: ['eu'] }, { token: t });
  await run('zrl');
  assert.deepEqual(listed('zrl'), [['3020', 'Zed One', 'In', 'eu']]);
  world.gs.sheets[IDS.zrl].tabs[TAB.zrl].push(['3021', 'Zed Two', 'In', 'EU, am', '']);
  await run('zrl');
  const zd = JSON.parse(app.world.db['cg:zrl:signups']['3021'] || app.world.db['cg:zrl:signups']['3021|Zed Two'] || '{}');
  assert.deepEqual([zd.in, [...(zd.regions || [])].sort()], [true, ['am', 'eu']]);
});

test('TTT: both ways for the open week', async () => {
  const t = await rider('3030', 'Tee One');
  await app.post('/api/me/signups', { series: 'ttt' }, { token: t });
  await run('ttt');
  assert.deepEqual(listed('ttt').map(x => x[0]), ['3030']);
  world.gs.sheets[IDS.ttt].tabs[TAB.ttt].push(['3031', 'Tee Two', 'In', '', '']);
  await run('ttt');
  const rows = (await app.get('/api/me/signups', { token: await rider('3031', 'Tee Two') })).body.series.find(s => s.id === 'ttt');
  assert.equal(rows.signedUp, true);
});

test('the settings can switch a series off and the view reports the register', async () => {
  const v = (await app.get('/api/sync', { token: admin })).body;
  assert.equal(v.series.ladder.canRegister, true); assert.equal(v.series.ladder.registerTab, TAB.ladder);
  assert.equal(v.series.ladder.settings.register, true);
  assert.equal((await app.post('/api/sync/settings', { series: 'ladder', register: false }, { token: admin })).body.series.ladder.settings.register, false);
});
