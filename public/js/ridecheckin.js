'use strict';
// 📍 Ride check-in on Home: when a ride you signed up for is about to start (or has just), tap "I'm here". Staff see who turned up against who signed up.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const staff = () => typeof role !== 'undefined' && (role === 'admin' || role === 'mod');
  let busy = false;
  function box() { const page = document.getElementById('page-dashboard'); if (!page) return null; let b = document.getElementById('ride-checkin'); if (!b) { b = document.createElement('div'); b.id = 'ride-checkin'; b.className = 'card'; b.style.margin = '12px 0'; page.insertBefore(b, page.firstChild); } return b; }
  async function load() {
    const b = box(); if (!b || busy || typeof role === 'undefined' || !(role === 'member' || staff())) return; busy = true;
    try {
      const r = await fetch(staff() ? '/api/rides/checkins' : '/api/me/checkin', { headers: hdr() }); if (!r.ok) { b.style.display = 'none'; return; } const d = await r.json();
      if (!d.rides.length) { b.style.display = 'none'; return; } b.style.display = '';
      if (staff()) { b.innerHTML = `<h3 style="margin:0">📍 Who turned up</h3>${d.rides.slice(0, 6).map(x => `<div style="margin:8px 0;font-size:13px"><b>${E(x.title)}</b> · ${E(x.date)}<br>${x.here.length} of ${x.signed} signed up checked in${x.here.length ? `<div style="font-size:12px;color:#8b95a5">${x.here.map(E).join(', ')}</div>` : ''}</div>`).join('')}`; return; }
      b.innerHTML = `<h3 style="margin:0">📍 Ride time</h3>${d.rides.map(x => `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin:8px 0;font-size:13px"><span><b>${E(x.title)}</b> · ${E(x.date)} ${E(x.time || '')} UTC</span>${x.here ? '<b style="color:#34d399">✓ You are checked in</b>' : `<button type="button" class="btn-cyan" data-here="${E(x.id)}">I'm here</button>`}</div>`).join('')}`;
      b.querySelectorAll('[data-here]').forEach(btn => btn.onclick = async () => {
        const res = await fetch('/api/me/checkin', { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify({ rideId: btn.dataset.here }) });
        if (!res.ok) { const e = await res.json().catch(() => ({})); alert(e.error || 'That did not work. Please try again.'); return; } busy = false; load();
      });
    } catch (e) { /* page stays as it was */ } finally { busy = false; }
  }
  function start() { const p = document.getElementById('page-dashboard'); if (!p) return; new MutationObserver(() => { if (p.classList.contains('active')) load(); }).observe(p, { attributes: true, attributeFilter: ['class'] }); setTimeout(load, 2600); setTimeout(load, 7000); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
