'use strict';
// The website's members area asks the app for one member's own club summary, with a signed request.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const h = require('./helpers');

h.setEnv({ WP_SYNC_SECRET: 'sync-secret' });
let app, world, admin;
before(async () => { world = h.createWorld(); app = await h.startApp(world); admin = await app.login('admin'); });
after(() => app.close());
beforeEach(() => { app.world.db = {}; });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);
const pathFor = z => `/api/wp/member-summary/${z}`;
const signed = (z, { ts = now(), secret = 'sync-secret', signPath = pathFor(z) } = {}) =>
  app.call('GET', pathFor(z), { headers: { 'X-Cryogen-Ts': String(ts), 'X-Cryogen-Signature': crypto.createHmac('sha256', secret).update(`GET ${signPath} ${ts}`).digest('hex') } });
let seq = 0;
async function ride(extra) { await sleep(2); await app.post('/api/rides', { title: `Summary ride ${++seq}`, date: h.ymd(2), time: '09:00', max: 5, ...extra }, { token: admin }); return (await app.get('/api/state')).body.rides.find(r => r.title === `Summary ride ${seq}`); }

test('a signed request returns that member\'s own results, Ride On numbers and upcoming rides, and nothing about anyone else', async () => {
  const [a, b] = [await app.memberSession('1002'), await app.memberSession('1003')];
  const r = await ride({});
  await app.post('/api/rsvps', { rideId: r.id }, { token: a }); await sleep(4); await app.post('/api/rsvps', { rideId: r.id }, { token: b });
  app.world.db['cg:results:events'] = { e1: JSON.stringify({ id: 'e1', title: 'Club race', time: Math.floor(Date.now() / 1000) - 3600, field: 40, riders: [
    { zwid: '1002', name: 'Rider 2', pos: 9, catPos: 3, cat: 'B' }, { zwid: '1003', name: 'Rider 3', pos: 2, catPos: 1, cat: 'B' } ] }) };
  const res = await signed('1002');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.known, true);
  assert.equal(res.body.name, 'Rider 2');
  assert.deepEqual(res.body.results.map(x => [x.title, x.pos, x.catPos, x.cat]), [['Club race', 9, 3, 'B']]);
  assert.equal(res.body.rideOn.upcoming.length, 1);
  assert.deepEqual([res.body.rideOn.upcoming[0].title, res.body.rideOn.upcoming[0].status], [r.title, 'going']);
  assert.deepEqual(Object.keys(res.body.rideOn.streak).sort(), ['best', 'current', 'frozen', 'thisWeek', 'total']);
  assert.deepEqual(res.body.year, { year: new Date().getUTCFullYear(), rides: 0, weeks: 0, rideOns: 0, races: 1, podiums: 0, wins: 0, best: 9 }, 'the member\'s year so far: their own race, no rides yet');
  const text = JSON.stringify(res.body);
  assert.doesNotMatch(text, /Rider 3|1003/, 'another rider\'s name or Zwift ID never appears (not even the clubmates just ahead of or behind them in a race)');
  assert.doesNotMatch(text, /@|discord|email|password|secret/i, 'no contact details or secrets');
});

test('a waitlist place shows as a waitlist place', async () => {
  const [a, b] = [await app.memberSession('1002'), await app.memberSession('1003')];
  const r = await ride({ max: 1 });
  await app.post('/api/rsvps', { rideId: r.id }, { token: b }); await sleep(4); await app.post('/api/rsvps', { rideId: r.id }, { token: a });
  assert.equal((await signed('1002')).body.rideOn.upcoming[0].status, 'waitlist #1');
  assert.equal((await signed('1003')).body.rideOn.upcoming[0].status, 'going');
});

test('only a request signed by WordPress for exactly that member is accepted', async () => {
  const ts = now();
  assert.equal((await signed('1002', { secret: 'wrong' })).status, 401, 'wrong secret');
  assert.equal((await signed('1002', { ts: ts - 600 })).status, 401, 'stale: a captured request cannot be replayed later');
  assert.equal((await signed('1002', { ts: ts + 600 })).status, 401, 'from the future');
  assert.equal((await signed('1002', { signPath: pathFor('1003') })).status, 401, 'a signature made for one member cannot be reused to read another');
  assert.equal((await signed('1002', { signPath: '/api/wp/admin-summary' })).status, 401, 'nor can the admin summary\'s signature');
  assert.equal((await app.get(pathFor('1002'))).status, 401, 'no signature at all');
  assert.equal((await app.get(pathFor('1002'), { token: admin })).status, 401, 'a staff login is not enough');
  assert.equal((await app.get(pathFor('1002'), { token: await app.memberSession('1002') })).status, 401, 'nor is the member\'s own login: only WordPress, with the secret');
  assert.equal((await signed('1002')).status, 200, 'and the properly signed one works');
});

test('an unknown Zwift ID gets a quiet "not known", and a malformed one is not served', async () => {
  const none = await signed('999999999');
  assert.equal(none.status, 200); assert.deepEqual(none.body, { known: false });
  const bad = await app.call('GET', '/api/wp/member-summary/abc', { headers: { 'X-Cryogen-Ts': String(now()), 'X-Cryogen-Signature': 'x' } });
  assert.ok(bad.status === 404 || bad.status === 401 || bad.status === 400, `got ${bad.status}`);
  assert.notEqual(bad.status, 200);
});

test('ride-cover card: signed, and only an approved leader or sweeper sees anything', async () => {
  const path = z => `/api/wp/ride-cover/${z}`, ts = now();
  const call = (z, secret = 'sync-secret') => app.call('GET', path(z), { headers: { 'X-Cryogen-Ts': String(ts), 'X-Cryogen-Signature': crypto.createHmac('sha256', secret).update(`GET ${path(z)} ${ts}`).digest('hex') } });
  assert.equal((await call('1002', 'wrong')).status, 401);
  assert.deepEqual((await call('1002')).body, { approved: null });
  app.world.db['cg:cover:approved'] = { 1002: JSON.stringify({ zwid: '1002', name: 'Rider 2', lead: true, sweep: false }) };
  const r = await call('1002');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.approved, { lead: true, sweep: false });
  assert.deepEqual((await call('1003')).body, { approved: null });
});
