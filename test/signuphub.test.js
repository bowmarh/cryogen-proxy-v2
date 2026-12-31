'use strict';
// The one sign-up page for the race series: pre-filled from what the app knows, missing details flagged, one tap to join or leave.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv();
let app, rider, admin;
before(async () => {
  app = await h.startApp(h.createWorld()); admin = await app.login('owner'); rider = await app.memberSession('1002', { name: 'Rider Two' });
  app.world.db['cg:zrl:round'] = JSON.stringify({ id: 'r1', name: 'Round 1', open: true, published: false, teams: [{ id: 't1', name: 'Alpha', division: 'A', grade: 'A', region: 'eu', slot: 1 }] });
  app.world.db['cg:ttt:week'] = JSON.stringify({ id: 'w1', title: 'TTT Week 1', date: h.ymd(5), open: true, published: false, teams: [{ id: 'a', name: 'Alpha', level: 'A', zone: 'eu', max: 6 }] });
});
after(() => app.close());
const get = () => app.get('/api/me/signups', { token: rider }).then(r => r.body);
const ser = (b, id) => b.series.find(s => s.id === id);

test('the page needs a signed-in member and flags what is missing', async () => {
  assert.equal((await app.get('/api/me/signups')).status, 401);
  assert.equal((await app.get('/api/me/signups', { token: admin })).status, 401, 'staff are not riders');
  const b = await get();
  assert.deepEqual(b.series.map(s => s.id), ['zrl', 'ttt', 'ladder', 'dirt']);
  assert.deepEqual(b.missing.map(m => m.key).sort(), ['cat', 'discord', 'zone']);
  assert.equal(b.profile.zwid, '1002');
  assert.equal(ser(b, 'zrl').open, true); assert.equal(ser(b, 'ttt').open, true);
});

test('ZRL: needs a time zone the first time, then one tap; leaving works', async () => {
  assert.equal((await app.post('/api/me/signups', { series: 'zrl' }, { token: rider })).status, 400, 'no time zone known');
  const done = await app.post('/api/me/signups', { series: 'zrl', regions: ['eu'] }, { token: rider });
  assert.equal(ser(done.body, 'zrl').signedUp, true);
  const out = await app.post('/api/me/signups', { series: 'zrl', out: true }, { token: rider });
  assert.equal(ser(out.body, 'zrl').signedUp, false);
  await app.post('/api/me/tz', { zone: 'Europe/London' }, { token: rider });
  const again = await app.post('/api/me/signups', { series: 'zrl' }, { token: rider });
  assert.equal(ser(again.body, 'zrl').signedUp, true, 'the time zone filled the region in');
  assert.equal(again.body.missing.some(m => m.key === 'zone'), false, 'and the flag is gone');
});

test('TTT: one tap signs up and leaving removes the entry', async () => {
  const done = await app.post('/api/me/signups', { series: 'ttt' }, { token: rider });
  assert.equal(ser(done.body, 'ttt').signedUp, true);
  const out = await app.post('/api/me/signups', { series: 'ttt', out: true }, { token: rider });
  assert.equal(ser(out.body, 'ttt').signedUp, false);
});

test('Ladder and DIRT: a rider puts their name forward and the series staff see the list', async () => {
  assert.equal((await app.post('/api/me/signups', { series: 'ladder' }, { token: rider })).status, 400, 'Ladder sign-up asks for zMAP, not vELO');
  const joined = await app.post('/api/me/signups', { series: 'ladder', zmap: 4.26 }, { token: rider });
  assert.equal(ser(joined.body, 'ladder').signedUp, true);
  assert.equal(ser(joined.body, 'ladder').zmap, 4.26);
  const list = (await app.get('/api/ladder/interest', { token: admin })).body.riders;
  assert.deepEqual(list.map(r => [r.zwid, r.zmap]), [['1002', 4.26]]);
  assert.ok([401, 403].includes((await app.get('/api/ladder/interest', { token: rider })).status));
  await app.post('/api/me/signups', { series: 'ladder', out: true }, { token: rider });
  assert.equal((await app.get('/api/ladder/interest', { token: admin })).body.riders.length, 0);
  assert.equal((await app.post('/api/me/signups', { series: 'nonsense' }, { token: rider })).status, 400);
});

test('a new Associate can join every series from the same page, and staff can see they are an Associate', async () => {
  const assoc = await app.memberSession('99999', { associate: true, name: 'New Nia' });
  const b = (await app.get('/api/me/signups', { token: assoc })).body;
  assert.equal(b.profile.associate, true); assert.deepEqual(b.series.map(s => s.id), ['zrl', 'ttt', 'ladder', 'dirt']);
  assert.equal(b.series.every(s => s.open), true, 'none of the four is blocked for an Associate');
  for (const body of [{ series: 'ttt' }, { series: 'zrl', regions: ['eu'] }, { series: 'dirt' }, { series: 'ladder', zmap: 3.9 }]) {
    const r = await app.post('/api/me/signups', body, { token: assoc }); assert.equal(r.status, 200, body.series + ' ' + JSON.stringify(r.body));
    assert.equal(ser(r.body, body.series).signedUp, true, body.series);
  }
  const dirt = (await app.get('/api/drs/interest', { token: admin })).body.riders.find(r => r.zwid === '99999');
  assert.equal(dirt.associate, true, 'the DIRT list marks Associates');
  assert.equal((await app.get('/api/ladder/interest', { token: admin })).body.riders.find(r => r.zwid === '99999').associate, true);
});

