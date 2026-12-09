'use strict';
// ⭐ "How was your ride?" on Home: riders who signed up tap 1-5 stars for a finished ride (optional note); staff see each ride's average.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const staff = () => typeof role !== 'undefined' && (role === 'admin' || role === 'mod');
  let busy = false;
  function box() {
    const page = document.getElementById('page-dashboard'); if (!page) return null;
    let b = document.getElementById('ride-ratings'); if (!b) { b = document.createElement('div'); b.id = 'ride-ratings'; b.className = 'card'; b.style.margin = '12px 0'; page.appendChild(b); } return b;
  }
  async function load() {
    const b = box(); if (!b || busy || typeof role === 'undefined' || !(role === 'member' || staff())) return; busy = true;
    try {
      const r = await fetch('/api/rides/ratings', { headers: hdr() }); if (!r.ok) { b.style.display = 'none'; return; }
      const d = await r.json(); if (!d.rides.length) { b.style.display = 'none'; return; } b.style.display = '';
      if (staff()) { b.innerHTML = `<h3 style="margin:0">⭐ Ride ratings</h3>${d.rides.map(x => `<div style="margin:8px 0;font-size:13px"><b>${E(x.title)}</b> · ${E(x.date)}<br><span style="color:#fbbf24">${'★'.repeat(Math.round(x.avg))}${'☆'.repeat(5 - Math.round(x.avg))}</span> ${x.avg} from ${x.count}${x.notes.length ? `<div style="font-size:12px;color:#8b95a5">${x.notes.map(n => '“' + E(n) + '”').join(' · ')}</div>` : ''}</div>`).join('')}`; return; }
      b.innerHTML = `<h3 style="margin:0">⭐ How was your ride?</h3>${d.rides.map(x => `<div style="margin:10px 0" data-ride="${E(x.id)}"><div style="font-size:13px"><b>${E(x.title)}</b> · ${E(x.date)}</div><div>${[1, 2, 3, 4, 5].map(n => `<button type="button" data-n="${n}" aria-label="${n} star${n > 1 ? 's' : ''}" style="background:none;border:0;font-size:28px;padding:2px 4px;cursor:pointer;color:${n <= x.stars ? '#fbbf24' : '#64748b'}">${n <= x.stars ? '★' : '☆'}</button>`).join('')}</div><input class="inp rr-note" maxlength="200" placeholder="Say a little more (optional)" value="${E(x.note)}" aria-label="Note about ${E(x.title)}" style="width:100%;margin-top:4px"/></div>`).join('')}`;
      b.querySelectorAll('[data-ride]').forEach(row => row.querySelectorAll('[data-n]').forEach(btn => btn.onclick = async () => {
        const res = await fetch('/api/rides/ratings', { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify({ rideId: row.dataset.ride, stars: Number(btn.dataset.n), note: row.querySelector('.rr-note').value }) });
        if (!res.ok) { const e = await res.json().catch(() => ({})); alert(e.error || 'That did not work. Please try again.'); return; } busy = false; load();
      }));
    } catch (e) { /* page stays as it was */ } finally { busy = false; }
  }
  function start() { const p = document.getElementById('page-dashboard'); if (!p) return; new MutationObserver(() => { if (p.classList.contains('active')) load(); }).observe(p, { attributes: true, attributeFilter: ['class'] }); setTimeout(load, 2000); setTimeout(load, 5500); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
