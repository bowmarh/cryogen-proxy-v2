'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const h = require('./helpers');

const FULL = '900000000000000001', ASSOC = '900000000000000002', OTHER = '900000000000000099';
const D = n => `70000000000000000${n}`;
h.setEnv({ DISCORD_BOT_TOKEN: 'bot-token', DISCORD_GUILD_ID: '800000000000000000', DISCORD_ROLE_FULL: FULL, DISCORD_ROLE_ASSOCIATE: ASSOC, WP_SYNC_SECRET: 'sync-secret' });
let app, world, admin;
before(async () => { world = h.createWorld(); app = await h.startApp(world); admin = await app.login('admin'); });
after(() => app.close());
beforeEach(() => {
  // 1000: active full, has only the Associate role -> +Full -Associate. 1002: active, set below. 1001: left, still has Full -> -Full.
  world.members = [
    { id: 1, zwift_id: '1000', name: 'Rick DB', status: 'active', tier: 'full' },
    { id: 2, zwift_id: '1001', name: 'Rider One', status: 'left', tier: 'full' },
    { id: 4, zwift_id: '1002', name: 'Rider Two', status: 'active', tier: 'half' },
    { id: 6, zwift_id: '1003', name: 'Unverified', status: 'active', tier: 'full' },
  ];
  world.guildMembers = [
    { user: { id: D(1) }, roles: [ASSOC, OTHER] },
    { user: { id: D(2) }, roles: [FULL] },
    { user: { id: D(3) }, roles: [ASSOC] },          // already right: no change
    { user: { id: D(4) }, roles: [] },
  ];
  world.roleCalls = []; world.roleDenied = false;
  app.world.db['cg:comms:discord'] = {
    1000: JSON.stringify({ id: D(1), verified: true, dm: true }),
    1001: JSON.stringify({ id: D(2), verified: true, dm: true }),
    1002: JSON.stringify({ id: D(3), verified: true, dm: true }),
    1003: JSON.stringify({ id: D(4), verified: false, dm: true }),   // not verified: never touched
  };
  delete app.world.db['cg:droles:settings'];
});

test('the preview lists exactly the role changes the membership levels need, and touches no other role or unverified account', async () => {
  const r = await app.get('/api/discord/roles', { token: await app.login('mod') });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const by = Object.fromEntries(r.body.changes.map(c => [c.zwid, c.summary]));
  assert.deepEqual(by, { 1000: '+Full −Associate', 1001: '−Full' });
  assert.equal(world.roleCalls.length, 0, 'a preview changes nothing');
});

test('an administrator applies the changes; other roles stay; a moderator cannot apply', async () => {
  assert.equal((await app.post('/api/discord/roles/apply', {}, { token: await app.login('mod') })).status, 403);
  const r = await app.post('/api/discord/roles/apply', {}, { token: admin });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.done, 2);
  assert.deepEqual(world.guildMembers[0].roles.sort(), [FULL, OTHER].sort(), 'the unrelated role is kept');
  assert.deepEqual(world.guildMembers[1].roles, []);
  assert.equal((await app.get('/api/discord/roles', { token: admin })).body.changes.length, 0, 'nothing left to do');
});

test('a tier change reported by cryogen.team updates the roles straight away when automatic sync is on', async () => {
  assert.equal((await app.post('/api/discord/roles/settings', { auto: true }, { token: admin })).status, 200);
  world.members[2].tier = 'full';   // Rider Two upgraded on cryogen.team
  const body = { event: 'member_updated', ts: Math.floor(Date.now() / 1000) };
  const ping = await app.call('POST', '/api/wp/members-changed', { body, headers: { 'Content-Type': 'application/json', 'X-Cryogen-Signature': crypto.createHmac('sha256', 'sync-secret').update(JSON.stringify(body)).digest('hex') } });
  assert.equal(ping.status, 200, JSON.stringify(ping.body));
  assert.deepEqual(world.guildMembers[2].roles, [FULL]);
});

test('when the bot lacks permission, staff are told how to fix it', async () => {
  world.roleDenied = true;
  const r = await app.post('/api/discord/roles/apply', {}, { token: admin });
  assert.equal(r.body.done, 0); assert.match(r.body.failed[0].error, /Manage Roles/);
});

