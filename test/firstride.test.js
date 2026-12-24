'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const createFirstRide = require('../lib/firstride'), { due } = createFirstRide;
const state = { rides: [{ id: 'a', title: 'Old', date: '2026-12-01' }, { id: 'b', title: 'Saturday Social', date: '2026-12-26', time: '13:00' }], rsvps: { b: [{ name: 'Cy Rider', zwid: '3' }] } };
const members = [{ zwid: '1', name: 'Ann Lee', days: 7 }, { zwid: '2', name: 'Bo Ray', days: 2 }, { zwid: '3', name: 'Cy Rider', days: 8 }, { zwid: '4', name: 'Di Ford', days: 9 }, { zwid: '5', name: 'Ed Old', days: 40 }];
test('due: a week in, no sign-up, never ridden; names the next ride', () => {
  const out = due(members, state, new Set(['di ford']), '2026-12-24');
  assert.deepEqual(out.map(d => d.zwid), ['1']); assert.equal(out[0].ride.title, 'Saturday Social');
});
test('due: nothing when there is no upcoming ride', () => assert.deepEqual(due(members, { rides: [], rsvps: {} }, new Set(), '2026-12-24'), []));
test('runSchedule: one message each, keyed so it is never repeated; unknown history sends nothing', async () => {
  const sent = [], notify = async (z, text, o) => { sent.push([z, o.key, o.kind]); return true; };
  const fr = createFirstRide({ scan: async () => members, loadState: async () => state, rodeEver: async () => [], notify, siteUrl: 'https://club' });
  assert.deepEqual(await fr.runSchedule(Date.parse('2026-12-24T10:00:00Z')), ['firstride-1', 'firstride-4']);
  assert.deepEqual(sent[0], ['1', 'firstride:1', 'rides']);
  const bad = createFirstRide({ scan: async () => members, loadState: async () => state, rodeEver: async () => { throw new Error('x'); }, notify, siteUrl: '' });
  assert.deepEqual(await bad.runSchedule(Date.parse('2026-12-24T10:00:00Z')), []);
});
