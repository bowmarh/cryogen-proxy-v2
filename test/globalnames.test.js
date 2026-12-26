'use strict';
// js/staff.js is loaded after app.js for staff, so a function with the same name in both silently replaces the original (this once emptied the Social Rides page for staff).
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
// app.js keeps one-line stubs (function x(...a){ return staffReady()... }) that staff.js intentionally replaces.
const names = f => new Set([...fs.readFileSync(path.join(__dirname, '..', 'public', 'js', f), 'utf8').matchAll(/^(?:async )?function (\w+)/gm)].map(m => m[1]));
test('staff.js does not redefine any top-level function of app.js', () => {
  const stub = new Set([...fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8').matchAll(/^function (\w+)\(\.\.\.a\)\{ return staffReady/gm)].map(m => m[1]));
  const app = names('app.js'), clash = [...names('staff.js')].filter(n => app.has(n) && !stub.has(n));
  assert.deepEqual(clash, []);
});
