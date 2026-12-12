'use strict';
// Slice A5 — Cadence customer API + daily runner, with fakes for the
// parallel slices (A4 customers, A3 note, coach.call). Covers: token auth,
// frozen customers still reading history but not chatting, the 15/day
// coach allowance (including the refund when the coach cannot answer),
// the not-switched-on 503, and the runner skipping frozen/unconnected
// customers with one failure never stopping the others.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv({});

const HttpError = class extends Error { constructor(s, m) { super(m); this.status = s; } };
const NOW = Date.parse('2026-11-04T10:00:00Z');

const DAYS = [
  { date: '2026-11-04', readiness: 67, tsb: 3.9, formLabel: 'Neutral', ctl: 88.4, atl: 84.5, hrv: 19, hrvAvg: 21.9, rhr: 48, sleepHrs: 8, sleepAvg: 7.2, warning: 'HRV LOW', noteStatus: 'Caution', noteSession: 'Easy spin', tss7d: 302, sessions7d: 7, ftp: 280, lthr: 174, wkg: 3.84, weightKg: 73 },
  { date: '2026-11-03', readiness: 72, tsb: 5, ctl: 88, atl: 83, hrv: 22, hrvAvg: 21.5, rhr: 49, sleepHrs: 7.5, ftp: 280 },
];

function make(overrides = {}) {
  const db = {};
  const redis = async cmds => cmds.map(c => h.redisRun(db, c));
  const people = {
    'tok-active': { email: 'Active@Example.com', slug: 'active-rider', status: 'active', athleteId: 'i111' },
    'tok-frozen': { email: 'frozen@example.com', slug: 'frozen-rider', status: 'frozen', athleteId: 'i222' },
    'tok-new': { email: 'new@example.com', slug: 'new-rider', status: 'active', athleteId: null },
  };
  const calls = { sync: [], note: [], claude: [], wrote: [] };
  const customers = {
    byToken: async t => people[t] || null,
    list: async () => Object.values(people),
    get: async email => Object.values(people).find(c => c.email.toLowerCase() === String(email).toLowerCase()) || null,
  };
  const daily = {
    history: async ({ athlete }) => (athlete ? DAYS : []),
    sync: async ({ athlete, days }) => { calls.sync.push({ athlete, days }); return { athlete, added: ['2026-11-04'], total: DAYS.length }; },
  };
  const note = { generateForAthlete: async ({ athlete }) => { calls.note.push(athlete); return { ok: true }; } };
  const callClaude = async (messages, maxTokens, system) => { calls.claude.push({ messages, maxTokens, system }); return 'Easy spin today.'; };
  const api = require('../lib/cadenceApi')({
    redis, HttpError, customers, daily, note, callClaude,
    requireRole: (req, roles) => { if (!req || !req.staff) throw new HttpError(401, 'Please log in again.'); return 'admin'; },
    env: {}, now: () => NOW,
    writeHistoryFile: async ({ customer, days }) => { calls.wrote.push({ slug: customer.slug, days: days.length }); },
    ...overrides,
  });
  return { api, db, calls, people };
}

test('history: a valid token reads the customer days; a bad or missing token is 401', async () => {
  const { api } = make();
  const out = await api.routes['GET /api/cadence/history']({}, undefined, { token: 'tok-active' });
  assert.deepEqual(out.customer, { slug: 'active-rider', status: 'active' });
  assert.equal(out.days.length, 2);
  assert.equal(out.days[0].readiness, 67);
  await assert.rejects(() => api.history({ token: 'nope' }), e => e.status === 401);
  await assert.rejects(() => api.history({}), e => e.status === 401);
});

test('history: a frozen customer can still read; an unconnected one gets empty days, not an error', async () => {
  const { api } = make();
  const frozen = await api.history({ token: 'tok-frozen' });
  assert.equal(frozen.customer.status, 'frozen');
  assert.equal(frozen.days.length, 2);
  const fresh = await api.history({ token: 'tok-new' });
  assert.deepEqual(fresh.days, []);
  const me = await api.me({ token: 'tok-new' });
  assert.deepEqual(me.customer, { slug: 'new-rider', status: 'active', connected: false });
});

test('not switched on: without the customers module every route answers 503, never a crash', async () => {
  const { api } = make({ customers: null });
  await assert.rejects(() => api.history({ token: 'tok-active' }),
    e => e.status === 503 && /not switched on yet/.test(e.message));
  await assert.rejects(() => api.coachChat({ token: 'tok-active', message: 'hi' }), e => e.status === 503);
  await assert.rejects(() => api.runDaily(), e => e.status === 503);
});

test('coach: answers from the customer numbers with FTP watt caps and no club data', async () => {
  const { api, calls } = make();
  const out = await api.coachChat({ token: 'tok-active', message: 'What today?', history: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }] });
  assert.equal(out.reply, 'Easy spin today.');
  assert.equal(out.remaining, 14);
  assert.equal(out.limit, 15);
  const sent = calls.claude[0].messages.map(m => m.content).join('\n');
  assert.match(sent, /"readiness":67/);
  assert.match(sent, /"ftpW":280/);
  assert.match(sent, /"enduranceMaxW":210/);   // 75% of 280
  assert.match(sent, /What today\?/);
  assert.doesNotMatch(sent, /Active@Example\.com|active-rider/);   // no email, no slug
  assert.doesNotMatch(calls.claude[0].system, /CRYO-GEN/i);
});

