'use strict';
// ⭐ Pinned pages (the Notion / Slack "favourites" idea): a star in the header pins the page you are on, and Home shows your pinned pages as one-tap shortcuts.
// Kept in this browser only (nothing is sent), so each person, and each device, has their own.
(function () {
  const KEY = 'cg:pins', E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const read = () => { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.filter(x => /^[a-z0-9_-]{1,30}$/i.test(x)).slice(0, 12) : []; } catch (e) { return []; } };
  const write = a => { try { localStorage.setItem(KEY, JSON.stringify(a.slice(0, 12))); } catch (e) { /* not saved */ } };
  const cur = () => (((document.querySelector('.page.active') || {}).id) || '').replace(/^page-/, '');
  const navBtn = id => document.querySelector(`#main-nav .navbtn[onclick*="showTab('${id}'"]`);
  const label = id => { const b = navBtn(id); return b ? b.textContent.replace(/\s+/g, ' ').trim() : ''; };
  function toggle() { const id = cur(); if (!id || id === 'dashboard' || !navBtn(id)) return; const p = read(); const i = p.indexOf(id); if (i >= 0) p.splice(i, 1); else p.unshift(id); write(p); paint(); }
  function paint() {
    const b = document.getElementById('pin-btn'), id = cur();
    if (b) { const ok = !!id && id !== 'dashboard' && !!navBtn(id), on = ok && read().includes(id); b.style.display = ok ? '' : 'none'; b.textContent = on ? '⭐' : '☆'; b.title = on ? 'Unpin this page from Home' : 'Pin this page to Home'; b.setAttribute('aria-label', b.title); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
    let card = document.getElementById('pins-card'); const mine = read().filter(label);
    const home = document.getElementById('page-dashboard');
    if (!home) return;
    if (!mine.length) { if (card) card.remove(); return; }
    if (!card) { card = document.createElement('div'); card.id = 'pins-card'; card.className = 'card'; card.style.cssText = 'padding:10px 14px;margin:10px 0'; home.insertBefore(card, home.firstChild); }
    card.innerHTML = `<div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:6px">⭐ Your shortcuts</div><div style="display:flex;gap:8px;flex-wrap:wrap">${mine.map(id => `<button type="button" data-pin="${E(id)}" style="padding:7px 14px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.15);border-radius:99px;color:#e5e7eb;font-size:13px;cursor:pointer">${E(label(id))}</button>`).join('')}</div>`;
    card.querySelectorAll('[data-pin]').forEach(x => x.onclick = () => { const bt = navBtn(x.dataset.pin); if (bt) bt.click(); });
  }
  function mount() {
    const tools = document.getElementById('hdr-tools'); if (!tools || document.getElementById('pin-btn')) return;
    const b = document.createElement('button'); b.id = 'pin-btn'; b.type = 'button'; b.onclick = toggle; b.setAttribute('style', 'padding:5px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:6px;color:#fbbf24;font-size:14px;display:none');
    tools.parentNode.insertBefore(b, tools); paint();   // the star stays in the top bar (not in the Display menu): pinning is an everyday tap
  }
  const watch = () => { const m = document.getElementById('main'); if (m) new MutationObserver(paint).observe(m, { attributes: true, attributeFilter: ['class'], subtree: true }); };
  function start() { mount(); watch(); setTimeout(() => { mount(); paint(); }, 1200); setTimeout(paint, 3500); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
