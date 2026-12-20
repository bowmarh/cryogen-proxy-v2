'use strict';
// Smoke alert de-duplication: one alert per hour for the same failing checks, not one per workflow retry.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const smokeAlert = require('../lib/smokealert');

const fail = (...names) => names.map(name => ({ name, ok: false, detail: 'x' }));
const t0 = Date.parse('2026-12-20T21:42:00Z');

test('first failure alerts; retries and redeploys inside the hour do not', () => {
  const checks = fail('Systems');
  assert.equal(smokeAlert.shouldAlert(null, checks, t0), true);
  const last = { sig: smokeAlert.signature(checks), at: t0 };
  assert.equal(smokeAlert.shouldAlert(last, checks, t0 + 20000), false);
  assert.equal(smokeAlert.shouldAlert(last, checks, t0 + 13 * 60000), false);
  assert.equal(smokeAlert.shouldAlert(last, checks, t0 + smokeAlert.WINDOW_MS), true);
});

test('a different set of failing checks alerts straight away; all-pass never alerts', () => {
  const last = { sig: smokeAlert.signature(fail('Systems')), at: t0 };
  assert.equal(smokeAlert.shouldAlert(last, fail('Systems', 'Storage'), t0 + 60000), true);
  assert.equal(smokeAlert.shouldAlert(last, [{ name: 'Systems', ok: true }], t0 + 60000), false);
  assert.equal(smokeAlert.signature(fail('Storage', 'Systems')), 'Storage|Systems');
});