test('coach: a frozen customer is refused with a renew message and spends no allowance', async () => {
  const { api, db, calls } = make();
  await assert.rejects(() => api.coachChat({ token: 'tok-frozen', message: 'hi' }),
    e => e.status === 403 && /Renew/.test(e.message) && /history are still there/.test(e.message));
  assert.equal(calls.claude.length, 0);
  assert.deepEqual(db, {});
});

test('coach: 15 questions a day, the 16th is 429, and a failed answer is given back', async () => {
  const { api, db } = make();
  for (let i = 0; i < 15; i++) await api.coachChat({ token: 'tok-active', message: `q${i}` });
  await assert.rejects(() => api.coachChat({ token: 'tok-active', message: 'one more' }),
    e => e.status === 429 && /15 coach questions/.test(e.message));
  assert.equal(db['cg:cadence:coach:use']['2026-11-04:active@example.com'], '15');

  const failing = make({ callClaude: async () => { throw new HttpError(502, 'The coach could not be reached just now.'); } });
  await assert.rejects(() => failing.api.coachChat({ token: 'tok-active', message: 'hi' }), e => e.status === 502);
  assert.equal(failing.db['cg:cadence:coach:use']['2026-11-04:active@example.com'], '0');
});

test('runner: active+connected customers sync, get a note and a history file; frozen and unconnected are skipped', async () => {
  const { api, calls } = make();
  const out = await api.runDaily();
  assert.equal(out.customers, 3);
  assert.equal(out.updated, 1);
  assert.equal(out.skipped, 2);
  assert.equal(out.failed, 0);
  assert.deepEqual(calls.sync, [{ athlete: 'i111', days: 14 }]);
  assert.deepEqual(calls.note, ['i111']);
  assert.deepEqual(calls.wrote, [{ slug: 'active-rider', days: 2 }]);
  const bySlug = Object.fromEntries(out.results.map(r => [r.slug, r]));
  assert.equal(bySlug['frozen-rider'].skipped, 'status:frozen');
  assert.equal(bySlug['new-rider'].skipped, 'no-athlete');
});

test('runner: one customer failing (sync or note) never stops the others', async () => {
  const people = [
    { email: 'a@example.com', slug: 'a-rider', status: 'active', athleteId: 'i1' },
    { email: 'b@example.com', slug: 'b-rider', status: 'active', athleteId: 'i2' },
    { email: 'c@example.com', slug: 'c-rider', status: 'active', athleteId: 'i3' },
  ];
  const { api, calls } = make({
    customers: { byToken: async () => null, list: async () => people, get: async () => null },
    daily: {
      history: async () => DAYS,
      sync: async ({ athlete }) => { if (athlete === 'i1') throw new Error('Intervals.icu answered 500'); return { athlete }; },
    },
    note: { generateForAthlete: async ({ athlete }) => { if (athlete === 'i2') throw new Error('no note today'); return {}; } },
  });
  const out = await api.runDaily();
  assert.equal(out.updated, 2);          // b (note failed, still updated) and c
  assert.equal(out.failed, 1);           // a
  const bySlug = Object.fromEntries(out.results.map(r => [r.slug, r]));
  assert.match(bySlug['a-rider'].error, /500/);
  assert.equal(bySlug['b-rider'].ok, true);
  assert.match(bySlug['b-rider'].noteError, /no note today/);
  assert.equal(bySlug['c-rider'].ok, true);
  assert.deepEqual(calls.wrote.map(w => w.slug), ['b-rider', 'c-rider']);
});

test('runner route is staff-only', async () => {
  const { api } = make();
  await assert.rejects(() => api.routes['POST /api/cadence/run']({}, {}), e => e.status === 401);
  const out = await api.routes['POST /api/cadence/run']({ staff: true }, {});
  assert.equal(out.updated, 1);
});

test('history file: the default writer writes { days } under <dir>/<slug>/data and refuses a bad slug', async () => {
  const written = [];
  const fsImpl = {
    mkdir: async (dir, opts) => { written.push(['mkdir', dir, opts]); },
    writeFile: async (file, body) => { written.push(['writeFile', file, body]); },
  };
  const { api } = make({ writeHistoryFile: null, fsImpl, env: { CADENCE_DASHBOARD_DIR: '/dashboards' } });
  const out = await api.runDaily();
  assert.equal(out.updated, 1);
  const w = written.find(x => x[0] === 'writeFile');
  assert.equal(w[1], '/dashboards/active-rider/data/history.json');
  assert.equal(JSON.parse(w[2]).days.length, 2);

  const bad = make({
    writeHistoryFile: null, fsImpl, env: { CADENCE_DASHBOARD_DIR: '/dashboards' },
    customers: { byToken: async () => null, get: async () => null,
      list: async () => [{ email: 'x@example.com', slug: '../escape', status: 'active', athleteId: 'i9' }] },
  });
  const badOut = await bad.api.runDaily();
  assert.equal(badOut.failed, 1);
  assert.match(badOut.results[0].error, /bad dashboard slug/);
});
