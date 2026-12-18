'use strict';
// People directory (the Slack / HubSpot "contact card" idea): every person the club touches in one searchable list, found by name, Zwift ID, user name, email or Discord handle.
// Staff see everything and can keep a private note; a member sees only a short public card (name, category, tier, member since) about a clubmate.
// Sources, all read-only here: the club roster and member records, WordPress users (email and user name, matched by name), saved Discord links, staff accounts, buddies and anniversaries.
const NOTES = 'cg:people:notes', STAFF = 'cg:staff:users';
const parse = v => { try { return JSON.parse(v); } catch (e) { return null; } };
const norm = s => String(s == null ? '' : s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9@.+_ -]/g, ' ').replace(/\s+/g, ' ').trim();
const nameKey = s => norm(s).replace(/[^a-z0-9]/g, '');
module.exports = function createPeople({ redis, HttpError, requireRole, memberFromRequest, roleFromRequest, roster, wpUsers, loadLinks, siteUrl = '', now = () => Date.now() }) {
  const pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
  let cache = null;
  async function directory() {
    if (cache && now() - cache.at < 15000) return cache.list;
    const [r, wp, links, staffRaw, since, buddies, notes] = await Promise.all([
      roster().catch(() => ({ riders: [], members: [] })), Promise.resolve().then(() => wpUsers()).catch(() => []), Promise.resolve().then(() => loadLinks()).catch(() => ({})),
      redis([['HGETALL', STAFF]]).then(x => x[0]).catch(() => []), redis([['HGETALL', 'cg:community:since']]).then(x => x[0]).catch(() => []), redis([['HGETALL', 'cg:community:buddies']]).then(x => x[0]).catch(() => []), redis([['HGETALL', NOTES]]).then(x => x[0]).catch(() => [])]);
    const byId = new Map(), wpByName = new Map((wp || []).map(u => [nameKey(u.name), u]));
    const sinceBy = new Map(pairs(since).map(([z, v]) => [z, (parse(v) || {}).date || ''])), noteBy = new Map(pairs(notes).map(([z, v]) => [z, parse(v) || {}]));
    const buddyOf = z => pairs(buddies).map(([, v]) => parse(v)).filter(b => b && b.newcomer && b.buddy).map(b => b.newcomer.zwid === z ? `Buddy: ${b.buddy.name}` : b.buddy.zwid === z ? `Looks after ${b.newcomer.name}` : '').filter(Boolean);
    for (const x of r.riders || []) byId.set(String(x.riderId), { zwid: String(x.riderId), name: x.name || '', category: x.zpCategory || '', vELO: x.race && x.race.current && x.race.current.rating ? Math.round(x.race.current.rating) : null, country: x.country || '' });
    for (const m of Array.isArray(r.members) ? r.members : []) if (/^\d+$/.test(String(m.zwift_id))) { const z = String(m.zwift_id), o = byId.get(z) || { zwid: z, category: '', vELO: null }; byId.set(z, { ...o, name: m.name || o.name || '', status: m.status || '', tier: m.tier || '' }); }
    const list = [...byId.values()].map(p => {
      const u = wpByName.get(nameKey(p.name)), l = (links || {})[p.zwid], n = noteBy.get(p.zwid);
      return { kind: 'rider', zwid: p.zwid, name: p.name, status: p.status || '', tier: p.tier || '', category: p.category, vELO: p.vELO, email: u ? u.email || '' : '', username: u ? u.slug || u.username || '' : '', wpId: u ? u.id : null,
        discordId: l ? l.id : '', discordTag: l ? l.tag || '' : '', discordVerified: l ? !!l.verified : false, since: sinceBy.get(p.zwid) || '', buddy: buddyOf(p.zwid), note: n ? n.text || '' : '', noteBy: n ? n.by || '' : '' };
    });
    for (const [username, v] of pairs(staffRaw)) { const u = parse(v); if (u) list.push({ kind: 'staff', zwid: '', name: u.name || username, username, role: u.role, email: u.email || '', discordId: '', discordTag: '', buddy: [], note: '' }); }
    cache = { at: now(), list }; return list;
  }
  // Typo tolerance (the Algolia / Spotlight idea): when nothing matches exactly, a word still finds a name word that is one slip away
// (two for long words): "Rick Bowmn" finds Rick Bowman.
const within = (a, b, max) => {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) { const cur = [i]; for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[b.length] <= max;
};
const fuzzyHit = (word, tokens) => word.length >= 4 && tokens.some(t => within(word, t.slice(0, word.length + 1), word.length >= 7 ? 2 : 1) || within(word, t, word.length >= 7 ? 2 : 1));
  const hay = p => norm([p.name, p.zwid, p.username, p.email, p.discordId, p.discordTag, p.status, p.tier, p.category, p.role, p.kind === 'staff' ? 'staff ' + (p.role || '') : ''].join(' '));
  const staffOf = req => ['admin', 'mod'].includes(roleFromRequest(req));
  const full = p => ({ ...p, links: { discord: p.discordId ? `https://discord.com/users/${p.discordId}` : '', email: p.email ? `mailto:${p.email}` : '', wordpress: p.wpId && siteUrl ? `https://cryogen.team/wp-admin/user-edit.php?user_id=${p.wpId}` : '', zwiftracing: p.zwid ? `https://www.zwiftracing.app/riders/${p.zwid}` : '' } });
  const pub = p => ({ kind: p.kind, zwid: p.zwid, name: p.name, category: p.category, tier: p.tier, since: p.since });
  return {
    'GET /api/people/search': async (req, body, query) => {
      requireRole(req, ['admin', 'mod']);
      const words = norm(query && query.q).split(' ').filter(Boolean); if (!words.length || words.join('').length < 2) return { people: [] };
      const out = []; for (const p of await directory()) { const h = hay(p); if (!words.every(w => h.includes(w))) continue;
        const f = words[0], s = p.zwid === f || p.username === f || norm(p.email) === f ? 0 : norm(p.name) === words.join(' ') ? 1 : norm(p.name).startsWith(f) ? 2 : p.zwid.startsWith(f) ? 3 : 4; out.push([s, norm(p.name), p]); }
      if (!out.length) for (const p of await directory()) { const t = norm([p.name, p.username, p.discordTag].join(' ')).split(' ').filter(Boolean); if (words.every(w => hay(p).includes(w) || fuzzyHit(w, t))) out.push([5, norm(p.name), p]); }
      return { people: out.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])).slice(0, 20).map(x => full(x[2])) };
    },
    'GET /api/people/card': async (req, body, query) => {
      const m = memberFromRequest(req), staff = staffOf(req); if (!m && !staff) throw new HttpError(401, 'Sign in with your cryogen.team account.');
      const z = String((query && query.zwid) || ''), key = String((query && query.user) || '');
      const p = (await directory()).find(x => (z && x.zwid === z) || (staff && key && x.kind === 'staff' && x.username === key)); if (!p) throw new HttpError(404, 'No one found with that ID.');
      return { person: staff ? full(p) : pub(p), staff };
    },
    'POST /api/people/note': async (req, body) => {
      requireRole(req, ['admin', 'mod']); const z = String(body.zwid || ''); if (!/^\d{1,12}$/.test(z)) throw new HttpError(400, 'A Zwift ID is needed.');
      const text = String(body.note == null ? '' : body.note).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f<>]/g, ' ').trim().slice(0, 500);
      await redis([text ? ['HSET', NOTES, z, JSON.stringify({ text, by: String(body.by || '').slice(0, 40), at: new Date(now()).toISOString() })] : ['HDEL', NOTES, z]]); cache = null; return { ok: true };
    },
    flush: () => { cache = null; },
  };
};
