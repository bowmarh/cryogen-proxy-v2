'use strict';
const test = require('node:test'), assert = require('node:assert');
const createAppOpen = require('../lib/appopen');
const A = createAppOpen({ redis: async () => [], requireRole: () => {}, members: async () => [] });
test('lists only active members who have not opened the app, newest first', () => {
  const ms = [{ zwid: '1', name: 'Ann', status: 'active', joined: '2026-12-01T10:00:00' }, { zwid: '2', name: 'Bob', status: 'active', joined: '2026-12-20T10:00:00' },
    { zwid: '3', name: 'Cat', status: 'left', joined: '2026-12-10T10:00:00' }, { zwid: '4', name: 'Dan', status: 'active', joined: '2026-12-22T10:00:00' }];
  const rows = A.listPure(ms, { 1: '2026-12-02T00:00:00Z' }, '2026-12-15T00:00:00Z');
  assert.deepStrictEqual(rows.map(r => r.name), ['Dan', 'Bob']);
});
test('flags riders who joined before tracking began', () => {
  const rows = A.listPure([{ zwid: '9', name: 'Old', status: 'active', joined: '2026-01-01T00:00:00' }, { zwid: '8', name: 'New', status: 'active', joined: '2026-12-20T00:00:00' }], {}, '2026-12-15T00:00:00Z');
  assert.strictEqual(rows.find(r => r.name === 'Old').beforeTracking, true);
  assert.strictEqual(rows.find(r => r.name === 'New').beforeTracking, false);
});
test('handles empty and malformed input', () => { assert.deepStrictEqual(A.listPure(null, null, null), []); assert.deepStrictEqual(A.listPure([null, {}], {}, null), []); });
test('note never throws when redis fails', async () => { const B = createAppOpen({ redis: async () => { throw new Error('down'); }, requireRole: () => {}, members: async () => [] }); await B.note('1'); });
test('staff route needs a staff role', async () => {
  const B = createAppOpen({ redis: async () => [[], null], requireRole: () => { throw new Error('no'); }, members: async () => [] });
  await assert.rejects(() => B.routes['GET /api/staff/never-opened']({}));
});
