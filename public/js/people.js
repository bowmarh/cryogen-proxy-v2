'use strict';
// 👥 People: a hover (or tap) card for anyone shown by Zwift ID anywhere in the app, and a People section in Quick find (Ctrl/Cmd+K or "/")
// that finds a person by name, Zwift ID, user name, email or Discord handle. Staff see every detail and can edit the Discord ID and a private note;
// members see only a short public card about a clubmate.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const staff = () => ['admin', 'mod'].includes(window.role || sessionStorage.getItem('role'));
  const signed = () => !!(window.role || sessionStorage.getItem('role'));
  const cache = new Map(); let card = null, timer = null, current = '';
  async function get(path) { const r = await fetch(path, { headers: hdr() }); if (!r.ok) return null; return r.json(); }
  async function person(id) { const k = String(id); const hit = cache.get(k); if (hit && Date.now() - hit.at < 15000) return hit.p; const d = await get('/api/people/card?' + (/^\d+$/.test(k) ? 'zwid=' : 'user=') + encodeURIComponent(k.replace(/^staff:/, ''))); if (!d) return null; cache.set(k, { at: Date.now(), p: d.person }); return d.person; }
  const row = (k, v) => v ? `<div style="display:flex;gap:8px;font-size:12px;margin:2px 0"><span style="color:#8b95a5;min-width:70px">${k}</span><span style="word-break:break-all">${v}</span></div>` : '';
  const btn = (label, attrs) => `<button type="button" ${attrs} style="padding:4px 9px;font-size:11px;border-radius:7px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.05);color:#e5e7eb;cursor:pointer">${label}</button>`;
  const link = (label, href) => href ? `<a href="${E(href)}" target="_blank" rel="noopener" style="padding:4px 9px;font-size:11px;border-radius:7px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.05);color:var(--accent);text-decoration:none">${label}</a>` : '';
  function html(p) {
    const st = staff(), id = p.kind === 'staff' ? 'staff:' + p.username : p.zwid;
    const tags = [p.category && `Cat ${p.category}`, p.tier && (p.tier === 'half' || p.tier === 'associate' ? 'Associate' : 'Full member'), p.status, p.role && `Staff: ${p.role}`].filter(Boolean).map(E).join(' · ');
    let b = `<div style="font-weight:800;font-size:14px">${E(p.name)}</div><div style="font-size:11px;color:#9ca3af;margin-bottom:6px">${tags}${p.vELO ? ` · vELO ${p.vELO}` : ''}</div>`;
    b += row('Zwift ID', E(p.zwid)) + row('Member since', E(p.since));
    if (st) {
      b += row('User name', E(p.username)) + row('Email', p.email ? `<a href="mailto:${E(p.email)}" style="color:var(--accent)">${E(p.email)}</a>` : '<i style="color:#8b95a5">not found</i>') +
        row('Discord', p.discordId ? `${E(p.discordTag || p.discordId)}${p.discordVerified ? ' ✅' : ' ⏳ not verified'}` : '<i style="color:#8b95a5">not linked</i>') + row('Buddy', E((p.buddy || []).join(', '))) + row('Note', E(p.note));
      b += `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">${p.zwid ? btn('Open rider', `data-act="open" data-id="${E(p.zwid)}"`) : ''}${link('Discord', p.links && p.links.discord)}${link('Email', p.links && p.links.email)}${link('WordPress', p.links && p.links.wordpress)}${link('ZwiftRacing', p.links && p.links.zwiftracing)}${btn('Copy ID', `data-act="copy" data-id="${E(p.zwid || p.username)}"`)}</div>`;
      if (p.zwid) b += `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">${btn('✎ Discord ID', `data-act="discord" data-id="${E(p.zwid)}" data-cur="${E(p.discordId)}"`)}${btn('✎ Note', `data-act="note" data-id="${E(p.zwid)}" data-cur="${E(p.note)}"`)}</div>`;
    }
    return b + `<span data-id="${E(id)}" hidden></span>`;
  }
  function hide() { if (card) { card.remove(); card = null; } current = ''; clearTimeout(timer); }
  async function show(el) {
    const id = el.dataset.zwid; if (!id || !signed()) return; if (card && current === id) return; hide(); current = id;
    const p = await person(id); if (!p || current !== id) return;
    card = document.createElement('div'); card.id = 'person-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', `Details for ${p.name}`); card.tabIndex = -1;
    card.style.cssText = 'position:fixed;z-index:10000;width:min(300px,calc(100vw - 24px));background:#0f172a;border:1px solid rgba(255,255,255,.18);border-radius:12px;padding:12px 14px;color:#e5e7eb;box-shadow:0 12px 40px rgba(0,0,0,.5)';
    card.innerHTML = html(p) + '<button type="button" data-act="close" aria-label="Close" style="position:absolute;top:6px;right:8px;background:none;border:0;color:#9ca3af;font-size:16px;cursor:pointer">×</button>';
    document.body.appendChild(card);
    const r = el.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight;
    card.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px'; card.style.top = (r.bottom + h + 12 < window.innerHeight ? r.bottom + 6 : Math.max(8, r.top - h - 6)) + 'px';
    card.onmouseleave = () => { timer = setTimeout(hide, 400); }; card.onmouseenter = () => clearTimeout(timer);
    card.onclick = async e => {
      const b = e.target.closest('[data-act]'); if (!b) return; const a = b.dataset.act, z = b.dataset.id;
      if (a === 'close') hide();
      else if (a === 'open' && typeof openRider === 'function') { hide(); openRider(String(z), ''); }
      else if (a === 'copy') { try { await navigator.clipboard.writeText(z); b.textContent = 'Copied ✓'; } catch (x) { b.textContent = z; } }
      else if (a === 'discord') { const v = prompt('Discord user ID (17 to 19 digits). Leave empty to unlink.', b.dataset.cur || ''); if (v === null) return; const r2 = await fetch('/api/comms/link', { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify({ zwid: z, discordId: v.trim() }) }); const d = await r2.json().catch(() => ({})); if (!r2.ok) alert(d.error || 'That did not work.'); else { cache.clear(); const el2 = document.querySelector(`[data-zwid="${z}"]`) || el; hide(); show(el2); } }
      else if (a === 'note') { const v = prompt('Private staff note (only staff see it). Leave empty to clear.', b.dataset.cur || ''); if (v === null) return; const r2 = await fetch('/api/people/note', { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify({ zwid: z, note: v }) }); if (!r2.ok) alert('That did not work.'); else { cache.clear(); hide(); show(el); } }
    };
  }
  // Anything that opens a rider's profile is also a hover target.
  function tag(root) { (root.querySelectorAll ? root.querySelectorAll('[onclick*="openRider("]:not([data-zwid])') : []).forEach(el => { const m = /openRider\('(\d+)'/.exec(el.getAttribute('onclick') || ''); if (m) el.dataset.zwid = m[1]; }); }
  document.addEventListener('mouseover', e => { const el = e.target.closest && e.target.closest('[data-zwid]'); if (!el || (card && card.contains(el))) return; clearTimeout(timer); timer = setTimeout(() => show(el), 350); });
  document.addEventListener('mouseout', e => { const el = e.target.closest && e.target.closest('[data-zwid]'); if (el && !(card && card.contains(e.relatedTarget))) { clearTimeout(timer); timer = setTimeout(hide, 500); } });
  document.addEventListener('focusin', e => { const el = e.target.closest && e.target.closest('[data-zwid]'); if (el) show(el); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
  document.addEventListener('click', e => { if (card && !card.contains(e.target) && !(e.target.closest && e.target.closest('[data-zwid]'))) hide(); });
  // Touch screens have no hover: a long press (half a second) on a person opens the card, and the tap that follows is ignored.
  let press = null; document.addEventListener('touchstart', e => { const el = e.target.closest && e.target.closest('[data-zwid]'); if (!el) return; press = setTimeout(() => { press = 'fired'; show(el); }, 500); }, { passive: true });
  document.addEventListener('touchend', e => { if (press === 'fired') { e.preventDefault(); } clearTimeout(press); press = null; });
  document.addEventListener('touchmove', () => { clearTimeout(press); press = null; }, { passive: true });
  // The People section under Quick find: server search over name, ID, user name, email and Discord.
  let qt = null;
  document.addEventListener('input', e => {
    if (!e.target || e.target.id !== 'qf-q' || !staff()) return; clearTimeout(qt); const q = e.target.value.trim();
    qt = setTimeout(async () => {
      let box = document.getElementById('qf-people'); const host = document.getElementById('qf-r'); if (!host) return;
      if (!box) { box = document.createElement('div'); box.id = 'qf-people'; host.after(box); }
      if (q.length < 2) { box.innerHTML = ''; return; }
      const d = await get('/api/people/search?q=' + encodeURIComponent(q)); if (!d || e.target.value.trim() !== q) return;
      box.innerHTML = d.people.length ? `<div style="font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#9aa3b2;padding:10px 10px 2px">People</div>` + d.people.map(p => `<div tabindex="0" data-zwid="${E(p.kind === 'staff' ? 'staff:' + p.username : p.zwid)}" ${p.zwid ? `onclick="QuickFind.close();openRider('${E(p.zwid)}','')"` : ''} style="padding:8px 10px;border-radius:8px;cursor:pointer;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap"><b>${E(p.name)}</b><span style="font-size:11px;color:#9ca3af">${p.zwid ? 'ID ' + E(p.zwid) : 'Staff: ' + E(p.role)}</span><span style="font-size:11px;color:#8b95a5">${E([p.username, p.email, p.discordTag || p.discordId].filter(Boolean).join(' · '))}</span></div>`).join('') : '';
    }, 250);
  });
  const obs = new MutationObserver(ms => { for (const m of ms) m.addedNodes.forEach(n => { if (n.nodeType === 1) { if (n.matches && n.matches('[onclick*="openRider("]:not([data-zwid])')) tag({ querySelectorAll: () => [n] }); tag(n); } }); });
  function start() { tag(document); obs.observe(document.documentElement, { childList: true, subtree: true }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  window.People = { show, hide, person };
})();
