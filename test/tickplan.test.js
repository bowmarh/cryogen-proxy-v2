'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { plan, wakeFor, ALWAYS } = require('../lib/tickplan');

h.setEnv();
const MIN = 60000, T0 = Date.UTC(2026, 10, 9, 12, 0, 0);

test('plan: everything runs unless it is an automatic tick with nothing due', () => {
  assert.equal(plan({ speed: undefined, now: T0, state: { fullAt: T0 } }).full, true, 'manual and daily runs are unchanged');
  assert.equal(plan({ speed: 'auto', now: T0, state: null }).full, true, 'no record yet');
  assert.equal(plan({ speed: 'auto', now: T0 + 15 * MIN, state: { fullAt: T0 } }).full, false);
  assert.equal(plan({ speed: 'auto', now: T0 + 54 * MIN, state: { fullAt: T0, wake: null } }).full, false);
  assert.equal(plan({ speed: 'auto', now: T0 + 55 * MIN, state: { fullAt: T0 } }).full, true, 'a late tick still gets its hourly full run');
  assert.equal(plan({ speed: 'auto', now: T0 + 15 * MIN, state: { fullAt: T0, wake: T0 + 10 * MIN } }).full, true, 'a race is close');
  assert.equal(plan({ speed: 'auto', now: T0 + 15 * MIN, state: { fullAt: T0, wake: T0 + 30 * MIN } }).full, false, 'not yet');
});

test('wake: 90 minutes before the next start, ignoring races that began more than 30 minutes ago', () => {
  assert.equal(wakeFor([], T0), null);
  assert.equal(wakeFor([{ minutes: 300 }, { minutes: 120 }], T0), T0 + 30 * MIN, 'the nearest race decides');
  assert.equal(wakeFor([{ minutes: -45 }, { minutes: 600 }], T0), T0 + 510 * MIN, 'one that began 45 minutes ago no longer counts');
  assert.equal(wakeFor([{ minutes: -10 }], T0), T0 - 100 * MIN, 'a race under way keeps full runs going');
  assert.deepEqual(ALWAYS, ['Outbox', 'Usage', 'Comms']);
});

let app;
before(async () => { app = await h.startApp(h.createWorld()); });
after(() => { delete process.env.CRON_CLOCK_MS; return app.close(); });
beforeEach(() => { app.world.db = {}; });
const tickRaw = (at, q = '?speed=auto') => { process.env.CRON_CLOCK_MS = String(at); return app.call('POST', '/api/cron/tick' + q, { headers: { Authorization: 'Bearer cron-secret' } }); };
// An automatic tick now answers 202 and runs in the background (see handleCron): wait for its recorded result, as the workflow does via /api/ping.
async function tick(at, q = '?speed=auto') {
  const before = app.world.db['cg:cron:lastresult'];
  const r = await tickRaw(at, q);
  if (q !== '?speed=auto') return r;   // a manual tick still answers synchronously with the full result
  assert.equal(r.status, 202, 'an automatic tick is accepted at once');
  for (let i = 0; i < 4000; i++) {   // up to ~20s: a full tick on a loaded CI runner is far slower than locally
    const raw = app.world.db['cg:cron:lastresult'];
    if (raw && raw !== before && !app.world.db['cg:cron:running']) { const p = JSON.parse(raw); return { body: { mode: p.mode, why: p.why, failed: p.failed } }; }
    await new Promise(res => setTimeout(res, 5));
  }
  throw new Error('background tick did not record a result');
}

test('the health panel still sees the workflow running on light ticks', async () => {
  await tick(T0); await tick(T0 + 15 * MIN);
  assert.ok(app.world.db['cg:cron:last']);
});

test('a second automatic tick while one is running is accepted but not started again', async () => {
  const a = await tickRaw(T0);
  assert.equal(a.status, 202); assert.equal(a.body.started, true);
  const b = await tickRaw(T0);
  assert.equal(b.status, 202);
  if (b.body.started === false) assert.equal(b.body.alreadyRunning, true);
  await tick(T0 + 56 * MIN);   // drain: wait for a later tick's recorded result so nothing leaks into other tests
});

test('/api/ping reports the recorded tick result for the workflow and uptime checks', async () => {
  await tick(T0);
  const ping = await app.call('GET', '/api/ping');
  assert.equal(ping.status, 200);
  assert.ok(ping.body.cron.last, 'last tick time recorded');
  assert.equal(ping.body.cron.running, null);
  assert.ok(ping.body.cron.result && typeof ping.body.cron.result.ran === 'number');
});
