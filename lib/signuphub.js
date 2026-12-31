'use strict';
// One page to sign up for every race series (the "one-tap, pre-filled" idea from Eventbrite and Strava club events). The rider's details come from what the app
// already knows: their membership, linked Discord, time zone and last sign-up. Anything missing is flagged with where to fix it. ZRL and TTT use their own
// sign-up lists; the Ladder and DIRT series are run by captains, so a rider there "puts their name forward" to a list the staff of that series see.
module.exports = function createSignupHub({ redis, HttpError, requireRole, memberFromRequest, sessionFromRequest, series, details, regionsOf, asMember = null, inTeam = async () => false, now = () => Date.now() }) {
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const INTEREST = { ladder: 'cg:interest:ladder', dirt: 'cg:interest:drs' };
  const HOPED = 'cg:interest:hoped';
  const NAMES = { zrl: 'ZRL', ttt: 'TTT', ladder: 'Ladder', dirt: 'DIRT Series' };
  const member = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };

  // Where a rider's name has got to: waiting (nobody has looked), seen (a captain or staff member has), or in a team.
  const statusOf = (mine, team) => !mine ? '' : team ? 'team' : mine.seen ? 'seen' : 'waiting';
  const STATUS_NOTE = { waiting: 'Your name is on the list. The captains have not looked yet.', seen: 'A captain has seen your name. They will be in touch about a place.', team: 'You are in a team. Check the series page for your team.' };
  async function interestState(id, m) {
    const [raw] = await redis([['HGET', INTEREST[id], m.zwid]]), mine = parse(raw);
    const team = mine ? await inTeam(id, m.zwid).catch(() => false) : false, status = statusOf(mine, team);
    return { open: true, signedUp: !!mine, status, zmap: mine && mine.zmap || null, note: mine ? STATUS_NOTE[status] : id === 'ladder' ? 'Put your name forward with your zMAP (w/kg, from zwift.com → your profile → Power) and the captains will see it. Ladder teams are picked inside a 1.20 w/kg zMAP spread.' : 'Put your name forward and the captains will see it.' };
  }
  async function build(req) {
    const m = member(req), s = sessionFromRequest(req) || {}, d = await details(m);
    const missing = [];
    if (!d.discord) missing.push({ key: 'discord', label: 'Connect your Discord', why: 'One tap. The name you gave when you joined is only a note: connecting it lets the team reach you and sends you race messages.', fix: 'profile' });
    if (!d.zone) missing.push({ key: 'zone', label: 'Set your time zone', why: 'So race times show in your own time.', fix: 'profile' });
    if (!d.cat) missing.push({ key: 'cat', label: 'Your racing category is not known yet', why: 'It is read from ZwiftRacing once you have raced; staff can also set it.', fix: 'staff', soft: true });
    const [hopedRaw] = await redis([['HGET', HOPED, m.zwid]]), hoped = parse(hopedRaw) || [];   // ticked on the join form: interest, to be confirmed here
    const out = [];
    for (const id of ['zrl', 'ttt', 'ladder', 'dirt']) {
      let st;
      if (series[id]) st = await series[id].state(m, d).catch(() => ({ open: false, signedUp: false, note: 'Not available right now.' }));
      else st = await interestState(id, m);
      out.push({ id, label: NAMES[id], ...st, hoped: !st.signedUp && hoped.includes(id) });
    }
    return { profile: { associate: s.assoc === true, name: m.name, zwid: m.zwid, zone: d.zone || '', discord: !!d.discord, cat: d.cat || '', regions: regionsOf(d.zone) }, missing, series: out };
  }

  const routes = {
    'GET /api/me/signups': async req => build(req),
    'POST /api/me/signups': async (req, body) => {
      const m = member(req), id = String(body.series || ''), s = sessionFromRequest(req) || {};
      await act(req, m, id, body, s.assoc === true);   // Associates can join every series too; staff see who is an Associate
      return build(req);
    },
    // The optional extras after signing up for ZRL: preferred team, happy to captain, a comment.
    'POST /api/me/zrl-details': async (req, body) => {
      const m = member(req), d = await details(m);
      if (!series.zrl || !series.zrl.details) throw new HttpError(404, 'Not available.');
      await series.zrl.details(req, m, d, body || {});
      return build(req);
    },
    // The optional extras after signing up for ZRL: preferred team, happy to captain, a comment.
    'POST /api/me/zrl-details': async (req, body) => {
      const m = member(req), d = await details(m);
      if (!series.zrl || !series.zrl.details) throw new HttpError(404, 'Not available.');
      await series.zrl.details(req, m, d, body || {});
      return build(req);
    },
    // Captains and staff of a series see who has put their name forward.
    'GET /api/ladder/interest': async req => interestList(req, 'ladder'),
    'GET /api/drs/interest': async req => interestList(req, 'dirt'),
    // A captain or staff member marks a name as seen (or not): the rider's card then says so.
    'POST /api/ladder/interest/seen': async (req, body) => markSeen(req, 'ladder', body),
    'POST /api/drs/interest/seen': async (req, body) => markSeen(req, 'dirt', body),
    // Many names at once (select, then Seen / Not seen / Remove), with the old records handed back so one tap can undo it.
    'POST /api/ladder/interest/bulk': async (req, body) => bulk(req, 'ladder', body),
    'POST /api/drs/interest/bulk': async (req, body) => bulk(req, 'dirt', body),
    'POST /api/ladder/interest/restore': async (req, body) => restore(req, 'ladder', body),
    'POST /api/drs/interest/restore': async (req, body) => restore(req, 'dirt', body),
  };
  // The one place a series sign-up happens: the app's own page and the shareable event links both come through here.
  async function act(req, m, id, body, assoc) {
    if (!NAMES[id]) throw new HttpError(400, 'Choose a series.');
    const dropHoped = async () => { const [r] = await redis([['HGET', HOPED, m.zwid]]), left = (parse(r) || []).filter(x => x !== id); await redis([left.length ? ['HSET', HOPED, m.zwid, JSON.stringify(left)] : ['HDEL', HOPED, m.zwid]]).catch(() => {}); };
    const d = await details(m), out = body.out === true;
    if (series[id]) { if (out) await series[id].withdraw(req, m); else await series[id].signUp(req, m, d, body); }
    else if (out) await redis([['HDEL', INTEREST[id], m.zwid]]);
    else {
      const zmap = Number(body && body.zmap);
      if (id === 'ladder' && !(zmap > 0 && zmap < 10)) throw new HttpError(400, 'Add your zMAP in w/kg (for example 4.26, from zwift.com → your profile → Power). Ladder teams are picked inside a 1.20 w/kg zMAP spread, so captains need it.');
      await redis([['HSET', INTEREST[id], m.zwid, JSON.stringify({ name: m.name, at: new Date(now()).toISOString(), cat: d.cat || '', discord: !!d.discord, ...(assoc === true ? { associate: true } : {}), ...(id === 'ladder' ? { zmap: Math.round(zmap * 100) / 100 } : {}) })]]);
    }
    if (!out) await dropHoped();
  }
  // For a shareable link, which has a rider (checked by the link) but no signed-in request of its own.
  const actAs = (m, id, body, assoc) => act(asMember(m.zwid, m.name), m, id, body, assoc);
  const stateOf = async (m, id) => {
    if (!NAMES[id]) return null; const d = await details(m);
    return series[id] ? { id, ...(await series[id].state(m, d).catch(() => ({ open: false, signedUp: false, note: 'Not available right now.' }))) } : { id, ...(await interestState(id, m)) };
  };
  async function markSeen(req, id, body) {
    requireRole(req, ['admin', 'mod']);
    const zwid = String(body.zwid || ''), [raw] = await redis([['HGET', INTEREST[id], zwid]]), mine = parse(raw);
    if (!mine) throw new HttpError(404, 'That rider is not on the list.');
    if (body.seen === false) delete mine.seen; else mine.seen = new Date(now()).toISOString();
    await redis([['HSET', INTEREST[id], zwid, JSON.stringify(mine)]]);
    return interestList(req, id);
  }
  async function bulk(req, id, body) {
    requireRole(req, ['admin', 'mod']);
    const action = String(body.action || ''); if (!['seen', 'unseen', 'remove'].includes(action)) throw new HttpError(400, 'Choose Seen, Not seen or Remove.');
    const zwids = [...new Set((Array.isArray(body.zwids) ? body.zwids : []).map(String).filter(Boolean))].slice(0, 200);
    if (!zwids.length) throw new HttpError(400, 'Tick at least one rider.');
    const raws = (await redis(zwids.map(z => ['HGET', INTEREST[id], z]))), undo = [], writes = [];
    zwids.forEach((z, i) => {
      const rec = parse(raws[i]); if (!rec) return; undo.push({ zwid: z, record: rec });
      if (action === 'remove') writes.push(['HDEL', INTEREST[id], z]);
      else { const n = { ...rec }; if (action === 'unseen') delete n.seen; else n.seen = n.seen || new Date(now()).toISOString(); writes.push(['HSET', INTEREST[id], z, JSON.stringify(n)]); }
    });
    if (writes.length) await redis(writes);
    return { done: undo.length, action, undo };
  }
  async function restore(req, id, body) {
    requireRole(req, ['admin', 'mod']);
    const items = (Array.isArray(body.undo) ? body.undo : []).slice(0, 200).filter(x => x && /^\d{1,12}$/.test(String(x.zwid)) && x.record && typeof x.record === 'object' && x.record.name);
    if (!items.length) throw new HttpError(400, 'Nothing to put back.');
    await redis(items.map(x => ['HSET', INTEREST[id], String(x.zwid), JSON.stringify(x.record)]));
    return { restored: items.length };
  }
  async function interestList(req, id) {
    requireRole(req, ['admin', 'mod']);
    const [raw] = await redis([['HGETALL', INTEREST[id]]]), list = [];
    for (let i = 0; i < (raw || []).length; i += 2) { const v = parse(raw[i + 1]); if (v) list.push({ zwid: raw[i], ...v }); }
    for (const r of list) r.status = statusOf(r, await inTeam(id, r.zwid).catch(() => false));
    return { riders: list.sort((a, b) => String(a.at).localeCompare(String(b.at))) };
  }
  return { routes, build, actAs, stateOf, handles: id => !!NAMES[id] };
};
