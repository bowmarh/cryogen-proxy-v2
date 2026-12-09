'use strict';
// Personal records: best 5-min and 20-min power, vELO peak and fastest TTT.
// Everything is worked out live from data the app already holds (roster power,
// the rider's own vELO history, this season's TTT results); nothing is stored.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const createPersonalBest = require('../lib/personalbest');

h.setEnv();

const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };

const ann = { zwid: '1002', name: 'Ann Rider' };
const bo = { zwid: '1003', name: 'Bo Rider' };

const annRider = {
  riderId: '1002', name: 'Ann Rider', country: 'gb', zpCategory: 'B',
  power: { wkg300: 4.24, wkg1200: 3.57 },
  race: { current: { rating: 2350, mixed: { category: 'Ruby' } } },
};
const annVelo = { '1002': JSON.stringify([['2026-10-20', 2300], ['2026-10-28', 2420], ['2026-11-02', 2380]]) };
const annTtt = { seconds: 2483, time: '41:23', date: '2026-11-03', title: 'TTT Week 7', team: 'Alpha' };

function build({ riders, velo, ttt, rosterFails = false } = {}) {
  const db = {};
  if (velo) db['cg:rider:velo'] = velo;
  const redis = async cmds => cmds.map(c => h.redisRun(db, c));
  const pb = createPersonalBest({
    redis,
    HttpError,
    memberFromRequest: req => req.member || null,
    fetchRoster: rosterFails ? async () => { throw new Error('roster down'); } : async () => ({ riders: riders || [] }),
    tttBest: ttt === undefined ? async () => null : async m => (m && String(m.zwid) === '1002' ? ttt : null),
  });
  const as = member => ({ member: member || null });
  return {
    db,
    pb,
    get: member => pb.routes['GET /api/me/records'](as(member)),
    recordsFor: member => pb.recordsFor(member),
  };
}

async function rejects(promise, status, pattern) {
  await assert.rejects(promise, err => {
    assert.equal(err.status, status);
    assert.match(err.message, pattern);
    return true;
  });
}

test('parseTttTime turns "24:31" and "1:02:05" into seconds, and rejects the rest', () => {
  const { parseTttTime } = createPersonalBest;
  assert.equal(parseTttTime('24:31'), 1471);
  assert.equal(parseTttTime('1:02:05'), 3725);
  assert.equal(parseTttTime('41:23.500'), 2483.5);
  assert.equal(parseTttTime('not a time'), null);
  assert.equal(parseTttTime(''), null);
  assert.equal(parseTttTime(null), null);
  assert.equal(parseTttTime('0:00'), null);
});

test('records for a rider with power, vELO history and a TTT best', async () => {
  const t = build({ riders: [annRider], velo: annVelo, ttt: annTtt });
  const { records } = await t.get(ann);
  assert.deepEqual(records, [
    { id: 'power5', label: 'Best 5-min power', value: 4.24, unit: 'w/kg', date: null, detail: 'ZwiftPower' },
    { id: 'power20', label: 'Best 20-min power', value: 3.57, unit: 'w/kg', date: null, detail: 'ZwiftPower' },
    { id: 'velo', label: 'vELO peak', value: 2420, unit: 'vELO', date: '2026-10-28', detail: null },
    { id: 'ttt', label: 'Fastest TTT', value: '41:23', seconds: 2483, unit: 'time', date: '2026-11-03', detail: 'TTT Week 7' },
  ]);
});

test('vELO peak falls back to the current rating when there is no history yet', async () => {
  const t = build({ riders: [annRider], ttt: null });
  const { records } = await t.get(ann);
  assert.deepEqual(records[2], { id: 'velo', label: 'vELO peak', value: 2350, unit: 'vELO', date: null, detail: null });
});

test('an unconnected rider gets nulls, not an error', async () => {
  const t = build({ riders: [annRider], velo: annVelo, ttt: annTtt });
  const { records } = await t.get(bo);
  assert.deepEqual(records.map(r => r.value), [null, null, null, null]);
});

test('a roster failure leaves power at null but the vELO history still answers', async () => {
  const t = build({ velo: annVelo, ttt: null, rosterFails: true });
  const { records } = await t.get(ann);
  assert.deepEqual(records.map(r => r.value), [null, null, 2420, null]);
});

test('a bad vELO history entry never fails the answer', async () => {
  const t = build({ riders: [annRider], velo: { '1002': 'not json' }, ttt: null });
  const { records } = await t.get(ann);
  assert.equal(records[2].value, 2350);
});

test('signed-out riders get a 401', async () => {
  const t = build({ riders: [annRider], velo: annVelo, ttt: annTtt });
  await rejects(t.get(null), 401, /Sign in/);
});

test('records through the app: a rider sees their own bests, a stranger sees nulls, a guest is refused', async () => {
  const world = h.createWorld({
    riders: [annRider],
  });
  world.db['cg:rider:velo'] = annVelo;
  const app = await h.startApp(world);
  try {
    const a = await app.memberSession('1002', { name: 'Ann Rider' });
    const mine = await app.get('/api/me/records', { token: a });
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.body.records.map(r => r.value), [4.24, 3.57, 2420, null]);

    const stranger = await app.memberSession('9999', { name: 'Ghost Rider' });
    const theirs = await app.get('/api/me/records', { token: stranger });
    assert.equal(theirs.status, 200);
    assert.deepEqual(theirs.body.records.map(r => r.value), [null, null, null, null]);

    const guest = await app.get('/api/me/records');
    assert.equal(guest.status, 401);
  } finally {
    await app.close();
  }
});
