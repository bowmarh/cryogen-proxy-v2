'use strict';
// Monthly club challenges: joining, leaving, live progress and admin-only creation.
// Progress is worked out live from season facts, the way badges are worked out.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const createChallenges = require('../lib/challenges');
const { badgesFrom } = require('../lib/badges');

h.setEnv();

const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };

// A season with 3 attended rides, 2 TTT weeks, 120 km and 800 m of climbing.
const seasonFacts = {
  rides: { attended: 3, rsvps: 3 },
  ttt: { weeks: 2, points: 0 },
  distanceKm: 120,
  climbingM: 800,
};

const ann = { zwid: '1001', name: 'Ann Rider' };
const bo = { zwid: '1002', name: 'Bo Rider' };

const dec500 = { id: 'dec-500km', title: 'Ride 500 km in December', month: '2026-12', type: 'distance', target: 500 };
const decRides = { id: 'dec-8-rides', title: 'Ride 8 times in December', month: '2026-12', type: 'rides', target: 8 };
const decTtt = { id: 'dec-2-ttt', title: 'Race 2 TTTs in December', month: '2026-12', type: 'ttt', target: 2 };

function build() {
  const db = {};
  const redis = async cmds => cmds.map(c => h.redisRun(db, c));
  const requireRole = req => {
    if (!req.role) throw new HttpError(401, 'Please log in again.');
    if (req.role !== 'admin') throw new HttpError(403, 'Not allowed for your role.');
  };
  const c = createChallenges({
    redis,
    HttpError,
    memberFromRequest: req => req.member || null,
    requireRole,
    roleFromRequest: req => req.role || null,
    fetchRoster: async () => ({ riders: [
      { riderId: '1001', name: 'Ann Rider' },
      { riderId: '1002', name: 'Bo Rider' },
    ] }),
    season: async () => seasonFacts,
  });
  const as = (member, role) => ({ member: member || null, role: role || null });
  return {
    db,
    c,
    create: (body, role = 'admin') => c.routes['POST /api/challenges'](as(null, role), body),
    list: (member, role) => c.routes['GET /api/challenges'](as(member, role)),
    join: (id, member = ann) => c.match('POST', `/api/challenges/${id}/join`)(as(member)),
    leave: (id, member = ann) => c.match('POST', `/api/challenges/${id}/leave`)(as(member)),
    finishedCount: member => c.finishedCount(member),
  };
}

async function rejects(promise, status, pattern) {
  await assert.rejects(promise, err => {
    assert.equal(err.status, status);
    assert.match(err.message, pattern);
    return true;
  });
}

test('progressFor works out live progress for every challenge type', () => {
  const { progressFor } = createChallenges;
  assert.deepEqual(progressFor(dec500, seasonFacts, null), { value: 120, target: 500, unit: 'km', pct: 24, complete: false });
  assert.deepEqual(progressFor({ ...dec500, type: 'climbing', target: 500 }, seasonFacts, null), { value: 800, target: 500, unit: 'm', pct: 100, complete: true });
  assert.deepEqual(progressFor(decRides, seasonFacts, null), { value: 3, target: 8, unit: 'rides', pct: 38, complete: false });
  assert.deepEqual(progressFor(decTtt, seasonFacts, null), { value: 2, target: 2, unit: 'TTTs', pct: 100, complete: true });
});

test('admin creates challenges and members see live progress', async () => {
  const t = build();
  await t.create(dec500);
  await t.create(decRides);
  const list = await t.list(ann);
  assert.equal(list.challenges.length, 2);
  assert.equal(list.canCreate, false);
  const [first, second] = list.challenges;
  assert.equal(first.id, 'dec-500km');
  assert.deepEqual(first.progress, { value: 120, target: 500, unit: 'km', pct: 24, complete: false });
  assert.equal(first.joined, false);
  assert.equal(first.members, 0);
  assert.deepEqual(second.progress, { value: 3, target: 8, unit: 'rides', pct: 38, complete: false });
});

test('joining and leaving a challenge', async () => {
  const t = build();
  await t.create(decRides);
  const joined = await t.join('dec-8-rides');
  assert.equal(joined.joined, true);
  assert.equal(joined.members, 1);
  // Joining again is idempotent: still one member.
  const again = await t.join('dec-8-rides');
  assert.equal(again.members, 1);
  // A second rider joining makes two members.
  await t.join('dec-8-rides', bo);
  const list = await t.list(ann);
  assert.equal(list.challenges[0].members, 2);
  const left = await t.leave('dec-8-rides');
  assert.equal(left.joined, false);
  assert.equal(left.members, 1);
});

