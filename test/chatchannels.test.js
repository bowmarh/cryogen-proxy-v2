'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const create = require('../lib/chatchannels');
function rig() {
  const db = {}, calls = [];
  const redis = async c => c.map(([k, a, b]) => k === 'GET' ? (db[a] ?? null) : (db[a] = b, 'OK'));
  const fetchImpl = async (url, o) => { calls.push([url, JSON.parse(o.body)]); return { ok: !/fail/.test(process.env.SLACK_WEBHOOK_URL || '') || !/hooks\.slack/.test(url) }; };
  const c = create({ redis, HttpError: Error, requireRole: (r, ok) => { if (!ok.includes(r.role)) throw new Error('no'); }, roleFromRequest: r => r.role, fetchImpl });
  return { c, calls, admin: { role: 'admin' }, mod: { role: 'mod' } };
}
test('nothing is sent until the channel is set up AND the kind is switched on; each goes only where it is on', async () => {
  const r = rig(); delete process.env.SLACK_WEBHOOK_URL; delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_CHAT_ID;
  assert.equal(await r.c.send('callouts', 'x'), false);
  process.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.com/services/T/B/X'; process.env.TELEGRAM_BOT_TOKEN = 'tok'; process.env.TELEGRAM_CHAT_ID = '1';
  assert.equal(await r.c.send('callouts', 'x'), false, 'set up but switched off');
  await r.c.routes['POST /api/chat-channels/settings'](r.admin, { channel: 'slack', topic: 'callouts', on: true });
  assert.equal(await r.c.send('callouts', '**Cover** needed'), true);
  assert.equal(r.calls.length, 1); assert.match(r.calls[0][0], /hooks\.slack\.com/); assert.equal(r.calls[0][1].text, '*Cover* needed');
  assert.equal(await r.c.send('staff', 'y'), false, 'a different kind stays off');
  await r.c.routes['POST /api/chat-channels/settings'](r.admin, { channel: 'telegram', topic: 'staff', on: true });
  assert.equal(await r.c.send('staff', 'z'), true); assert.match(r.calls[1][0], /api\.telegram\.org\/bottok\/sendMessage/);
  const v = await r.c.routes['GET /api/chat-channels'](r.mod); assert.equal(v.canChange, false); assert.equal(v.channels.find(x => x.id === 'slack').last.ok, true);
  await assert.rejects(() => r.c.routes['POST /api/chat-channels/settings'](r.mod, { channel: 'slack', topic: 'staff', on: true }));
  await assert.rejects(() => r.c.routes['POST /api/chat-channels/settings'](r.admin, { channel: 'fax', topic: 'staff', on: true }));
  delete process.env.SLACK_WEBHOOK_URL; delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_CHAT_ID;
});
test('a failing channel never throws and is recorded', async () => {
  const r = rig(); process.env.SLACK_WEBHOOK_URL = 'https://hooks.slack.com/services/fail';
  await r.c.routes['POST /api/chat-channels/settings'](r.admin, { channel: 'slack', topic: 'callouts', on: true });
  assert.equal(await r.c.send('callouts', 'x'), false);
  assert.equal((await r.c.routes['GET /api/chat-channels'](r.admin)).channels[0].last.ok, false);
  delete process.env.SLACK_WEBHOOK_URL;
});
