'use strict';
// Slice A4: Cadence email-keyed checkout + customer provisioning. Pay first, connect
// second; each customer gets their own gated dashboard folder; cancelling freezes.
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const h = require('./helpers');
const createCustomers = require('../lib/cadenceCustomers');
const createStripe = require('../lib/stripe');
const createSupport = require('../lib/support');
const createIntervals = require('../lib/intervals');

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

function fakeFs() {
  const files = new Map(), dirs = new Set();
  return {
    files, dirs,
    mkdir: async p => { dirs.add(p); },
    writeFile: async (p, c) => { files.set(p, String(c)); },
    readFile: async p => { if (!files.has(p)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } return files.get(p); },
    access: async p => { if (!files.has(p)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } },
  };
}
function make(env = { CADENCE_DASHBOARD_DIR: '/srv/cadence/dashboard' }) {
  const db = {}, mails = [], fsImpl = fakeFs();
  const redis = cmds => Promise.resolve(cmds.map(c => h.redisRun(db, c)));
  const requireRole = (req, roles) => { if (!req || !roles.includes(req.role)) throw new HttpError(401, 'Please log in again.'); return req.role; };
  const customers = createCustomers({ redis, HttpError, requireRole, sendMail: async m => { mails.push(m); }, env, fsImpl, now: () => Date.parse('2026-12-11T10:00:00Z') });
  return { db, mails, fsImpl, redis, customers };
}
const passwordFrom = mail => (mail.body.match(/password ([A-Za-z0-9_-]{12,})/) || [])[1];

