'use strict';
// 📌 Club notices at the top of Home: staff post a short notice (urgent ones stand out); each member taps "Got it" to clear it from their own Home. Staff see how many have.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const post = (path, body) => fetch(path, { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) { alert(d.error || 'That did not work. Please try again.'); return null; } return d; });
  const staff = () => typeof role !== 'undefined' && (role === 'admin' || role === 'mod');
  let busy = false;
  function box() {
    const home = document.getElementById('page-dashboard'); if (!home) return null;
    let b = document.getElementById('club-notices'); if (!b) { b = document.createElement('div'); b.id = 'club-notices'; b.style.margin = '12px 0'; }
    if (home.firstChild !== b) home.insertBefore(b, home.firstChild);   // always the very top of Home
    return b;
  }
  const noticeHtml = n => `<div class="card" style="padding:12px 16px;margin-bottom:8px;border-left:4px solid ${n.urgent ? '#f87171' : 'var(--accent)'}">
    <div style="font-weight:800;font-size:14px">${n.urgent ? '🚨 ' : '📌 '}${E(n.title)}</div>
    ${n.text ? `<div style="font-size:13px;color:#d1d5db;margin-top:4px;white-space:pre-wrap">${E(n.text)}</div>` : ''}
    ${n.link ? `<a href="${E(n.link)}" target="_blank" rel="noopener" style="font-size:12px;color:var(--accent);display:inline-block;margin-top:6px">Open the link →</a>` : ''}
    <div style="display:flex;gap:12px;align-items:center;margin-top:8px;font-size:11px;color:#8b95a5">
      ${staff() ? `<span>${n.acks} got it${n.until ? ` · until ${E(n.until)}` : ''}</span><a href="#" data-rm="${E(n.id)}" style="color:#f87171">Delete</a>` : `<button type="button" data-ack="${E(n.id)}" style="padding:5px 14px;background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.18);border-radius:99px;color:#e5e7eb;font-size:12px;cursor:pointer">Got it</button>`}
    </div></div>`;
  const form = () => !staff() ? '' : `<details style="margin-top:4px"><summary style="cursor:pointer;font-size:12px;color:var(--accent)">+ Post a notice to the club (staff)</summary>
    <div style="display:grid;gap:6px;margin-top:8px"><input id="nt-t" class="inp" maxlength="80" placeholder="Title, for example: Club ride moved to Thursday"/>
    <textarea id="nt-x" class="inp" rows="3" maxlength="600" placeholder="Details (optional)"></textarea>
    <input id="nt-l" class="inp" placeholder="Link starting https:// (optional)"/>
    <label style="font-size:12px"><input type="checkbox" id="nt-u"/> Urgent (shown in red)</label>
    <label style="font-size:12px">Show until (optional) <input type="date" id="nt-d" class="inp" style="width:auto"/></label>
    <button type="button" id="nt-go" class="btn-cyan" style="justify-self:start">Post the notice</button></div></details>`;
  async function load() {
    const b = box(); if (!b || typeof role === 'undefined' || busy) return;
    if (role !== 'member' && !staff()) { b.style.display = 'none'; return; }
    busy = true;
    try {
      const r = await fetch('/api/notices', { headers: hdr() }); if (!r.ok) { b.style.display = 'none'; return; } const d = await r.json();
      if (!d.notices.length && !staff()) { b.style.display = 'none'; return; }
      b.style.display = ''; b.innerHTML = d.notices.map(noticeHtml).join('') + form();
      b.querySelectorAll('[data-ack]').forEach(x => x.onclick = async () => { if (await post('/api/notices/ack', { id: x.dataset.ack })) { busy = false; load(); } });
      b.querySelectorAll('[data-rm]').forEach(a => a.onclick = async ev => { ev.preventDefault(); if (confirm('Delete this notice?') && await post('/api/notices/remove', { id: a.dataset.rm })) { busy = false; load(); } });
      const go = document.getElementById('nt-go');
      if (go) go.onclick = async () => { if (await post('/api/notices', { title: document.getElementById('nt-t').value, text: document.getElementById('nt-x').value, link: document.getElementById('nt-l').value.trim(), urgent: document.getElementById('nt-u').checked, until: document.getElementById('nt-d').value })) { busy = false; load(); } };
    } catch (e) { /* the page stays as it was */ } finally { busy = false; }
  }
  function start() { const p = document.getElementById('page-dashboard'); if (!p) return; new MutationObserver(() => { if (p.classList.contains('active')) load(); }).observe(p, { attributes: true, attributeFilter: ['class'] }); setTimeout(load, 1500); setTimeout(load, 5000); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
