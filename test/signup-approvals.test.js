'use strict';
// A new sign-up waiting for approval: the website tells the app, the app posts buttons in the admin channel, a staff tap approves or declines through the website.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const h = require('./helpers');

h.setEnv();
let app, world, privateKey;
before(async () => {
  const kp = crypto.generateKeyPairSync('ed25519');
  privateKey = kp.privateKey; process.env.DISCORD_PUBLIC_KEY = kp.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  process.env.DISCORD_BOT_TOKEN = 'bot'; process.env.DISCORD_ADMIN_CHANNEL_ID = '555'; process.env.WP_SYNC_SECRET = 'sync-secret';
  world = h.createWorld(); app = await h.startApp(world);
});
after(() => { for (const k of ['DISCORD_PUBLIC_KEY', 'DISCORD_BOT_TOKEN', 'DISCORD_ADMIN_CHANNEL_ID', 'WP_SYNC_SECRET']) delete process.env[k]; return app.close(); });
beforeEach(() => { app.world.db = {}; world.channelPosts = []; world.followups = []; world.decisions = []; world.channelFail = false; world.decisionReply = null; world.decisionStatus = 200; });

const push = (over = {}, { secret = 'sync-secret', ts = Math.floor(Date.now() / 1000), sig = null } = {}) => {
  const body = { ts, uid: 77, name: 'Ann Lee', zwift_id: '24650', status: 'awaiting_admin_review', ...over };
  return app.call('POST', '/api/wp/signup-pending', { body, headers: { 'Content-Type': 'application/json', 'X-Cryogen-Signature': sig || crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex') } });
};
const signed = body => {
  const raw = JSON.stringify(body), ts = String(Date.now()), sig = crypto.sign(null, Buffer.from(ts + raw), privateKey).toString('hex');
  return app.call('POST', '/api/discord/interactions', { body, headers: { 'X-Signature-Ed25519': sig, 'X-Signature-Timestamp': ts } });
};
const STAFF = '32', RIDER = '0';
const tap = async (customId, perms = STAFF) => { const r = await signed({ type: 3, application_id: 'app1', token: 'tok1', member: { permissions: perms, nick: 'Rick', user: { id: '9', username: 'rick' } }, data: { custom_id: customId }, message: { content: '🆕 **Ann Lee**', components: [{ type: 1, components: [] }] } }); await new Promise(r => setTimeout(r, 60)); return r; };

test('a signed push posts the sign-up in the admin channel with Full, Associate and Decline buttons', async () => {
  const r = await push();
  assert.deepEqual(r.body, { ok: true, posted: true });
  const post = world.channelPosts[0];
  assert.equal(post.channel, '555');
  assert.match(post.body.content, /Ann Lee/); assert.ok(post.body.content.includes('[Zwift ID 24650](<https://zwiftpower.com/profile.php?z=24650>)')); assert.match(post.body.content, /waiting for approval/);
  assert.deepEqual(post.body.components[0].components.map(c => [c.label, c.custom_id]), [['Full member', 'su|77|full'], ['Associate', 'su|77|assoc'], ['Decline', 'su|77|no']]);
  assert.deepEqual(post.body.allowed_mentions, { parse: [] }, 'a name can never ping anyone');
});

test('the push is checked: bad signature, old request, wrong user id; and it is posted once per person', async () => {
  assert.equal((await push({}, { sig: 'a'.repeat(64) })).status, 401);
  assert.equal((await push({}, { secret: 'other' })).status, 401);
  assert.equal((await push({}, { ts: Math.floor(Date.now() / 1000) - 3600 })).status, 401);
  assert.equal((await push({ uid: 'x' })).body.ok, false);
  assert.equal(world.channelPosts.length, 0);
  await push(); const again = await push();
  assert.equal(world.channelPosts.length, 1); assert.equal(again.body.duplicate, true);
});

test('when Discord cannot be used the website is told so it can send its plain line, and a retry posts later', async () => {
  world.channelFail = true;
  assert.equal((await push()).body.posted, false);
  world.channelFail = false;
  assert.equal((await push()).body.posted, true, 'a failed post does not use up the one-per-person slot');
  delete process.env.DISCORD_ADMIN_CHANNEL_ID;
  assert.equal((await push({ uid: 78 })).body.posted, false, 'no admin channel set');
  process.env.DISCORD_ADMIN_CHANNEL_ID = '555';
});

test('a tap by staff is acknowledged at once, then the website applies it as the person who tapped and the message is edited with the buttons cleared', async () => {
  for (const [id, want] of [['su|77|full', 'full'], ['su|77|assoc', 'assoc'], ['su|77|no', 'decline']]) {
    world.decisions = []; world.followups = []; world.decisionReply = { ok: true, message: `Done ${want}.` };
    const r = await tap(id);
    assert.deepEqual(r.body, { type: 6 }, 'Discord gets its answer inside three seconds');
    assert.deepEqual(world.decisions, [{ uid: '77', body: { decision: want, by: 'Rick' } }]);
    const f = world.followups[0];
    assert.equal(f.edit, true); assert.deepEqual(f.body.components, []); assert.match(f.body.content, new RegExp(`✔ Done ${want}`)); assert.match(f.body.content, /Ann Lee/);
  }
});

test('a tap by someone who cannot manage the server does nothing', async () => {
  const r = await tap('su|77|full', RIDER);
  assert.equal(world.decisions.length, 0); assert.equal(r.body.data.flags, 64); assert.match(r.body.data.content, /Only people who can manage/);
  assert.equal((await tap('su|77|full', 'not-a-number')).body.data.flags, 64);
  assert.equal(world.decisions.length, 0);
  assert.deepEqual((await tap('su|77|full', '8')).body, { type: 6 }, 'Administrator also counts');
});

test('when the website refuses, the buttons stay and only the tapper is told why', async () => {
  world.decisionReply = { ok: false, message: 'Ann gave a Zwift ID another member already holds.' }; world.decisionStatus = 409;
  await tap('su|77|full');
  assert.equal(world.followups[0].edit, false); assert.equal(world.followups[0].body.flags, 64); assert.match(world.followups[0].body.content, /already holds/);
  world.decisionReply = {}; world.decisionStatus = 404; world.followups = [];
  await tap('su|77|full'); assert.match(world.followups[0].body.content, /too old|1\.78/);
  world.decisionStatus = 401; world.followups = [];
  await tap('su|77|full'); assert.match(world.followups[0].body.content, /refused the app/);
});

test('a rider who joined through the short form (already an Associate) gets Full member / Keep Associate / Remove', async () => {
  const r = await push({ status: 'joined', uid: 88, name: 'Bo Ray' });
  assert.deepEqual(r.body, { ok: true, posted: true });
  const post = world.channelPosts[0];
  assert.match(post.body.content, /just joined as an Associate/); assert.doesNotMatch(post.body.content, /waiting for approval/);
  assert.deepEqual(post.body.components[0].components.map(c => [c.label, c.custom_id]), [['Full member', 'su|88|full'], ['Keep Associate', 'su|88|assoc'], ['Remove', 'su|88|no']]);
});

test('the races ticked on the join form are kept for the rider (interest only) and named in the Discord message', async () => {
  const r = await push({ status: 'joined', uid: 91, name: 'Cy Fox', zwift_id: '555123', series: ['TTT', 'zrl', 'nonsense'] });
  assert.equal(r.status, 200);
  assert.match(world.channelPosts.at(-1).body.content, /Interested in: ZRL, TTT/);
  assert.deepEqual(JSON.parse(app.world.db['cg:interest:hoped']['555123']), ['zrl', 'ttt']);
  await push({ status: 'joined', uid: 92, name: 'No Ticks', zwift_id: '555124' });
  assert.equal((app.world.db['cg:interest:hoped'] || {})['555124'], undefined, 'nothing ticked, nothing kept');
});
