'use strict';
// Cadence Club customers who are not club members: keyed by email, they pay first (Stripe,
// metadata source=cadence + email), then connect Intervals.icu, and each gets their own
// password-gated dashboard folder cadenceclub.coach/dashboard/<slug>/. Cancelling freezes
// the customer: the dashboard stays readable, history is never touched, updates stop.
// The gate password is generated at provisioning, emailed once, and never stored or logged
// (only its bcrypt hash in .htpasswd). Access tokens are likewise stored only as SHA-256.
const crypto = require('crypto');
const path = require('path');
const bcrypt = require('bcryptjs');

module.exports = function createCadenceCustomers({ redis, HttpError, requireRole, sendMail, env = process.env, now = () => Date.now(), fsImpl } = {}) {
  const KEY = 'cg:cadence:customers';   // lower-cased email -> JSON record
  const fsx = (fsImpl && fsImpl.promises) || fsImpl || require('fs').promises;
  const site = () => String(env.CADENCE_SITE_URL || 'https://cadenceclub.coach').replace(/\/+$/, '');
  const dashboardUrl = slug => `${site()}/dashboard/${slug}/`;
  const normEmail = e => String(e || '').trim().toLowerCase();
  const isEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');

  // Stable slug: sanitised local part + 4 hex of the full email, so the same customer
  // always lands in the same folder and different domains do not collide by name alone.
  function slugFor(email) {
    const local = normEmail(email).split('@')[0].replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '') || 'rider';
    return `${local}-${sha256(normEmail(email)).slice(0, 4)}`;
  }

  async function get(email) {
    const e = normEmail(email); if (!e) return null;
    const [raw] = await redis([['HGET', KEY, e]]);
    return parse(raw);
  }
  async function list() {
    const [raw] = await redis([['HGETALL', KEY]]);
    const out = [];
    for (let i = 0; i < (raw || []).length; i += 2) { const rec = parse(raw[i + 1]); if (rec) out.push(rec); }
    return out.sort((a, b) => String(a.email).localeCompare(String(b.email)));
  }
  async function save(rec) { await redis([['HSET', KEY, rec.email, JSON.stringify(rec)]]); return rec; }
  const bySlug = async slug => (await list()).find(c => c.slug === String(slug || '')) || null;
  async function byToken(token) {
    const t = String(token || ''); if (!t) return null;
    const hash = sha256(t);
    return (await list()).find(c => c.accessHash && c.accessHash.length === hash.length &&
      crypto.timingSafeEqual(Buffer.from(c.accessHash), Buffer.from(hash))) || null;
  }
  async function issueAccess(email) {
    const rec = await get(email); if (!rec) return null;
    const token = crypto.randomBytes(32).toString('base64url');
    rec.accessHash = sha256(token); await save(rec);
    return token;
  }
  async function setAthlete(email, athleteId) {
    const rec = await get(email); if (!rec) return null;
    rec.athleteId = String(athleteId || ''); await save(rec);
    return rec;
  }
  const publicRec = c => c && ({ email: c.email, slug: c.slug, status: c.status, stripeCustomer: c.stripeCustomer || '', subscription: c.subscription || '', since: c.since || '', athleteId: c.athleteId || '', provisioned: !!c.provisioned, gateUser: c.gateUser || c.slug, dashboardUrl: dashboardUrl(c.slug) });

  // Create the gated folder. Idempotent: an already-provisioned customer keeps their
  // password and history unless force is passed (force resets the password only;
  // history.json is never overwritten). The plain password is returned exactly once,
  // on the call that generates it, for the welcome email; it is never stored.
  async function provision(customer, { force = false } = {}) {
    const rec = typeof customer === 'string' ? await get(customer) : customer;
    if (!rec || !rec.email) throw new HttpError(404, 'No such Cadence customer.');
    const slug = rec.slug || slugFor(rec.email), gateUser = rec.gateUser || slug;
    if (rec.provisioned && !force) return { provisioned: true, alreadyProvisioned: true, slug, gateUser, dashboardUrl: dashboardUrl(slug) };
    const dir = String(env.CADENCE_DASHBOARD_DIR || '').trim();
    if (!dir) return { provisioned: false, reason: 'CADENCE_DASHBOARD_DIR not set', slug, gateUser, dashboardUrl: dashboardUrl(slug) };
    const root = path.resolve(dir, slug), dataDir = path.join(root, 'data');
    await fsx.mkdir(dataDir, { recursive: true });
    const password = crypto.randomBytes(15).toString('base64url');
    // Apache/LiteSpeed Basic Auth accepts bcrypt htpasswd entries. bcryptjs emits $2b$;
    // write the equivalent $2y$ prefix Apache's own htpasswd tool uses.
    const gateHash = (await bcrypt.hash(password, 12)).replace(/^\$2b\$/, '$2y$');
    const htpasswd = `${gateUser}:${gateHash}\n`;
    await fsx.writeFile(path.join(root, '.htpasswd'), htpasswd);
    await fsx.writeFile(path.join(root, '.htaccess'),
      `AuthType Basic\nAuthName "Restricted Access"\nAuthUserFile ${path.join(root, '.htpasswd')}\nRequire valid-user\n`);
    const history = path.join(dataDir, 'history.json');
    let exists = true;
    try { if (fsx.access) await fsx.access(history); else await fsx.readFile(history); } catch (e) { exists = false; }
    if (!exists) await fsx.writeFile(history, '[]');
    const stored = await get(rec.email);
    if (stored) { stored.slug = slug; stored.gateUser = gateUser; stored.provisioned = true; await save(stored); }
    return { provisioned: true, slug, gateUser, password, dashboardUrl: dashboardUrl(slug) };
  }

  const mail = async m => { if (sendMail) { try { await sendMail(m); } catch (e) { /* best-effort: payment already succeeded */ } } };

  // Stripe says a Cadence subscription started for this email: upsert as active,
  // provision the gated folder, and email the dashboard, gate login (only when newly
  // provisioned) and the connect link. Provisioning pending still gets a welcome email.
  async function onPaid({ email, stripeCustomer = '', subscription = '' } = {}) {
    const e = normEmail(email);
    if (!isEmail(e)) throw new HttpError(400, 'Enter a valid email address.');
    const existing = await get(e);
    const rec = {
      email: e,
      slug: (existing && existing.slug) || slugFor(e),
      status: 'active',
      stripeCustomer: String(stripeCustomer || (existing && existing.stripeCustomer) || ''),
      subscription: String(subscription || (existing && existing.subscription) || ''),
      since: (existing && existing.since) || new Date(now()).toISOString().slice(0, 10),
      athleteId: (existing && existing.athleteId) || '',
      provisioned: !!(existing && existing.provisioned),
      gateUser: (existing && existing.gateUser) || (existing && existing.slug) || slugFor(e),
      accessHash: (existing && existing.accessHash) || '',
    };
    await save(rec);
    let prov;
    try { prov = await provision(rec); } catch (err) { prov = { provisioned: false, reason: 'provisioning failed' }; }
    rec.provisioned = !!prov.provisioned || rec.provisioned;
    const token = await issueAccess(e);
    const connect = `${site()}/welcome.html?token=${token}`;
    const lines = ['Welcome to Cadence Club — your subscription is active.', ''];
    if (prov.provisioned) {
      lines.push(`Your personal dashboard: ${dashboardUrl(rec.slug)}`);
      if (prov.password) lines.push(`Sign in with username ${prov.gateUser} and password ${prov.password} (keep this safe — it is shown only in this email).`);
      else lines.push(`Sign in with username ${prov.gateUser} and the password from your first welcome email.`);
    } else {
      lines.push('Your personal dashboard is being set up — we will email your sign-in details as soon as it is ready.');
    }
    lines.push('', `Next step — connect your Intervals.icu account so your coaching can start: ${connect}`, '',
      'Pay first, connect second: nothing else is needed from you until you open that link.');
    await mail({ to: e, name: '', subject: 'Welcome to Cadence Club', body: lines.join('\n') });
    return { ...publicRec(await get(e)), provisioned: rec.provisioned };
  }

  // Subscription ended: freeze (dashboard stays readable, history untouched) and tell them.
  async function onCancelled({ subscription = '', email = '' } = {}) {
    let rec = email ? await get(email) : null;
    if (!rec && subscription) rec = (await list()).find(c => c.subscription && c.subscription === String(subscription)) || null;
    if (!rec) return { ok: true, found: false };
    rec.status = 'frozen'; await save(rec);
    await mail({ to: rec.email, name: '', subject: 'Your Cadence Club subscription has ended',
      body: `Your Cadence Club subscription has ended, so your coaching updates are paused.\n\nYour dashboard stays readable at ${dashboardUrl(rec.slug)} — your history is kept as it is.\n\nRejoin any time at ${site()}/ and your dashboard will pick up where it left off.` });
    return { ok: true, found: true, ...publicRec(rec) };
  }

  const routes = {
    'GET /api/cadence/me': async (req, body, query = {}) => {
      const token = query.token || new URL(req.url || '/', 'http://x').searchParams.get('token');
      const rec = await byToken(token);
      if (!rec) throw new HttpError(401, 'That link is not valid. Request a new one.');
      return { email: rec.email, slug: rec.slug, status: rec.status, athleteId: rec.athleteId || '', dashboardUrl: dashboardUrl(rec.slug) };
    },
    // Always answers ok, whether or not the email is a customer: no enumeration.
    'POST /api/cadence/access': async (req, body = {}) => {
      const rec = await get(body && body.email);
      if (rec) {
        const token = await issueAccess(rec.email);
        await mail({ to: rec.email, name: '', subject: 'Your Cadence Club link',
          body: `Here is your Cadence Club link: ${site()}/welcome.html?token=${token}\n\nYour dashboard: ${dashboardUrl(rec.slug)}` });
      }
      return { ok: true };
    },
    'GET /api/cadence/customers': async req => {
      requireRole(req, ['admin', 'mod']);
      return { customers: (await list()).map(publicRec) };
    },
  };

  return { onPaid, onCancelled, get, bySlug, byToken, issueAccess, list, provision, setAthlete, routes, slugFor, dashboardUrl, KEY };
};
