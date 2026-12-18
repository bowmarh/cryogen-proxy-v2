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
test('a failing run is logged and not retried in the same slot', async () => {
  const errs = []; let n = 0;
  const st = create({ run: async () => { n++; throw new Error('boom'); }, now: () => at('2026-12-18T08:00:00Z'), log: { error: m => errs.push(m) } });
  await st.check(); await st.check();
  assert.equal(n, 1); assert.equal(errs.length, 1);
});
