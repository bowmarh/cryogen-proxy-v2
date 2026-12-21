'use strict';
const test = require('node:test'), assert = require('node:assert');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

// The Ladder date fields are typed dd/mm/yyyy whatever the device locale: pull the two pure helpers
// out of the front end and check them directly.
const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
const grab = name => {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists in app.js`);
  return src.slice(start, src.indexOf('\n}', start) + 2);
};
const ctx = {};
vm.runInNewContext(`${grab('isoToUk')}\n${grab('ukDateToIso')}`, ctx);

test('UK dates parse day-first and round-trip', () => {
  assert.equal(ctx.ukDateToIso('05/01/2027'), '2027-01-05');   // 5 Jan, never 1 May
  assert.equal(ctx.ukDateToIso('5/1/2027'), '2027-01-05');
  assert.equal(ctx.ukDateToIso('31/12/2026'), '2026-12-31');
  assert.equal(ctx.ukDateToIso(''), '');
  assert.equal(ctx.isoToUk('2027-01-05'), '05/01/2027');
  assert.equal(ctx.isoToUk(''), '');
});

test('impossible UK dates are rejected, not rolled over', () => {
  assert.equal(ctx.ukDateToIso('31/02/2027'), null);
  assert.equal(ctx.ukDateToIso('01/13/2027'), null);   // a US-style entry cannot sneak through
  assert.equal(ctx.ukDateToIso('next Tuesday'), null);
});
