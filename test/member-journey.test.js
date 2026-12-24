'use strict';
// The whole new-member path, hop by hop: signs up on cryogen.team (a members record appears) -> WordPress pings the app -> they open the app
// from the website (single sign-on) -> they are an associate with the right name -> staff approve -> they are full, in WordPress too ->
// they show up in onboarding. Each hop is also checked when things go wrong (stale cache, ping lost, bad IDs, left and returned).
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const h = require('./helpers');

h.setEnv({ WP_SYNC_SECRET: 'sync-secret' });
let app, world, admin;
before(async () => { world = h.createWorld(); app = await h.startApp(world); admin = await app.login('admin'); });
after(() => app.close());
beforeEach(() => { world.members = world.members.filter(m => !String(m.zwift_id).startsWith('88')); world.db = {}; world.patches.length = 0; world.discord.length = 0; });

const ping = body => app.call('POST', '/api/wp/members-changed', { body, headers: { 'Content-Type': 'application/json', 'X-Cryogen-Signature': crypto.createHmac('sha256', 'sync-secret').update(JSON.stringify(body)).digest('hex') } });
const now = () => Math.floor(Date.now() / 1000);
const signup = (zwid, name, extra = {}) => { world.members.push({ id: 9000 + Number(zwid) % 1000, zwift_id: String(zwid), name, status: 'active', tier: 'half', offboard_discord: '0', offboard_fb: '0', offboard_zp: '0', ...extra }); };
const sso = async (zwid, name) => { const r = await app.get(`/api/auth/wp?t=${h.ssoToken({ zwid, name })}`); const m = /#sso=(.+)$/.exec(r.location || ''); return { token: m && m[1], error: decodeURIComponent((/#sso_error=(.+)$/.exec(r.location || '') || [])[1] || '') }; };

test('sign up on the website, ping, open the app: an associate with the name they gave, and WordPress is told nothing it did not ask for', async () => {
  signup('8800101', 'Journey Jo');
  assert.equal((await ping({ event: 'member_updated', zwift_id: '8800101', ts: now() })).status, 200);
  const r = await sso('8800101', 'Journey Jo');
  assert.ok(r.token, r.error);
  const me = (await app.get('/api/me', { token: r.token })).body;
  assert.deepEqual([me.zwid, me.name, me.associate, me.tier, me.status], ['8800101', 'Journey Jo', true, 'associate', 'active']);
  assert.equal(world.patches.length, 0, 'signing in never writes to WordPress');
});

test('the ping is lost AND the roster copy is old: signing in straight after sign-up still works (fresh look before calling anyone an outsider)', async () => {
  await app.get('/api/roster');                       // the app now holds a copy without the new member
  signup('8800102', 'No Ping Pat');                   // ...and nobody pinged it
  const r = await sso('8800102', 'No Ping Pat');
  assert.ok(r.token, 'got in: ' + r.error);
  const me = (await app.get('/api/me', { token: r.token })).body;
  assert.equal(me.name, 'No Ping Pat'); assert.equal(me.associate, true);
});

test('someone WordPress has not recorded yet still gets in as an associate when WordPress supplied a name; with no name anywhere they get a clear message', async () => {
  const named = await sso('8800103', 'Brand New Bea');
  assert.ok(named.token, named.error);
  assert.equal((await app.get('/api/me', { token: named.token })).body.associate, true);
  const unnamed = await sso('8800104', '');
  assert.equal(unnamed.token, null);
  assert.match(unnamed.error, /not in the club roster yet.*moderator/i);
});

test('a Zwift ID that is not a number can never be a sign-in', async () => {
  for (const bad of ['John Smith', 'me@example.com', '12ab', '']) {
    const r = await app.get(`/api/auth/wp?t=${h.ssoToken({ zwid: bad, name: 'X' })}`);
    assert.match(decodeURIComponent(r.location), /sso_error=.*not valid/i, `refused: ${JSON.stringify(bad)}`);
  }
});

test('staff approve: full at once, and the tier is saved in WordPress as full', async () => {
  signup('8800105', 'Approve Ann');
  await ping({ event: 'member_updated', ts: now() });
  const { token } = await sso('8800105', 'Approve Ann');
  assert.equal((await app.get('/api/cover', { token })).status, 403, 'an associate is held back from full-member pages');
  const ap = await app.post('/api/assoc/approve', { zwid: '8800105' }, { token: admin });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.notEqual((await app.get('/api/cover', { token })).status, 403, 'unlocked in the same session');
  assert.ok(world.patches.some(p => p.body && p.body.tier === 'full'), 'WordPress was told: ' + JSON.stringify(world.patches));
  const again = await sso('8800105', 'Approve Ann');
  assert.equal((await app.get('/api/me', { token: again.token })).body.associate, false, 'and stays full at the next sign-in');
});

test('a member who left cannot get in; if they come back (status active again) the next ping lets them in', async () => {
  signup('8800106', 'Boomerang Bo', { status: 'left' });
  await ping({ event: 'member_updated', ts: now() });
  assert.match((await sso('8800106', 'Boomerang Bo')).error, /no longer active/i);
  world.members.find(m => m.zwift_id === '8800106').status = 'active';
  await ping({ event: 'member_updated', ts: now() });
  assert.ok((await sso('8800106', 'Boomerang Bo')).token);
});

test('the new member appears in staff onboarding (not before the first scan, never twice) and the sign-in link works only once', async () => {
  const before = (await app.get('/api/onboarding', { token: admin })).body;       // first run seeds everyone already here
  assert.equal(before.members.length, 0);
  signup('8800107', 'Onboard Ollie');
  await ping({ event: 'member_updated', ts: now() });
  const list = (await app.get('/api/onboarding', { token: admin })).body.members;
  assert.deepEqual(list.map(m => [m.zwid, m.name, m.days, m.complete]), [['8800107', 'Onboard Ollie', 0, false]]);
  assert.equal((await app.get('/api/onboarding', { token: admin })).body.members.length, 1, 'a second scan does not add a duplicate');
  const t = h.ssoToken({ zwid: '8800107', name: 'Onboard Ollie' });
  assert.match((await app.get(`/api/auth/wp?t=${t}`)).location, /#sso=/);
  assert.match(decodeURIComponent((await app.get(`/api/auth/wp?t=${t}`)).location), /already used/);
});

test('pings cannot be forged or replayed, and a burst of valid ones is harmless', async () => {
  const body = { event: 'member_updated', ts: now() };
  assert.equal((await app.call('POST', '/api/wp/members-changed', { body, headers: { 'Content-Type': 'application/json', 'X-Cryogen-Signature': 'f'.repeat(64) } })).status, 401);
  assert.equal((await ping({ event: 'member_updated', ts: now() - 3600 })).status, 401);
  const burst = await Promise.all(Array.from({ length: 10 }, () => ping({ event: 'member_updated', ts: now() })));
  assert.ok(burst.every(r => r.status === 200));
});
