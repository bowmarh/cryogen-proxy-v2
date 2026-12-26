'use strict';
// "Never opened the app": staff list of active club members who have not yet signed in to the club app. The app notes the first time each rider
// signs in (from the website), so the list is honest only from the day tracking began: riders who joined before then and opened the app earlier
// show up until their next sign-in. Staff only; nothing is sent to riders.
// Lives outside api/ on purpose (every file in api/ becomes a public function).
module.exports = function createAppOpen({ redis, requireRole, members }) {
  const K = { first: 'cg:appopen:first', last: 'cg:appopen:last', since: 'cg:appopen:since' };
  const pairs = flat => { const o = {}; for (let i = 0; i < (flat || []).length; i += 2) o[flat[i]] = flat[i + 1]; return o; };

  // Pure. members: [{zwid, name, status, tier, joined}], opened: {zwid: iso}. Newest joiners first; riders who joined before tracking began are flagged.
  function listPure(ms, opened, since) {
    return (ms || []).filter(m => m && m.zwid && m.status === 'active' && !(opened || {})[String(m.zwid)])
      .map(m => ({ zwid: String(m.zwid), name: m.name || String(m.zwid), tier: m.tier || '', joined: m.joined || '', beforeTracking: !!(since && m.joined && m.joined < since) }))
      .sort((a, b) => String(b.joined).localeCompare(String(a.joined)));
  }
  // Called at every website sign-in. Never throws: a failed note must not stop a rider getting in.
  async function note(zwid) {
    try { const now = new Date().toISOString(); await redis([['HSETNX', K.first, String(zwid), now], ['HSET', K.last, String(zwid), now], ['SETNX', K.since, now]]); } catch (e) { /* tracking only */ }
  }
  const routes = {
    'GET /api/staff/never-opened': async req => {
      requireRole(req, ['admin', 'mod']);
      const [first, since] = await redis([['HGETALL', K.first], ['GET', K.since]]);
      const rows = listPure(await members(), pairs(first), since);
      return { since: since || null, count: rows.length, rows: rows.slice(0, 300) };
    },
  };
  return { routes, listPure, note, K };
};
