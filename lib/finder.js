'use strict';
// Staff find-anything box (the Slack / Notion "jump to" idea): type a name or Zwift ID, see the rider's membership, buddy and anniversary at once.
// Also "who's riding": the next ride with how many have said yes and their first names (nobody's surname or ID leaves the server).
module.exports = function createFinder({ redis, HttpError, requireRole, memberFromRequest, roster, ridesKey, rsvpsKey, now = () => Date.now() }) {
  const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
  const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const first = n => String(n || '').replace(/\s*[\[(].*$/, '').trim().split(/\s+/)[0] || 'A rider';
  const day = ms => new Date(ms).toISOString().slice(0, 10);
  async function hash(key) { const [raw] = await redis([['HGETALL', key]]), out = []; for (let i = 0; i < (raw || []).length; i += 2) { const v = parse(raw[i + 1]); if (v) out.push([raw[i], v]); } return out; }

  const routes = {
    'GET /api/staff/find': async (req, body, query) => {
      requireRole(req, ['admin', 'mod']);
      const q = norm(query && query.q); if (q.length < 2) return { hits: [] };
      const { riders = [], members } = await roster(), byId = new Map();
      for (const r of riders) byId.set(String(r.riderId), { zwid: String(r.riderId), name: r.name || '', inClub: true });
      for (const m of Array.isArray(members) ? members : []) if (/^\d+$/.test(String(m.zwift_id))) byId.set(String(m.zwift_id), { ...(byId.get(String(m.zwift_id)) || {}), zwid: String(m.zwift_id), name: m.name || (byId.get(String(m.zwift_id)) || {}).name || '', status: m.status || '', tier: m.tier || '' });
      const [buddies, since] = await Promise.all([hash('cg:community:buddies'), hash('cg:community:since')]);
      const hits = [...byId.values()].filter(r => norm(r.name).includes(q) || r.zwid.startsWith(q.replace(/\s/g, ''))).slice(0, 20).map(r => {
        const pairs = buddies.map(b => b[1]).filter(b => b.newcomer.zwid === r.zwid || b.buddy.zwid === r.zwid).map(b => (b.newcomer.zwid === r.zwid ? `buddy: ${b.buddy.name}` : `looks after ${b.newcomer.name}`));
        const s = since.find(x => x[0] === r.zwid);
        return { ...r, buddy: pairs, since: s ? s[1].date : '' };
      });
      return { hits };
    },
    'GET /api/rides/whos-riding': async req => {
      if (!memberFromRequest(req)) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const t = day(now()), rides = (await hash(ridesKey)).map(x => x[1]).filter(r => r && r.id && String(r.date).slice(0, 10) >= t).sort((a, b) => String(a.date).localeCompare(String(b.date)));
      const next = rides[0]; if (!next) return { ride: null };
      const [raw] = await redis([['HGETALL', rsvpsKey]]), names = [];
      for (let i = 0; i < (raw || []).length; i += 2) if (String(raw[i]).startsWith(`${next.id}|`)) { const e = parse(raw[i + 1]); if (e && e.name) names.push(first(e.name)); }
      return { ride: { id: String(next.id), title: String(next.title || 'Club ride').slice(0, 80), date: String(next.date).slice(0, 10), going: names.length, names: names.slice(0, 12) } };
    },
  };
  return { routes };
};
