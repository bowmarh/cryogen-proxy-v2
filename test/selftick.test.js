'use strict';
const test = require('node:test'), assert = require('node:assert');
const create = require('../lib/selftick');
const at = s => Date.parse(s);
test('runs once per 07:00 / 19:00 UTC slot, catches up late, never before the first slot', async () => {
  let t = at('2026-12-18T05:00:00Z'), n = 0;
  const st = create({ run: async () => { n++; }, now: () => t });
  assert.equal(await st.check(), false);
  t = at('2026-12-18T07:02:00Z'); assert.equal(await st.check(), true); assert.equal(await st.check(), false);
  t = at('2026-12-18T12:00:00Z'); assert.equal(await st.check(), false);
  t = at('2026-12-18T20:30:00Z'); assert.equal(await st.check(), true);
  t = at('2026-12-19T00:10:00Z'); assert.equal(await st.check(), false);   // the new day has no slot until 07:00
  assert.equal(n, 2);
});
test('a failing run is retried within the same slot after the retry gap, then given up on', async () => {
  const errs = []; let n = 0, t = at('2026-12-18T08:00:00Z');
  const st = create({ run: async () => { n++; throw new Error('boom'); }, now: () => t, log: { error: m => errs.push(m) }, retryMs: 5 * 60000, maxAttempts: 3 });
  assert.equal(await st.check(), false); assert.equal(n, 1);
  assert.equal(await st.check(), false); assert.equal(n, 1, 'no immediate retry: the retry gap has not passed');
  t += 5 * 60000; assert.equal(await st.check(), false); assert.equal(n, 2, 'retried once the gap passed');
  t += 5 * 60000; assert.equal(await st.check(), false); assert.equal(n, 3, 'third and final attempt');
  t += 5 * 60000; assert.equal(await st.check(), false); assert.equal(n, 3, 'given up for this slot after maxAttempts');
  assert.ok(errs.length >= 3);
});
test('a run that fails once then succeeds completes the slot and is not run again', async () => {
  let n = 0, t = at('2026-12-18T08:00:00Z');
  const st = create({ run: async () => { n++; if (n === 1) throw new Error('boom'); }, now: () => t, log: { error: () => {} }, retryMs: 60000 });
  assert.equal(await st.check(), false);
  t += 60000; assert.equal(await st.check(), true); assert.equal(n, 2);
  t += 60000; assert.equal(await st.check(), false); assert.equal(n, 2, 'a completed slot does not run again');
});
