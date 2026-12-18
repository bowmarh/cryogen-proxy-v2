'use strict';
// 🚴‍♂️ Ride partner on Home: opt in, get paired with another member, and get a friendly nudge if your partner has ridden this week and you have not.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const post = path => fetch(path, { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.ok);
  let busy = false;
  async function load() {
    const page = document.getElementById('page-dashboard'); if (!page || busy || typeof role === 'undefined' || role !== 'member') return; busy = true;
    try {
      let b = document.getElementById('partners'); if (!b) { b = document.createElement('div'); b.id = 'partners'; b.className = 'card'; b.style.margin = '12px 0'; page.appendChild(b); }
      const r = await fetch('/api/partners', { headers: hdr() }); if (!r.ok) { b.style.display = 'none'; return; } const d = await r.json(); b.style.display = '';
      let h = '<h3 style="margin:0">🚴‍♂️ Ride partner</h3>';
      if (!d.joined) h += `<div style="font-size:13px;margin:8px 0">Pair up with another member. If one of you rides a social ride and the other has not by the weekend, the other gets a friendly nudge. Only your first name is shared.</div><button type="button" class="btn" data-join>Find me a partner</button>`;
      else if (d.partner) h += `<div style="font-size:13px;margin:8px 0">🤝 Your ride partner is <b>${E(d.partner.name)}</b>. <a href="#" data-leave style="color:var(--accent)">Stop being partners</a></div>`;
      else h += `<div style="font-size:13px;margin:8px 0">⏳ You are on the list. We will pair you with the next member who joins. <a href="#" data-leave style="color:var(--accent)">Leave the list</a></div>`;
      b.innerHTML = h;
      const j = b.querySelector('[data-join]'); if (j) j.onclick = async () => { await post('/api/partners/join'); busy = false; load(); };
      const l = b.querySelector('[data-leave]'); if (l) l.onclick = async e => { e.preventDefault(); await post('/api/partners/leave'); busy = false; load(); };
    } catch (e) { /* quiet */ } finally { busy = false; }
  }
  document.addEventListener('DOMContentLoaded', () => setTimeout(load, 1500)); window.addEventListener('hashchange', () => setTimeout(load, 300));
})();
