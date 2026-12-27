'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const createReach = require('../lib/reachsync');

const env = { REACH_API_TOKEN: 'tok', REACH_PROFILE_UUID: 'prof-1' };
const mk = (handler, e = env) => { const calls = []; const f = async (url, o) => { calls.push({ url, method: o.method, auth: o.headers.Authorization, body: o.body ? JSON.parse(o.body) : null }); const r = handler(url, o, calls.length); return { ok: r.status < 400, status: r.status, text: async () => JSON.stringify(r.body || {}) }; };
  return { calls, reach: createReach({ fetchImpl: f, env: () => e }) }; };

test('does nothing until the token and profile are set', async () => {
  const { calls, reach } = mk(() => ({ status: 200 }), {});
  const r = await reach.syncMember({ email: 'a@b.co', tier: 'full' });
  assert.equal(r.skipped, true); assert.equal(calls.length, 0);
});
test('REACH_SYNC=0 switches it off', async () => {
  const { reach } = mk(() => ({ status: 200 }), { ...env, REACH_SYNC: '0' });
  assert.equal(reach.settings().configured, false);
});
test('tags: full, associate, and no Zwift ID', () => {
  const { reach } = mk(() => ({ status: 200 }));
  assert.deepEqual(reach.tagsFor({ tier: 'full', zwift_id: '5' }), ['Full member']);
  assert.deepEqual(reach.tagsFor({ tier: 'half' }), ['Associate', 'No Zwift ID']);
});
test('a new member is created with tags, with the token only in the header', async () => {
  const { calls, reach } = mk((url) => url.endsWith('/tags') ? { status: 200, body: { data: [{ name: 'Full member', uuid: 't1' }] } } : { status: 201 });
  const r = await reach.syncMember({ email: ' Rider@Example.COM ', name: 'Ann Lee Smith', tier: 'full', zwift_id: '9' });
  assert.deepEqual(r, { ok: true, action: 'created' });
  const c = calls.find(x => x.url.endsWith('/contacts'));
  assert.equal(c.url, 'https://developers.hostinger.com/api/reach/v1/profiles/prof-1/contacts');
  assert.equal(c.auth, 'Bearer tok');
  assert.deepEqual(c.body, { email: 'rider@example.com', name: 'Ann', surname: 'Lee Smith', note: 'Synced from cryogen.team', tag_uuids: ['t1'] });
  assert.ok(!JSON.stringify(c.body).includes('tok'));
});
test('an existing contact is found and tagged', async () => {
  const { calls, reach } = mk((url, o) => {
    if (url.endsWith('/tags')) return { status: 200, body: { data: [{ name: 'Associate', uuid: 't2' }] } };
    if (o.method === 'POST' && url.endsWith('/contacts')) return { status: 422, body: { message: 'exists' } };
    if (o.method === 'GET') return { status: 200, body: { data: [{ uuid: 'c9', email: 'x@y.co' }] } };
    return { status: 200 };
  });
  const r = await reach.syncMember({ email: 'x@y.co', name: 'X', tier: 'half', zwift_id: '1' });
  assert.deepEqual(r, { ok: true, action: 'updated' });
  assert.ok(calls.some(c => c.url.endsWith('/tags/t2/contacts') && c.body.contact_uuids[0] === 'c9'));
});
test('a full plan, a bad token, a bad email and a dead network all fail soft', async () => {
  assert.match((await mk(() => ({ status: 402 })).reach.syncMember({ email: 'a@b.co' })).reason, /plan/);
  assert.match((await mk(() => ({ status: 401 })).reach.syncMember({ email: 'a@b.co' })).reason, /token/);
  assert.equal((await mk(() => ({ status: 200 })).reach.syncMember({ email: 'nope' })).ok, false);
  const dead = createReach({ fetchImpl: async () => { throw new Error('down'); }, env: () => env });
  assert.equal((await dead.syncMember({ email: 'a@b.co' })).ok, false);
});

test('the signed website ping is refused when unsigned and accepted when signed', async () => {
  const crypto = require('crypto'); const h = require('./helpers');
  h.setEnv({ WP_SYNC_SECRET: 'sync-secret' });
  const world = h.createWorld(), app = await h.startApp(world);
  try {
    const body = { email: 'a@b.co', name: 'A B', tier: 'full', zwift_id: '1', ts: Math.floor(Date.now() / 1000) };
    const sig = crypto.createHmac('sha256', 'sync-secret').update(JSON.stringify(body)).digest('hex');
    const hd = s => ({ 'Content-Type': 'application/json', 'X-Cryogen-Signature': s });
    assert.equal((await app.call('POST', '/api/wp/reach-sync', { body, headers: hd('bad') })).status, 401);
    const ok = await app.call('POST', '/api/wp/reach-sync', { body, headers: hd(sig) });
    assert.equal(ok.status, 200); assert.equal(ok.body.ok, false);   // no Reach token set in tests: it does nothing, and says so
  } finally { app.close(); }
});

const capHarness = (total, e = env) => {
  const alerts = [], seenKeys = new Set(), calls = [];
  const f = async (url, o) => { calls.push({ url, method: o.method }); const body = url.includes('per_page=1') ? { meta: { total } } : url.endsWith('/tags') ? { data: [{ name: 'Full member', uuid: 't1' }] } : {}; return { ok: true, status: 200, text: async () => JSON.stringify(body) }; };
  return { alerts, calls, reach: createReach({ fetchImpl: f, env: () => e, alert: async t => { alerts.push(t); }, once: async k => !seenKeys.has(k) && !!seenKeys.add(k) }) };
};
test('at the cap, new members are held back and the admin is told once', async () => {
  const h = capHarness(950);
  const r = await h.reach.syncMember({ email: 'a@b.co', tier: 'full', zwift_id: '1' });
  assert.equal(r.capped, true);
  await h.reach.syncMember({ email: 'c@d.co', tier: 'full', zwift_id: '2' });
  assert.equal(h.alerts.length, 1); assert.match(h.alerts[0], /full/i);
  assert.ok(!h.calls.some(c => c.method === 'POST' && c.url.endsWith('/contacts')));
});
test('near the cap it still adds, and warns once', async () => {
  const h = capHarness(870);
  assert.equal((await h.reach.syncMember({ email: 'a@b.co', tier: 'full', zwift_id: '1' })).ok, true);
  assert.equal(h.alerts.length, 1); assert.match(h.alerts[0], /nearly full/);
});
test('plenty of room: no alert; REACH_CONTACT_CAP is respected', async () => {
  assert.equal(capHarness(100).alerts.length, 0);
  const h = capHarness(60, { ...env, REACH_CONTACT_CAP: '60' });
  assert.equal((await h.reach.syncMember({ email: 'a@b.co' })).capped, true);
});
