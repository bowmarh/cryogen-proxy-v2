'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const createWhatsApp = require('../lib/whatsapp');

function rig(role = 'admin') {
  const db = {}, sent = [];
  const redis = async cmds => cmds.map(([c, k, v]) => (c === 'GET' ? (db[k] === undefined ? null : db[k]) : c === 'SET' ? (db[k] = v, 'OK') : null));
  const wa = createWhatsApp({ redis, HttpError: Error, requireRole(req, roles) { if (!roles.includes(req.role)) throw new Error('no'); }, roleFromRequest: r => r.role, fetchImpl: async (u, o) => { sent.push([u, o]); return { ok: !rig.fail, status: rig.fail ? 500 : 200 }; } });
  return { wa, sent, req: { role } };
}
test('off by default; nothing is sent until the relay address is set and the topic is on', async () => {
  const r = rig(); delete process.env.WHATSAPP_RELAY_URL;
  assert.equal(await r.wa.send('callouts', 'hi'), false);
  process.env.WHATSAPP_RELAY_URL = 'https://relay.example/hook';
  assert.equal(await r.wa.send('callouts', 'hi'), false, 'topic still off');
  await r.wa.routes['POST /api/whatsapp/settings'](r.req, { topic: 'callouts', on: true });
  assert.equal(await r.wa.send('callouts', 'hi'), true);
  assert.equal(await r.wa.send('studio', 'x'), false, 'other topic still off');
  const body = JSON.parse(r.sent[0][1].body); assert.deepEqual([body.source, body.topic, body.text], ['cryogen-club', 'callouts', 'hi']);
  delete process.env.WHATSAPP_RELAY_URL;
});
test('a failing relay never throws and is shown in the view; only admins change switches', async () => {
  const r = rig(); process.env.WHATSAPP_RELAY_URL = 'https://relay.example/hook'; process.env.WHATSAPP_RELAY_SECRET = 's';
  await r.wa.routes['POST /api/whatsapp/settings'](r.req, { topic: 'studio', on: true });
  rig.fail = true; assert.equal(await r.wa.send('studio', 'x'), false); rig.fail = false;
  const v = await r.wa.routes['GET /api/whatsapp'](r.req); assert.equal(v.last.ok, false); assert.equal(v.relay, true);
  assert.equal(r.sent[0][1].headers['X-Relay-Secret'], 's');
  await assert.rejects(() => r.wa.routes['POST /api/whatsapp/settings']({ role: 'mod' }, { topic: 'studio', on: false }));
  delete process.env.WHATSAPP_RELAY_URL; delete process.env.WHATSAPP_RELAY_SECRET;
});
