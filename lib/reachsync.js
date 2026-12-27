'use strict';
// Hostinger Reach contact sync. cryogen.team pushes a signed "member_synced" event (same HMAC rule as members-changed); this module adds or updates
// that person in Reach and tags them. The Hostinger API token lives ONLY in this app's Hostinger Node env vars (REACH_API_TOKEN), never on the website.
// Off by default: it does nothing until REACH_API_TOKEN and REACH_PROFILE_UUID are set (and REACH_SYNC is not "0"). It never throws to its caller:
// a Reach problem (plan full, bad token, network) is reported in the result and the member sync carries on.
const BASE = 'https://developers.hostinger.com/api/reach/v1';
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

// Which tags a member gets. Only the "Full member" / "Associate" tags are managed here; any other tags set in Reach are left alone.
function tagsFor({ tier, zwift_id } = {}) {
  const out = [];
  if (tier === 'full') out.push('Full member'); else if (tier === 'half') out.push('Associate');
  if (!zwift_id) out.push('No Zwift ID');
  return out;
}
function splitName(name) {
  const p = clean(name, 120).split(/\s+/).filter(Boolean);
  return { name: p[0] || '', surname: p.slice(1).join(' ') };
}

module.exports = function createReach({ fetchImpl = (...a) => fetch(...a), env = () => process.env } = {}) {
  const settings = () => { const e = env(); return { configured: !!(e.REACH_API_TOKEN && e.REACH_PROFILE_UUID) && e.REACH_SYNC !== '0' }; };
  const tagIds = new Map();   // name -> uuid, remembered for this process

  async function api(method, path, body) {
    const e = env();
    let r;
    try {
      r = await fetchImpl(`${BASE}${path}`, { method, headers: { Authorization: `Bearer ${e.REACH_API_TOKEN}`, 'content-type': 'application/json', accept: 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
    } catch (err) { return { ok: false, status: 0, error: 'Reach could not be reached.' }; }
    const text = await r.text().catch(() => '');
    let json = null; try { json = text ? JSON.parse(text) : null; } catch (err) { /* not JSON */ }
    return { ok: r.ok, status: r.status, json, error: r.ok ? '' : clean((json && (json.message || json.error)) || text, 200) || `HTTP ${r.status}` };
  }

  async function tagUuids(profile, names) {
    const need = names.filter(n => !tagIds.has(n));
    if (need.length) {
      const r = await api('POST', `/profiles/${profile}/tags`, { names: need });
      const list = r.ok && r.json && (Array.isArray(r.json) ? r.json : r.json.data);
      if (Array.isArray(list)) for (const t of list) if (t && t.name && t.uuid) tagIds.set(t.name, t.uuid);
    }
    return names.map(n => tagIds.get(n)).filter(Boolean);
  }

  // m: { email, name, tier, zwift_id }. Returns { ok, action } or { ok: false, reason }.
  async function syncMember(m) {
    if (!settings().configured) return { ok: false, skipped: true, reason: 'Reach sync is not set up.' };
    const email = clean(m && m.email, 254).toLowerCase();
    if (!EMAIL.test(email)) return { ok: false, reason: 'No usable email.' };
    const profile = encodeURIComponent(clean(env().REACH_PROFILE_UUID, 60));
    const nm = splitName(m.name), tags = await tagUuids(profile, tagsFor(m));
    const made = await api('POST', `/profiles/${profile}/contacts`, { email, ...(nm.name ? { name: nm.name } : {}), ...(nm.surname ? { surname: nm.surname } : {}), note: 'Synced from cryogen.team', ...(tags.length ? { tag_uuids: tags } : {}) });
    if (made.ok) return { ok: true, action: 'created' };
    if (made.status === 401 || made.status === 403) return { ok: false, reason: 'Reach refused the token.' };
    if (made.status === 402) return { ok: false, reason: 'The Reach plan is full or does not allow this.' };
    // Already there (or refused for another reason): find them and just tag them.
    const found = await api('GET', `/profiles/${profile}/contacts?search=${encodeURIComponent(email)}&per_page=5`);
    const hit = found.ok && found.json && Array.isArray(found.json.data) ? found.json.data.find(c => String(c.email || '').toLowerCase() === email) : null;
    if (!hit) return { ok: false, reason: made.error || `Reach answered ${made.status}.` };
    for (const t of tags) await api('POST', `/profiles/${profile}/tags/${encodeURIComponent(t)}/contacts`, { contact_uuids: [hit.uuid] });
    return { ok: true, action: 'updated' };
  }

  return { settings, syncMember, tagsFor, splitName };
};
module.exports.tagsFor = tagsFor;