describe('cadence customers: onPaid and provisioning', () => {
  test('onPaid records the customer, provisions the gated folder and emails the one-time password', async () => {
    const w = make();
    const out = await w.customers.onPaid({ email: '  Jane.Doe+ride@Example.COM ', stripeCustomer: 'cus_1', subscription: 'sub_1' });
    const rec = await w.customers.get('jane.doe+ride@example.com');
    assert.equal(rec.email, 'jane.doe+ride@example.com');
    assert.match(rec.slug, /^jane-doe-ride-[0-9a-f]{4}$/);
    assert.equal(rec.slug, w.customers.slugFor('jane.doe+ride@example.com'), 'slug is stable');
    assert.deepEqual([rec.status, rec.stripeCustomer, rec.subscription, rec.since, rec.provisioned, rec.gateUser],
      ['active', 'cus_1', 'sub_1', '2026-12-11', true, rec.slug]);
    assert.equal(out.dashboardUrl, `https://cadenceclub.coach/dashboard/${rec.slug}/`);
    assert.equal((await w.customers.bySlug(rec.slug)).email, rec.email);

    const root = path.join('/srv/cadence/dashboard', rec.slug);
    const htaccess = w.fsImpl.files.get(path.join(root, '.htaccess'));
    assert.match(htaccess, /AuthType Basic/);
    assert.match(htaccess, /AuthName "Restricted Access"/);
    assert.ok(htaccess.includes(`AuthUserFile ${path.join(root, '.htpasswd')}`));
    assert.match(htaccess, /Require valid-user/);
    assert.equal(w.fsImpl.files.get(path.join(root, 'data', 'history.json')), '[]');

    assert.equal(w.mails.length, 1);
    assert.equal(w.mails[0].to, rec.email);
    assert.ok(w.mails[0].body.includes(out.dashboardUrl));
    assert.ok(w.mails[0].body.includes(`username ${rec.slug}`));
    const pw = passwordFrom(w.mails[0]); assert.ok(pw && pw.length >= 12);
    const htpasswd = w.fsImpl.files.get(path.join(root, '.htpasswd'));
    assert.match(htpasswd, new RegExp(`^${rec.slug}:\\$2y\\$12\\$[./A-Za-z0-9]{53}\\n$`));
    assert.equal(await bcrypt.compare(pw, htpasswd.trim().split(':')[1]), true, 'gate password verifies against the bcrypt hash');
    assert.equal(await bcrypt.compare(`${pw}x`, htpasswd.trim().split(':')[1]), false, 'wrong gate password does not verify');
    assert.ok(!JSON.stringify(w.db).includes(pw), 'plain password is never stored');
    assert.ok(!JSON.stringify(out).includes(pw), 'plain password is not returned by onPaid');
    const token = (w.mails[0].body.match(/welcome\.html\?token=(\S+)/) || [])[1];
    assert.ok(token);
    assert.ok(w.mails[0].body.includes(`https://cadenceclub.coach/welcome.html?token=${token}`));
    assert.equal(rec.accessHash, crypto.createHash('sha256').update(token).digest('hex'), 'only the token hash is stored');
    assert.ok(!JSON.stringify(w.db).includes(token));
  });

  test('re-provisioning is idempotent: no password or history reset; force resets password only', async () => {
    const w = make();
    await w.customers.onPaid({ email: 'a@example.com', stripeCustomer: 'cus_1', subscription: 'sub_1' });
    const rec = await w.customers.get('a@example.com');
    const root = path.join('/srv/cadence/dashboard', rec.slug);
    const htpasswd = w.fsImpl.files.get(path.join(root, '.htpasswd'));
    w.fsImpl.files.set(path.join(root, 'data', 'history.json'), '[{"date":"2026-12-11"}]');
    const again = await w.customers.onPaid({ email: 'a@example.com', stripeCustomer: 'cus_1', subscription: 'sub_2' });
    assert.equal(again.slug, rec.slug);
    assert.equal(w.fsImpl.files.get(path.join(root, '.htpasswd')), htpasswd);
    assert.equal(w.fsImpl.files.get(path.join(root, 'data', 'history.json')), '[{"date":"2026-12-11"}]');
    assert.equal(passwordFrom(w.mails[1]), undefined, 'second welcome email carries no password');
    const forced = await w.customers.provision(await w.customers.get('a@example.com'), { force: true });
    assert.ok(forced.password);
    assert.notEqual(w.fsImpl.files.get(path.join(root, '.htpasswd')), htpasswd);
    assert.equal(w.fsImpl.files.get(path.join(root, 'data', 'history.json')), '[{"date":"2026-12-11"}]', 'force never overwrites history');
    assert.ok(!JSON.stringify(w.db).includes(forced.password));
  });

  test('without CADENCE_DASHBOARD_DIR provisioning is pending and the email says setting up, with no password', async () => {
    const w = make({});
    const out = await w.customers.onPaid({ email: 'b@example.com', stripeCustomer: 'cus_2', subscription: 'sub_2' });
    assert.equal(out.provisioned, false);
    assert.equal((await w.customers.get('b@example.com')).status, 'active');
    assert.match(w.mails[0].body, /being set up/);
    assert.equal(passwordFrom(w.mails[0]), undefined);
    assert.deepEqual(await w.customers.provision(await w.customers.get('b@example.com')),
      { provisioned: false, reason: 'CADENCE_DASHBOARD_DIR not set', slug: out.slug, gateUser: out.slug, dashboardUrl: out.dashboardUrl });
  });

  test('a failing welcome email does not fail onPaid', async () => {
    const db = {}, redis = cmds => Promise.resolve(cmds.map(c => h.redisRun(db, c)));
    const customers = createCustomers({ redis, HttpError, requireRole: () => {}, sendMail: async () => { throw new Error('mail down'); }, env: {}, fsImpl: fakeFs() });
    assert.equal((await customers.onPaid({ email: 'c@example.com' })).status, 'active');
  });
});

