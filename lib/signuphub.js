'use strict';
// One page to sign up for every race series (the "one-tap, pre-filled" idea from Eventbrite and Strava club events). The rider's details come from what the app
// already knows: their membership, linked Discord, time zone and last sign-up. Anything missing is flagged with where to fix it. ZRL and TTT use their own
// sign-up lists; the Ladder and DIRT series are run by captains, so a rider there "puts their name forward" to a list the staff of that series see.
module.exports = function createSignupHub({ redis, HttpError, requireRole, memberFromRequest, sessionFromRequest, series, details, regionsOf, asMember = null, now = () => Date.now() }) {
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const INTEREST = { ladder: 'cg:interest:ladder', dirt: 'cg:interest:drs' };
  const NAMES = { zrl: 'ZRL', ttt: 'TTT', ladder: 'Ladder', dirt: 'DIRT Series' };
  const member = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };

  async function interestState(id, m) {
    const [raw] = await redis([['HGET', INTEREST[id], m.zwid]]), mine = parse(raw);
    return { open: true, signedUp: !!mine, zmap: mine && mine.zmap || null, note: mine ? 'Your name is on the list. The captains will be in touch.' : id === 'ladder' ? 'Put your name forward with your zMAP (w/kg, from zwift.com → your profile → Power) and the captains will see it. Ladder teams are picked inside a 1.20 w/kg zMAP spread.' : 'Put your name forward and the captains will see it.' };
  }
  async function build(req) {
    const m = member(req), s = sessionFromRequest(req) || {}, d = await details(m);
    const missing = [];
    if (!d.discord) missing.push({ key: 'discord', label: 'Link your Discord', why: 'So the team can reach you and you get race messages.', fix: 'profile' });
    if (!d.zone) missing.push({ key: 'zone', label: 'Set your time zone', why: 'So race times show in your own time.', fix: 'profile' });
    if (!d.cat) missing.push({ key: 'cat', label: 'Your racing category is not known yet', why: 'It is read from ZwiftRacing once you have raced; staff can also set it.', fix: 'staff', soft: true });
    const out = [];
    for (const id of ['zrl', 'ttt', 'ladder', 'dirt']) {
      let st;
      if (s.assoc === true) st = { open: false, signedUp: false, note: 'Race series are for full members. You can upgrade from the Become a member page.' };
      else if (series[id]) st = await series[id].state(m, d).catch(() => ({ open: false, signedUp: false, note: 'Not available right now.' }));
      else st = await interestState(id, m);
      out.push({ id, label: NAMES[id], ...st });
    }
    return { profile: { name: m.name, zwid: m.zwid, zone: d.zone || '', discord: !!d.discord, cat: d.cat || '', regions: regionsOf(d.zone) }, missing, series: out };
  }

  const routes = {
    'GET /api/me/signups': async req => build(req),
    'POST /api/me/signups': async (req, body) => {
      const m = member(req), id = String(body.series || ''), s = sessionFromRequest(req) || {};
      await act(req, m, id, body, s.assoc === true);
      return build(req);
    },
    // Captains and staff of a series see who has put their name forward.
    'GET /api/ladder/interest': async req => interestList(req, 'ladder'),
    'GET /api/drs/interest': async req => interestList(req, 'dirt'),
  };
  // The one place a series sign-up happens: the app's own page and the shareable event links both come through here.
  async function act(req, m, id, body, assoc) {
    if (!NAMES[id]) throw new HttpError(400, 'Choose a series.');
    if (assoc === true) throw new HttpError(403, 'Race series are for full members. You can upgrade from the Become a member page.');
    const d = await details(m), out = body.out === true;
    if (series[id]) { if (out) await series[id].withdraw(req, m); else await series[id].signUp(req, m, d, body); }
    else if (out) await redis([['HDEL', INTEREST[id], m.zwid]]);
    else {
      const zmap = Number(body && body.zmap);
      if (id === 'ladder' && !(zmap > 0 && zmap < 10)) throw new HttpError(400, 'Add your zMAP in w/kg (for example 4.26, from zwift.com → your profile → Power). Ladder teams are picked inside a 1.20 w/kg zMAP spread, so captains need it.');
      await redis([['HSET', INTEREST[id], m.zwid, JSON.stringify({ name: m.name, at: new Date(now()).toISOString(), cat: d.cat || '', discord: !!d.discord, ...(id === 'ladder' ? { zmap: Math.round(zmap * 100) / 100 } : {}) })]]);
    }
  }
  // For a shareable link, which has a rider (checked by the link) but no signed-in request of its own.
  const actAs = (m, id, body, assoc) => act(asMember(m.zwid, m.name), m, id, body, assoc);
  const stateOf = async (m, id) => {
    if (!NAMES[id]) return null; const d = await details(m);
    return series[id] ? { id, ...(await series[id].state(m, d).catch(() => ({ open: false, signedUp: false, note: 'Not available right now.' }))) } : { id, ...(await interestState(id, m)) };
  };
  async function interestList(req, id) {
    requireRole(req, ['admin', 'mod']);
    const [raw] = await redis([['HGETALL', INTEREST[id]]]), list = [];
    for (let i = 0; i < (raw || []).length; i += 2) { const v = parse(raw[i + 1]); if (v) list.push({ zwid: raw[i], ...v }); }
    return { riders: list.sort((a, b) => String(a.at).localeCompare(String(b.at))) };
  }
  return { routes, build, actAs, stateOf, handles: id => !!NAMES[id] };
};