test('Ladder and DIRT show the rider where their name has got to: waiting, seen by a captain, then in a team', async () => {
  const r = await app.memberSession('1004', { name: 'Rider Four' });
  const st = async id => ser((await app.get('/api/me/signups', { token: r })).body, id);
  await app.post('/api/me/signups', { series: 'dirt' }, { token: r });
  assert.equal((await st('dirt')).status, 'waiting'); assert.match((await st('dirt')).note, /not looked yet/);
  assert.ok([401, 403].includes((await app.post('/api/drs/interest/seen', { zwid: '1004' }, { token: r })).status), 'riders cannot mark themselves seen');
  assert.equal((await app.post('/api/drs/interest/seen', { zwid: '404' }, { token: admin })).status, 404);
  const list = (await app.post('/api/drs/interest/seen', { zwid: '1004' }, { token: admin })).body.riders.find(x => x.zwid === '1004');
  assert.equal(list.status, 'seen'); assert.ok(list.seen);
  assert.equal((await st('dirt')).status, 'seen'); assert.match((await st('dirt')).note, /captain has seen/);
  app.world.db['cg:drs:squad'] = { ...(app.world.db['cg:drs:squad'] || {}), 'main|1004': JSON.stringify({ zwid: '1004', name: 'Rider Four' }) };
  assert.equal((await st('dirt')).status, 'team'); assert.match((await st('dirt')).note, /in a team/);
  assert.equal((await app.get('/api/drs/interest', { token: admin })).body.riders.find(x => x.zwid === '1004').status, 'team');
  await app.post('/api/me/signups', { series: 'dirt', out: true }, { token: r });
});

test('races ticked at joining come up pre-marked, confirming one clears the mark; ZRL extras can be saved after signing up', async () => {
  const r = await app.memberSession('1005', { name: 'Rider Five' });
  await app.post('/api/me/tz', { zone: 'Europe/London' }, { token: r });
  app.world.db['cg:interest:hoped'] = { 1005: JSON.stringify(['zrl', 'dirt']) };
  let b = (await app.get('/api/me/signups', { token: r })).body;
  assert.deepEqual(b.series.filter(s => s.hoped).map(s => s.id), ['zrl', 'dirt']);
  assert.equal(ser((await app.post('/api/me/signups', { series: 'zrl' }, { token: r })).body, 'zrl').hoped, false, 'confirmed, so no longer pre-marked');
  b = (await app.get('/api/me/signups', { token: r })).body; assert.deepEqual(b.series.filter(s => s.hoped).map(s => s.id), ['dirt']);
  const z = ser(b, 'zrl'); assert.equal(z.signedUp, true); assert.deepEqual(z.mine, { captain: false, comments: '', preferred: '' }); assert.deepEqual(z.teams, [{ id: 't1', name: 'Alpha' }]);
  const saved = await app.post('/api/me/zrl-details', { preferred: 't1', captain: true, comments: 'Mornings only' }, { token: r });
  assert.equal(saved.status, 200); assert.deepEqual(ser(saved.body, 'zrl').mine, { captain: true, comments: 'Mornings only', preferred: 't1' });
  assert.equal(ser(saved.body, 'zrl').signedUp, true, 'still signed up, same time zone');
  const rider6 = await app.memberSession('1006', { name: 'Rider Six' });
  assert.equal((await app.post('/api/me/zrl-details', { captain: true }, { token: rider6 })).status, 409, 'extras need a sign-up first');
  await app.post('/api/me/signups', { series: 'zrl', out: true }, { token: r });
});

test('bulk: staff mark many names seen, remove them, and undo; riders cannot', async () => {
  const a = await app.memberSession('2101', { name: 'Bulk A' }), b = await app.memberSession('2102', { name: 'Bulk B' });
  for (const t of [a, b]) await app.post('/api/me/signups', { series: 'dirt' }, { token: t });
  assert.ok([401, 403].includes((await app.post('/api/drs/interest/bulk', { zwids: ['2101'], action: 'seen' }, { token: a })).status));
  assert.equal((await app.post('/api/drs/interest/bulk', { zwids: [], action: 'seen' }, { token: admin })).status, 400);
  assert.equal((await app.post('/api/drs/interest/bulk', { zwids: ['2101'], action: 'nuke' }, { token: admin })).status, 400);
  const seen = await app.post('/api/drs/interest/bulk', { zwids: ['2101', '2102', '777'], action: 'seen' }, { token: admin });
  assert.equal(seen.body.done, 2);
  const get = async () => (await app.get('/api/drs/interest', { token: admin })).body.riders;
  assert.equal((await get()).filter(r => ['2101', '2102'].includes(r.zwid) && r.status === 'seen').length, 2);
  const gone = await app.post('/api/drs/interest/bulk', { zwids: ['2101', '2102'], action: 'remove' }, { token: admin });
  assert.equal((await get()).filter(r => ['2101', '2102'].includes(r.zwid)).length, 0);
  const back = await app.post('/api/drs/interest/restore', { undo: gone.body.undo }, { token: admin });
  assert.equal(back.body.restored, 2); assert.equal((await get()).filter(r => ['2101', '2102'].includes(r.zwid)).length, 2);
  assert.equal((await app.post('/api/drs/interest/restore', { undo: [{ zwid: 'x', record: {} }] }, { token: admin })).status, 400);
});