test('joining and leaving need a signed-in member, and the challenge must exist', async () => {
  const t = build();
  await t.create(decRides);
  await rejects(t.join('dec-8-rides', null), 401, /Sign in/);
  await rejects(t.leave('dec-8-rides', null), 401, /Sign in/);
  await rejects(t.join('no-such-challenge'), 404, /not found/);
  await rejects(t.list(null), 401, /Sign in/);
});

test('only an admin can create a challenge', async () => {
  const t = build();
  await rejects(t.create(dec500, null), 401, /log in again/);
  await rejects(t.create(dec500, 'mod'), 403, /Not allowed/);
  await t.create(dec500, 'admin');
});

test('creation validates the challenge', async () => {
  const t = build();
  await rejects(t.create({ ...dec500, type: 'swim' }), 400, /Unknown challenge type/);
  await rejects(t.create({ ...dec500, month: '2026-13' }), 400, /month must be YYYY-MM/);
  await rejects(t.create({ ...dec500, target: 0 }), 400, /target must be between/);
  await rejects(t.create({ ...dec500, id: 'Bad Id' }), 400, /challenge id is lowercase/);
  await t.create(dec500);
  await rejects(t.create(dec500), 409, /already exists/);
});

test('an admin can list challenges but has no personal progress', async () => {
  const t = build();
  await t.create(dec500);
  const list = await t.list(null, 'admin');
  assert.equal(list.canCreate, true);
  assert.equal(list.challenges[0].joined, false);
  assert.equal(list.challenges[0].progress, null);
});

test('finishing a joined challenge earns the challenge-finisher badge', async () => {
  const t = build();
  await t.create(decTtt);
  await t.join('dec-2-ttt');
  assert.equal(await t.finishedCount(ann), 1);
  assert.equal(await t.finishedCount(bo), 0);
  const earned = badgesFrom(seasonFacts, {}, { challenges: 1 }).earned;
  assert.ok(earned.some(b => b.id === 'challenge_finisher'));
  const none = badgesFrom(seasonFacts, {}, { challenges: 0 }).earned;
  assert.ok(!none.some(b => b.id === 'challenge_finisher'));
});

test('challenges through the app: join, live progress from an attended ride, leave', async () => {
  const app = await h.startApp(h.createWorld());
  try {
    const admin = await app.login('admin');
    const a = await app.memberSession('1002', { name: 'Ann Rider' });
    const created = await app.post('/api/challenges', {
      id: 'nov-3-rides', title: 'Ride 3 times in November', month: '2026-11', type: 'rides', target: 3, desc: 'Three social rides.',
    }, { token: admin });
    assert.equal(created.status, 200);
    assert.equal(created.body.id, 'nov-3-rides');

    const denied = await app.post('/api/challenges', { id: 'nope', title: 'Nope', month: '2026-11', type: 'rides', target: 1 }, { token: a });
    assert.equal(denied.status, 401);

    const joined = await app.post('/api/challenges/nov-3-rides/join', {}, { token: a });
    assert.equal(joined.status, 200);
    assert.equal(joined.body.joined, true);

    let list = await app.get('/api/challenges', { token: a });
    assert.equal(list.status, 200);
    assert.equal(list.body.challenges[0].progress.value, 0);

    const ride = await app.post('/api/rides', { title: 'Social spin', date: h.ymd(-1), time: '07:00', max: 5 }, { token: admin });
      const rideId = (ride.body.rides || []).find(r => r.title === 'Social spin')?.id;
        assert.ok(rideId, 'ride created');
      const rsvp = await app.post('/api/rsvps', { rideId }, { token: a });
    assert.ok(rsvp.status === 200 || rsvp.status === 201, 'rsvp recorded');

    list = await app.get('/api/challenges', { token: a });
    assert.equal(list.body.challenges[0].progress.value, 1);

    const left = await app.post('/api/challenges/nov-3-rides/leave', {}, { token: a });
    assert.equal(left.status, 200);
    assert.equal(left.body.joined, false);

    const guest = await app.get('/api/challenges');
    assert.equal(guest.status, 401);

    const adminList = await app.get('/api/challenges', { token: admin });
    assert.equal(adminList.status, 200);
    assert.equal(adminList.body.canCreate, true);
  } finally {
    await app.close();
  }
});
