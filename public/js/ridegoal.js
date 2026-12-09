'use strict';
// 🎯 Monthly ride goal on Home: a progress ring for the rides you have signed up for this month; tap "Set goal" to choose a target.
(function () {
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  let busy = false;
  function box() { const page = document.getElementById('page-dashboard'); if (!page) return null; let b = document.getElementById('ride-goal'); if (!b) { b = document.createElement('div'); b.id = 'ride-goal'; b.className = 'card'; b.style.margin = '12px 0'; page.appendChild(b); } return b; }
  async function save(n) { const r = await fetch('/api/me/ridegoal', { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify({ goal: n }) }); if (!r.ok) { const e = await r.json().catch(() => ({})); alert(e.error || 'That did not work. Please try again.'); return false; } return true; }
  async function load() {
    const b = box(); if (!b || busy || typeof role === 'undefined' || role !== 'member') { if (b && role !== 'member') b.style.display = 'none'; return; } busy = true;
    try {
      const r = await fetch('/api/me/ridegoal', { headers: hdr() }); if (!r.ok) { b.style.display = 'none'; return; } const d = await r.json(); b.style.display = '';
      const pct = d.goal ? Math.min(1, d.done / d.goal) : 0, C = 2 * Math.PI * 34, left = d.goal ? Math.max(0, d.goal - d.done - d.upcoming) : 0;
      b.innerHTML = `<div style="display:flex;gap:14px;align-items:center"><svg width="84" height="84" viewBox="0 0 84 84" role="img" aria-label="${d.done} of ${d.goal || 'no'} rides this month"><circle cx="42" cy="42" r="34" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="9"/><circle cx="42" cy="42" r="34" fill="none" stroke="${pct >= 1 ? '#34d399' : 'var(--accent)'}" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(C * pct).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 42 42)"/><text x="42" y="47" text-anchor="middle" fill="#e5e7eb" font-size="18" font-weight="800">${d.done}${d.goal ? '/' + d.goal : ''}</text></svg>
        <div style="flex:1"><h3 style="margin:0">🎯 Your ride goal</h3><div style="font-size:13px;margin:4px 0">${d.goal ? (pct >= 1 ? 'Goal reached this month. Brilliant!' : `${d.done} ridden${d.upcoming ? `, ${d.upcoming} booked` : ''}${left ? `, ${left} more to sign up for` : ''}.`) : 'Set a target for how many club rides you want this month.'}</div><button type="button" id="rg-set" class="btn-cyan">${d.goal ? 'Change goal' : 'Set goal'}</button></div></div>`;
      document.getElementById('rg-set').onclick = async () => { const v = prompt('How many club rides this month? (1 to 31, or 0 to switch off)', d.goal || 4); if (v === null) return; if (await save(Number(v))) { busy = false; load(); } };
    } catch (e) { /* page stays as it was */ } finally { busy = false; }
  }
  function start() { const p = document.getElementById('page-dashboard'); if (!p) return; new MutationObserver(() => { if (p.classList.contains('active')) load(); }).observe(p, { attributes: true, attributeFilter: ['class'] }); setTimeout(load, 2400); setTimeout(load, 6500); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