describe('cadence customers: freeze, tokens and routes', () => {
  test('onCancelled freezes, keeps history untouched and emails; rejoining reactivates the same slug', async () => {
    const w = make();
    await w.customers.onPaid({ email: 'd@example.com', stripeCustomer: 'cus_3', subscription: 'sub_3' });
    const rec = await w.customers.get('d@example.com');
    const history = path.join('/srv/cadence/dashboard', rec.slug, 'data', 'history.json');
    w.fsImpl.files.set(history, '[{"date":"2026-12-10"}]');
    const out = await w.customers.onCancelled({ subscription: 'sub_3' });
    assert.equal(out.status, 'frozen');
    assert.equal((await w.customers.get('d@example.com')).status, 'frozen');
    assert.equal(w.fsImpl.files.get(history), '[{"date":"2026-12-10"}]');
    assert.match(w.mails[1].body, /stays readable/);
    assert.deepEqual(await w.customers.onCancelled({ subscription: 'sub_nope', email: 'nobody@example.com' }), { ok: true, found: false });
    const rejoined = await w.customers.onPaid({ email: 'd@example.com', stripeCustomer: 'cus_3', subscription: 'sub_4' });
    assert.deepEqual([rejoined.status, rejoined.slug], ['active', rec.slug]);
  });

  test('access tokens: issueAccess, byToken, /me, and no-enumeration /access', async () => {
    const w = make();
    await w.customers.onPaid({ email: 'e@example.com', stripeCustomer: 'cus_4', subscription: 'sub_4' });
    const token = await w.customers.issueAccess('e@example.com');
    assert.equal((await w.customers.byToken(token)).email, 'e@example.com');
    assert.equal(await w.customers.byToken('wrong'), null);
    assert.equal(await w.customers.issueAccess('ghost@example.com'), null);
    const me = await w.customers.routes['GET /api/cadence/me']({}, undefined, { token });
    assert.deepEqual(Object.keys(me).sort(), ['athleteId', 'dashboardUrl', 'email', 'slug', 'status']);
    assert.equal(me.email, 'e@example.com');
    await assert.rejects(w.customers.routes['GET /api/cadence/me']({}, undefined, { token: 'bad' }), err => err.status === 401);

    const before = w.mails.length;
    assert.deepEqual(await w.customers.routes['POST /api/cadence/access']({}, { email: 'ghost@example.com' }), { ok: true });
    assert.equal(w.mails.length, before, 'unknown email gets no mail and the same answer');
    assert.deepEqual(await w.customers.routes['POST /api/cadence/access']({}, { email: 'E@example.com' }), { ok: true });
    assert.equal(w.mails.length, before + 1);
    assert.match(w.mails[before].body, /welcome\.html\?token=/);
  });

  test('customers list is staff-only and carries no hashes or passwords', async () => {
    const w = make();
    await w.customers.onPaid({ email: 'f@example.com', stripeCustomer: 'cus_5', subscription: 'sub_5' });
    await assert.rejects(w.customers.routes['GET /api/cadence/customers']({ role: 'member' }), err => err.status === 401);
    const out = await w.customers.routes['GET /api/cadence/customers']({ role: 'admin' });
    assert.equal(out.customers.length, 1);
    assert.ok(!('accessHash' in out.customers[0]) && !('password' in out.customers[0]));
    assert.equal((await w.customers.list()).length, 1);
    await w.customers.setAthlete('f@example.com', 'i123');
    assert.equal((await w.customers.get('f@example.com')).athleteId, 'i123');
  });
});

