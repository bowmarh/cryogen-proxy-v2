'use strict';
// Ride partners (the Peloton/Duolingo "friends" idea): two members who opt in are paired, and when one of them has ridden a social ride this week
// and the other has not, the other gets one friendly nudge (Fri to Sun, once per week). Nothing is shared except the partner's first name.
// Hash cg:partners (zwid -> { zwid, name, at, with }). Pairing is automatic: the member who has waited longest is matched first.
const KEY = 'cg:partners';
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const first = s => String(s || '').trim().split(/\s+/)[0] || 'your partner';
// Pure: the longest-waiting unpaired member other than `me`, or null.
function pickPartner(entries, me) {
  return entries.filter(e => e && e.zwid !== me && !e.with).sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.zwid).localeCompare(String(b.zwid)))[0] || null;
}
// Pure: nudges for a week. `rode` is the set of normalised names who have ridden this week. Only pairs where exactly one has ridden; Fri (5) to Sun (0).
function nudgesFor(entries, rode, now) {
  const dow = new Date(now).getUTCDay(); if (!(dow === 5 || dow === 6 || dow === 0)) return [];
  const by = new Map(entries.filter(Boolean).map(e => [e.zwid, e])), out = [];
  for (const e of entries) {
    if (!e || !e.with) continue;
    const p = by.get(e.with); if (!p || p.with !== e.zwid) continue;
    if (!rode.has(norm(p.name)) || rode.has(norm(e.name))) continue;
    out.push({ to: e.zwid, name: e.name, partner: first(p.name) });
  }
  return out;
}
module.exports = function createPartners({ redis, HttpError, memberFromRequest, notify, rodeThisWeek, siteUrl = '', now = () => Date.now() }) {
  const who = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  async function all() { const [flat] = await redis([['HGETALL', KEY]]), o = []; for (let i = 1; i < (flat || []).length; i += 2) o.push(parse(flat[i])); return o.filter(Boolean); }
  const routes = {
    'GET /api/partners': async req => {
      const m = who(req), list = await all(), me = list.find(e => e.zwid === m.zwid);
      const p = me && me.with ? list.find(e => e.zwid === me.with) : null;
      return { joined: !!me, partner: p ? { name: first(p.name) } : null, waiting: list.filter(e => !e.with && e.zwid !== m.zwid).length };
    },
    'POST /api/partners/join': async req => {
      const m = who(req), list = await all(); if (list.find(e => e.zwid === m.zwid)) return { ok: true };
      const mine = { zwid: m.zwid, name: String(m.name || '').slice(0, 40), at: new Date(now()).toISOString(), with: '' }, other = pickPartner(list, m.zwid);
      if (other) { mine.with = other.zwid; await redis([['HSET', KEY, other.zwid, JSON.stringify({ ...other, with: m.zwid })]]); }
      await redis([['HSET', KEY, m.zwid, JSON.stringify(mine)]]); return { ok: true, partner: other ? first(other.name) : null };
    },
    // Leaving frees the partner, who goes back to waiting (keeping their original place in the queue).
    'POST /api/partners/leave': async req => {
      const m = who(req), list = await all(), me = list.find(e => e.zwid === m.zwid), ops = [['HDEL', KEY, m.zwid]];
      const p = me && me.with && list.find(e => e.zwid === me.with);
      if (p) ops.push(['HSET', KEY, p.zwid, JSON.stringify({ ...p, with: '' })]);
      await redis(ops); return { ok: true };
    },
  };
  async function runSchedule(t = now()) {
    const list = await all(); const rode = new Set(); try { for (const n of await rodeThisWeek()) rode.add(norm(n)); } catch (e) { return []; }
    const week = Math.floor(t / (7 * 86400000)), done = [];
    for (const n of nudgesFor(list, rode, t)) {
      const sent = await notify(n.to, `Your ride partner ${n.partner} has ridden a social ride this week. Join one before Sunday and keep each other going: ${siteUrl}`, { kind: 'partner', key: `partner:${n.to}:${week}` });
      if (sent) done.push(`partner-${n.to}`);
    }
    return done;
  }
  return { routes, runSchedule };
};
module.exports.pickPartner = pickPartner; module.exports.nudgesFor = nudgesFor;
