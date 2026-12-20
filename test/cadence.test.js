'use strict';
// Cadence Club: its own coach status, display price, checkout and supporter list.
// A Cadence supporter never joins the club supporter list, and the club price never
// leaks onto the Cadence page. Allowances are the same for Cadence supporters as for
// club supporters.
const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const h = require('./helpers');
const createSupport = require('../lib/support');
const createStripe = require('../lib/stripe');

h.setEnv();

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

describe('Cadence coach over HTTP', () => {
  let app, admin, world;
  before(async () => {
    world = h.createWorld(); world.members = world.members.filter(m => m.status !== 'left');
    app = await h.startApp(world); admin = { token: await app.login('owner') };
  });
  after(() => { delete process.env.ANTHROPIC_API_KEY; return app.close(); });
  beforeEach(() => { process.env.ANTHROPIC_API_KEY = 'sk-test'; app.world.db = {}; });
  const rider = async (z, name = 'R') => ({ token: await app.memberSession(z, { name }) });

  test('a free rider sees the Cadence status, price and checkout state, and no club figures', async () => {
    assert.equal((await app.get('/api/cadence/status')).status, 401);
    const who = await rider('1002', 'Rider Two');
    const st = (await app.get('/api/cadence/status', who)).body;
    assert.deepEqual([st.enabled, st.consent, st.remaining, st.tier, st.period, st.limit, st.ridesLeft, st.supporterDaily], [true, false, 3, 'free', 'this week', 3, 1, 15]);
    assert.equal(st.price, 3);
    assert.equal(st.checkout, false);
    assert.equal(st.payUrl, '');
    assert.equal(st.transparency, null);
  });

  test('cadencePrice starts at 3 and is set by the owner, apart from the club price', async () => {
    const atFirst = (await app.get('/api/support', admin)).body.settings;
    assert.deepEqual([atFirst.price, atFirst.cadencePrice], [3, 3]);
    const saved = await app.post('/api/support/settings', { price: 4, cadencePrice: 5 }, admin);
    assert.equal(saved.status, 200, `saving the settings failed: ${JSON.stringify(saved.body)}`);
    const s = (await app.get('/api/support', admin)).body.settings;
    assert.deepEqual([s.price, s.cadencePrice], [4, 5]);
    const who = await rider('1002', 'Rider Two');
    assert.equal((await app.get('/api/cadence/status', who)).body.price, 5);
    assert.equal((await app.get('/api/coach/status', who)).body.price, 4);
    assert.equal((await app.post('/api/support/settings', { price: 9, cadencePrice: 9 }, await rider('1003', 'Rider Three'))).status, 401, 'a rider is not staff, so the route answers 401, not 403');
  });

  test('a cadencePrice outside its range, or not a number, falls back to 3', async () => {
    for (const [sent, kept] of [[500, 3], [-1, 3], ['abc', 3], [0, 0], [2.5, 2.5], [5, 5]]) {
      const saved = await app.post('/api/support/settings', { cadencePrice: sent }, admin);
      assert.equal(saved.status, 200, `saving cadencePrice ${sent} failed: ${JSON.stringify(saved.body)}`);
      const s = (await app.get('/api/support', admin)).body.settings;
      assert.equal(s.cadencePrice, kept, `cadencePrice ${sent} becomes ${kept}`);
    }
  });

  test('only the owner may change the supporter lists or the prices, while an administrator may still read them', async () => {
    const plainAdmin = { token: await app.login('admin') };
    for (const [path, body] of [
      ['/api/support/cadence/add', { zwid: '1003' }],
      ['/api/support/cadence/remove', { zwid: '1003' }],
      ['/api/support/add', { zwid: '1003' }],
      ['/api/support/remove', { zwid: '1003' }],
      ['/api/support/settings', { cadencePrice: 5 }],
    ]) {
      const r = await app.post(path, body, plainAdmin);
      assert.equal(r.status, 403, `${path} as an administrator: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.error, 'Only the owner can do this.', `${path} as an administrator`);
    }
    assert.equal((await app.get('/api/support', plainAdmin)).status, 200);
  });

  test('Cadence checkout answers 409 while the Cadence price is not set, as club checkout does', async () => {
    const who = await rider('1002', 'Rider Two');
    const cadence = await app.post('/api/support/cadence-checkout', {}, who);
    assert.equal(cadence.status, 409);
    assert.equal(cadence.body.error, 'Supporter payments are not set up yet.');
    const club = await app.post('/api/support/checkout', {}, who);
    assert.equal(club.status, 409);
    assert.equal(club.body.error, 'Supporter payments are not set up yet.');
  });

  test('the Cadence allowance reads the Cadence list, and the club allowance reads the club list', async () => {
    const cad = await rider('1003', 'Rider Three'), club = await rider('1004', 'Rider Four');
    const cadAdd = await app.post('/api/support/cadence/add', { zwid: '1003' }, admin);
    assert.equal(cadAdd.status, 200, `adding the Cadence supporter failed: ${JSON.stringify(cadAdd.body)}`);
    let st = (await app.get('/api/cadence/status', cad)).body;
    assert.deepEqual([st.tier, st.period, st.remaining, st.limit], ['supporter', 'today', 15, 15]);
    assert.equal((await app.get('/api/coach/status', cad)).body.tier, 'free');
    const clubAdd = await app.post('/api/support/add', { zwid: '1004' }, admin);
    assert.equal(clubAdd.status, 200, `adding the club supporter failed: ${JSON.stringify(clubAdd.body)}`);
    st = (await app.get('/api/cadence/status', club)).body;
    assert.deepEqual([st.tier, st.remaining], ['free', 3]);
    assert.equal((await app.get('/api/coach/status', club)).body.tier, 'supporter');
    const l = (await app.get('/api/support', admin)).body;
    assert.deepEqual([l.cadenceSupporters.length, l.cadenceSupporters[0].name, l.cadenceSupporters[0].active], [1, 'Rider 3', true]);
    assert.deepEqual([l.supporters.length, l.supporters[0].name, l.supporters[0].active], [1, 'Rider 4', true]);
    await app.post('/api/support/cadence/add', { zwid: '1003', until: '2020-01-01' }, admin);
    assert.equal((await app.get('/api/cadence/status', cad)).body.tier, 'free');
  });
});

describe('Cadence checkout and webhook', () => {
  const SITE_URL = 'https://club.cryogen.team';
  const SECRET = 'whsec_test';
  const FULL_ENV = { STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_PRICE_ID: 'price_club', STRIPE_PRICE_ID_CADENCE: 'price_cadence', STRIPE_WEBHOOK_SECRET: SECRET };

  function makeStripe(env = FULL_ENV) {
    const db = {};
    const redis = cmds => Promise.resolve(cmds.map(c => h.redisRun(db, c)));
    const support = createSupport({ redis, HttpError, requireRole: () => {}, staffNameOf: () => 'admin', fetchRoster: async () => ({ riders: [] }) });
    const calls = [], notes = [];
    const fetchImpl = async (url, opts) => {
      calls.push({ url, body: opts.body });
      return { ok: true, json: async () => ({ id: 'cs_test_123', url: 'https://checkout.stripe.com/pay/cs_test_123' }) };
    };
    const stripe = createStripe({ redis, HttpError, memberFromRequest: req => req.member, support, discord: async (channel, body) => { notes.push({ channel, body }); }, siteUrl: SITE_URL, env, fetchImpl });
    return { db, redis, support, stripe, calls, notes };
  }
  const as = zwid => ({ member: { zwid, name: 'Rider' } });
  const notSetUp = err => err.status === 409 && err.message === 'Supporter payments are not set up yet.';
  function sign(raw, secret = SECRET) {
    const t = Math.floor(Date.now() / 1000);
    return `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`;
  }
  const completed = (id, object) => JSON.stringify({ id, type: 'checkout.session.completed', data: { object } });
  const deleted = (id, object) => JSON.stringify({ id, type: 'customer.subscription.deleted', data: { object } });

  test('a Cadence checkout creates a session on the Cadence price and returns to the Cadence page', async () => {
    const w = makeStripe();
    const out = await w.stripe.cadenceCheckout(as('1003'));
    assert.equal(out.url, 'https://checkout.stripe.com/pay/cs_test_123');
    assert.equal(w.calls.length, 1);
    assert.equal(w.calls[0].url, 'https://api.stripe.com/v1/checkout/sessions');
    const p = new URLSearchParams(w.calls[0].body);
    assert.deepEqual([p.get('mode'), p.get('line_items[0][price]'), p.get('line_items[0][quantity]'), p.get('client_reference_id'), p.get('metadata[zwid]'), p.get('metadata[source]')], ['subscription', 'price_cadence', '1', '1003', '1003', 'cadence']);
    assert.equal(p.get('subscription_data[trial_period_days]'), '7', 'Cadence starts with a 7-day free trial');
    assert.equal(p.get('success_url'), 'https://club.cryogen.team/cadence-coach.html?supporter=thanks');
    assert.equal(p.get('cancel_url'), 'https://club.cryogen.team/cadence-coach.html?supporter=cancelled');
  });

  test('a club checkout still uses the club price and returns to the club home page', async () => {
    const w = makeStripe();
    const out = await w.stripe.checkout(as('1003'));
    assert.equal(out.url, 'https://checkout.stripe.com/pay/cs_test_123');
    const p = new URLSearchParams(w.calls[0].body);
    assert.equal(p.get('line_items[0][price]'), 'price_club');
    assert.equal(p.get('metadata[source]'), null);
    assert.equal(p.get('subscription_data[trial_period_days]'), null, 'club checkout has no trial');
    assert.equal(p.get('success_url'), 'https://club.cryogen.team/?supporter=thanks');
    assert.equal(p.get('cancel_url'), 'https://club.cryogen.team/?supporter=cancelled');
  });

  test('each checkout is only offered when its own price is set', async () => {
    const noCadence = makeStripe({ STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_PRICE_ID: 'price_club', STRIPE_WEBHOOK_SECRET: SECRET });
    await assert.rejects(noCadence.stripe.cadenceCheckout(as('1003')), notSetUp);
    assert.equal(noCadence.calls.length, 0);
    assert.equal((await noCadence.stripe.checkout(as('1003'))).url, 'https://checkout.stripe.com/pay/cs_test_123');
    const noClub = makeStripe({ STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_PRICE_ID_CADENCE: 'price_cadence', STRIPE_WEBHOOK_SECRET: SECRET });
    await assert.rejects(noClub.stripe.checkout(as('1003')), notSetUp);
    assert.equal((await noClub.stripe.cadenceCheckout(as('1003'))).url, 'https://checkout.stripe.com/pay/cs_test_123');
    const neither = makeStripe({});
    await assert.rejects(neither.stripe.cadenceCheckout(as('1003')), notSetUp);
    await assert.rejects(neither.stripe.checkout(as('1003')), notSetUp);
  });

  test('a rider who is already a Cadence supporter is not sent to Stripe again', async () => {
    const w = makeStripe();
    const raw = completed('evt_cad_1', { id: 'cs_1', mode: 'subscription', client_reference_id: '1003', metadata: { zwid: '1003', source: 'cadence' }, customer: 'cus_1', subscription: 'sub_1' });
    assert.deepEqual(await w.stripe.webhook(raw, sign(raw)), { ok: true, added: '1003' });
    await assert.rejects(w.stripe.cadenceCheckout(as('1003')), err => err.status === 409 && err.message === 'You are already a Cadence supporter. Thank you!');
    assert.equal(w.calls.length, 0);
  });

  test('the webhook puts a Cadence subscription in the Cadence list only, and remembers the source', async () => {
    const w = makeStripe();
    const raw = completed('evt_cad_2', { id: 'cs_2', mode: 'subscription', client_reference_id: '1003', metadata: { zwid: '1003', source: 'cadence' }, customer: 'cus_1', subscription: 'sub_cad_1' });
    assert.deepEqual(await w.stripe.webhook(raw, sign(raw)), { ok: true, added: '1003' });
    assert.equal(await w.support.isCadenceSupporter('1003'), true);
    assert.equal(await w.support.isSupporter('1003'), false);
    assert.deepEqual(await w.support.cadenceActiveIds(), ['1003']);
    assert.deepEqual(await w.support.activeIds(), []);
    assert.equal(JSON.parse(w.db['cg:cadence:support:list']['1003']).note, 'Cadence subscription');
    assert.equal(h.redisRun(w.db, ['HGET', 'cg:stripe:customers', 'sub:sub_cad_1']), 'cadence');
    assert.match(w.notes[0].body.content, /New Cadence supporter/);
    assert.deepEqual(await w.stripe.webhook(raw, sign(raw)), { ok: true, duplicate: true });
    assert.deepEqual(await w.support.cadenceActiveIds(), ['1003']);
  });

  test('the webhook puts a club subscription in the club list, even with no metadata on the session', async () => {
    const w = makeStripe();
    const raw = completed('evt_club_1', { id: 'cs_3', mode: 'subscription', client_reference_id: '1004', customer: 'cus_2', subscription: 'sub_club_1' });
    assert.deepEqual(await w.stripe.webhook(raw, sign(raw)), { ok: true, added: '1004' });
    assert.equal(await w.support.isSupporter('1004'), true);
    assert.equal(await w.support.isCadenceSupporter('1004'), false);
    assert.equal(h.redisRun(w.db, ['HGET', 'cg:stripe:customers', 'sub:sub_club_1']), 'club');
    assert.match(w.notes[0].body.content, /New supporter/);
    assert.doesNotMatch(w.notes[0].body.content, /Cadence/);
  });

  test('a bad webhook signature adds nobody', async () => {
    const w = makeStripe();
    const raw = completed('evt_bad_1', { id: 'cs_4', mode: 'subscription', client_reference_id: '1003', metadata: { zwid: '1003', source: 'cadence' }, customer: 'cus_1', subscription: 'sub_1' });
    await assert.rejects(w.stripe.webhook(raw, sign(raw, 'whsec_wrong')), err => err.status === 400 && err.message === 'Bad signature.');
    assert.equal(await w.support.isCadenceSupporter('1003'), false);
  });

  test('ending a subscription removes it from the right list, even when one rider holds both', async () => {
    const w = makeStripe();
    const cadRaw = completed('evt_cad_9', { id: 'cs_9', mode: 'subscription', client_reference_id: '1003', metadata: { zwid: '1003', source: 'cadence' }, customer: 'cus_9', subscription: 'sub_cad_9' });
    const clubRaw = completed('evt_club_9', { id: 'cs_10', mode: 'subscription', client_reference_id: '1003', metadata: { zwid: '1003' }, customer: 'cus_9', subscription: 'sub_club_9' });
    await w.stripe.webhook(cadRaw, sign(cadRaw));
    await w.stripe.webhook(clubRaw, sign(clubRaw));
    assert.equal(await w.support.isCadenceSupporter('1003'), true);
    assert.equal(await w.support.isSupporter('1003'), true);
    const endCadence = deleted('evt_del_1', { id: 'sub_cad_9', customer: 'cus_9' });
    assert.deepEqual(await w.stripe.webhook(endCadence, sign(endCadence)), { ok: true, removed: '1003' });
    assert.equal(await w.support.isCadenceSupporter('1003'), false);
    assert.equal(await w.support.isSupporter('1003'), true);
    assert.equal(h.redisRun(w.db, ['HGET', 'cg:stripe:customers', 'sub:sub_club_9']), 'club');
    const endClub = deleted('evt_del_2', { id: 'sub_club_9', customer: 'cus_9' });
    assert.deepEqual(await w.stripe.webhook(endClub, sign(endClub)), { ok: true, removed: '1003' });
    assert.equal(await w.support.isSupporter('1003'), false);
  });

  test('ending a subscription without a remembered source still follows the metadata on the event', async () => {
    const w = makeStripe();
    await w.redis([['HSET', w.support.KEYS.CADENCE_LIST, '1005', JSON.stringify({ since: '2026-11-04', until: '', note: 'Cadence subscription', by: 'stripe' })], ['HSET', 'cg:stripe:customers', 'cus_old', '1005']]);
    const raw = deleted('evt_del_3', { id: 'sub_old', customer: 'cus_old', metadata: { source: 'cadence' } });
    assert.deepEqual(await w.stripe.webhook(raw, sign(raw)), { ok: true, removed: '1005' });
    assert.equal(await w.support.isCadenceSupporter('1005'), false);
  });
});