// The member list is fetched through fetchRoster, which caches its result: a members-changed
// ping clears that cache so the next preview asks cryogen.team again.
async function pingMembersChanged() {
  const body = { event: 'member_updated', ts: Math.floor(Date.now() / 1000) };
  const ping = await app.call('POST', '/api/wp/members-changed', { body, headers: { 'Content-Type': 'application/json', 'X-Cryogen-Signature': crypto.createHmac('sha256', 'sync-secret').update(JSON.stringify(body)).digest('hex') } });
  assert.equal(ping.status, 200, JSON.stringify(ping.body));
}

test('when the member list fetch fails once, it is tried again a second later and the preview still works', async () => {
  await pingMembersChanged();
  world.membersFail = 1;
  const before = world.memberRequests.length;
  const r = await app.get('/api/discord/roles', { token: await app.login('mod') });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const by = Object.fromEntries(r.body.changes.map(c => [c.zwid, c.summary]));
  assert.deepEqual(by, { 1000: '+Full −Associate', 1001: '−Full' });
  assert.equal(world.memberRequests.length - before, 2, 'first attempt plus one retry');
  world.membersFail = 0;
});

test('when the member list answers 401, staff are told the bot token is wrong', async () => {
  await pingMembersChanged();
  world.guildUnauthorised = true;
  const r = await app.get('/api/discord/roles', { token: admin });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.match(r.body.error, /bot token is wrong or was reset/);
  world.guildUnauthorised = false;
});

test('a bot token pasted with surrounding whitespace is sent trimmed', async () => {
  await pingMembersChanged();
  process.env.DISCORD_BOT_TOKEN = ' bot-token \n';
  world.guildAuthHeaders = [];
  const r = await app.get('/api/discord/roles', { token: admin });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(world.guildAuthHeaders, ['Bot bot-token']);
  process.env.DISCORD_BOT_TOKEN = 'bot-token';
});

test('a failed member list is only cached briefly, so the next run retries the source soon', async () => {
  await pingMembersChanged();
  world.membersFail = 99; // every members fetch fails
  const mod = await app.login('mod');
  const before = world.memberRequests.length;
  assert.equal((await app.get('/api/discord/roles', { token: mod })).status, 503);
  assert.equal(world.memberRequests.length - before, 2, 'the first attempt plus one retry, then it gives up');
  // A second call right away still serves the cached failure instead of asking again.
  assert.equal((await app.get('/api/discord/roles', { token: mod })).status, 503);
  assert.equal(world.memberRequests.length - before, 2);
  // Once the brief cache has expired the source is tried again — not five minutes later.
  world.membersFail = 0;
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 31000;
    const r = await app.get('/api/discord/roles', { token: mod });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(world.memberRequests.length - before, 3, 'one fresh fetch after the brief cache expired');
  } finally { Date.now = realNow; }
  world.membersFail = 0;
});

test('status() reports set-up and last run for the cryogen.team Launch board without names or tokens', async () => {
  const createDiscordRoles = require('../lib/discordroles');
  const db = {};
  const redis = async cmds => cmds.map(([c, k, v]) => { if (c === 'GET') return db[k] === undefined ? null : db[k]; if (c === 'SET') { db[k] = v; return 'OK'; } return null; });
  const mk = () => createDiscordRoles({ redis, HttpError: class extends Error {}, requireRole: () => {}, fetchRoster: async () => ({}), uniqueMembers: x => x, normTier: x => x, comms: {} });
  const saved = {}; for (const k of ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID', 'DISCORD_ROLE_FULL', 'DISCORD_ROLE_ASSOCIATE']) { saved[k] = process.env[k]; delete process.env[k]; }
  const none = await mk().status();
  for (const k of Object.keys(saved)) if (saved[k] !== undefined) process.env[k] = saved[k];
  assert.equal(none.configured, false); assert.equal(none.auto, false); assert.equal(none.last, null); assert.ok(none.missing.includes('DISCORD_BOT_TOKEN'));
  db['cg:droles:settings'] = JSON.stringify({ auto: true });
  db['cg:droles:last'] = JSON.stringify({ at: '2026-12-31T10:00:00Z', by: 'auto', done: 3, failed: [{ name: 'Secret', error: 'x' }], left: 0 });
  const s = await mk().status();
  assert.equal(s.auto, true); assert.deepEqual(s.last, { at: '2026-12-31T10:00:00Z', by: 'auto', done: 3, failed: 1, left: 0 });
  assert.equal(JSON.stringify(s).includes('Secret'), false);
});