describe('stripe: email-keyed Cadence checkout and webhook', () => {
  const SECRET = 'whsec_test';
  const sign = raw => { const t = Math.floor(Date.now() / 1000); return `t=${t},v1=${crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex')}`; };
  function makeStripe() {
    const w = make();
    const support = createSupport({ redis: w.redis, HttpError, requireRole: () => {}, staffNameOf: () => 'admin', fetchRoster: async () => ({ riders: [] }) });
    const calls = [];
    const stripe = createStripe({ redis: w.redis, HttpError, memberFromRequest: req => req.member || null, support,
      siteUrl: 'https://club.cryogen.team',
      env: { STRIPE_SECRET_KEY: 'sk_test', STRIPE_PRICE_ID: 'price_club', STRIPE_PRICE_ID_CADENCE: 'price_cadence', STRIPE_WEBHOOK_SECRET: SECRET },
      fetchImpl: async (url, opts) => { calls.push({ url, body: opts.body }); return { ok: true, json: async () => ({ url: 'https://checkout.stripe.com/pay/cs_1' }) }; },
      cadenceCustomers: w.customers });
    return { ...w, support, stripe, calls };
  }

  test('a non-member pays by email: customer_email, cadence metadata, cadence-site return URLs', async () => {
    const w = makeStripe();
    assert.equal((await w.stripe.cadenceCheckout({}, { email: 'New@Example.com' })).url, 'https://checkout.stripe.com/pay/cs_1');
    const p = new URLSearchParams(w.calls[0].body);
    assert.deepEqual([p.get('line_items[0][price]'), p.get('customer_email'), p.get('metadata[source]'), p.get('metadata[email]'),
      p.get('subscription_data[metadata][email]'), p.get('client_reference_id'), p.get('metadata[zwid]')],
      ['price_cadence', 'new@example.com', 'cadence', 'new@example.com', 'new@example.com', null, null]);
    assert.equal(p.get('subscription_data[trial_period_days]'), '7', 'email Cadence checkout starts with a 7-day free trial');
    assert.equal(p.get('success_url'), 'https://cadenceclub.coach/welcome.html?paid=1');
    assert.equal(p.get('cancel_url'), 'https://cadenceclub.coach/');
    await assert.rejects(w.stripe.cadenceCheckout({}, { email: 'not-an-email' }), err => err.status === 400);
    await assert.rejects(w.stripe.cadenceCheckout({}, {}), err => err.status === 400);
  });

  test('webhook provisions an email customer and a later deletion freezes them; club lists untouched', async () => {
    const w = makeStripe();
    const raw = JSON.stringify({ id: 'evt_a4_1', type: 'checkout.session.completed', data: { object: { id: 'cs_1', mode: 'subscription', metadata: { source: 'cadence', email: 'g@example.com' }, customer: 'cus_6', subscription: 'sub_6' } } });
    assert.deepEqual(await w.stripe.webhook(raw, sign(raw)), { ok: true, added: 'g@example.com' });
    const rec = await w.customers.get('g@example.com');
    assert.deepEqual([rec.status, rec.provisioned, rec.subscription], ['active', true, 'sub_6']);
    assert.deepEqual(await w.support.cadenceActiveIds(), []);
    assert.deepEqual(await w.support.activeIds(), []);
    await assert.rejects(w.stripe.cadenceCheckout({}, { email: 'g@example.com' }), err => err.status === 409, 'no second subscription while active');

    const del = JSON.stringify({ id: 'evt_a4_2', type: 'customer.subscription.deleted', data: { object: { id: 'sub_6', customer: 'cus_6', metadata: { source: 'cadence', email: 'g@example.com' } } } });
    assert.deepEqual(await w.stripe.webhook(del, sign(del)), { ok: true, removed: 'g@example.com' });
    assert.equal((await w.customers.get('g@example.com')).status, 'frozen');
  });

  test('member Cadence checkout and webhook are unchanged', async () => {
    const w = makeStripe();
    await w.stripe.cadenceCheckout({ member: { zwid: '1003' } }, { email: 'ignored@example.com' });
    const p = new URLSearchParams(w.calls[0].body);
    assert.deepEqual([p.get('client_reference_id'), p.get('metadata[zwid]'), p.get('metadata[source]'), p.get('customer_email'), p.get('success_url')],
      ['1003', '1003', 'cadence', null, 'https://club.cryogen.team/cadence-coach.html?supporter=thanks']);
    const raw = JSON.stringify({ id: 'evt_a4_3', type: 'checkout.session.completed', data: { object: { id: 'cs_2', mode: 'subscription', client_reference_id: '1003', metadata: { zwid: '1003', source: 'cadence' }, customer: 'cus_7', subscription: 'sub_7' } } });
    assert.deepEqual(await w.stripe.webhook(raw, sign(raw)), { ok: true, added: '1003' });
    assert.equal(await w.support.isCadenceSupporter('1003'), true);
    assert.deepEqual(await w.customers.list(), []);
    const del = JSON.stringify({ id: 'evt_a4_4', type: 'customer.subscription.deleted', data: { object: { id: 'sub_7', customer: 'cus_7' } } });
    assert.deepEqual(await w.stripe.webhook(del, sign(del)), { ok: true, removed: '1003' });
    assert.equal(await w.support.isCadenceSupporter('1003'), false);
  });
});

describe('intervals: connect carries the customer email', () => {
  test('connectUrl merges extra into the signed state and callback calls onConnect', async () => {
    const db = {}, redis = cmds => Promise.resolve(cmds.map(c => h.redisRun(db, c)));
    const linked = [];
    const intervals = createIntervals({ redis, HttpError, siteUrl: 'https://club.cryogen.team',
      signState: payload => Buffer.from(JSON.stringify(payload)).toString('base64url'),
      readState: token => { try { return JSON.parse(Buffer.from(token, 'base64url').toString()); } catch (e) { return null; } },
      env: { INTERVALS_ICU_CLIENT_ID: '2306', INTERVALS_ICU_CLIENT_SECRET: 'secret', ADMIN_PASSWORD: 'pw' },
      fetchImpl: async () => ({ ok: true, json: async () => ({ access_token: 'tok', athlete: { id: 'i999', name: 'G' } }) }),
      onConnect: async (email, athleteId) => { linked.push([email, athleteId]); } });
    const url = new URL(intervals.connectUrl({ email: 'g@example.com' }));
    const state = JSON.parse(Buffer.from(url.searchParams.get('state'), 'base64url').toString());
    assert.equal(state.email, 'g@example.com'); assert.ok(state.nonce);
    assert.equal(await intervals.callback({ code: 'abc', state: url.searchParams.get('state') }), 'ok');
    assert.deepEqual(linked, [['g@example.com', 'i999']]);
  });
});
