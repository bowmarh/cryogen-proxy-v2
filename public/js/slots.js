'use strict';
// 📅 Book a session on Home: staff publish one-to-one slots; a member books one with a tap (one person per slot) and can cancel.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const staff = () => typeof role !== 'undefined' && (role === 'admin' || role === 'mod');
  const post = (path, body) => fetch(path, { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) { alert(d.error || 'That did not work. Please try again.'); return null; } return d; });
  const when = iso => new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  let busy = false;
  function box() { const page = document.getElementById('page-dashboard'); if (!page) return null; let b = document.getElementById('book-session'); if (!b) { b = document.createElement('div'); b.id = 'book-session'; b.className = 'card'; b.style.margin = '12px 0'; page.appendChild(b); } return b; }
  async function load() {
    const b = box(); if (!b || busy || typeof role === 'undefined' || !(role === 'member' || staff())) return; busy = true;
    try {
      const r = await fetch('/api/slots', { headers: hdr() }); if (!r.ok) { b.style.display = 'none'; return; } const d = await r.json();
      if (!d.slots.length && !staff()) { b.style.display = 'none'; return; } b.style.display = '';
      const rows = d.slots.map(s => `<div style="display:flex;gap:10px;align-items:center;margin:8px 0;flex-wrap:wrap"><div style="flex:1;min-width:180px;font-size:13px"><b>${E(s.title)}</b> · ${E(s.mins)} min${s.host ? ' · with ' + E(s.host) : ''}<div style="font-size:11px;color:#8b95a5">${E(when(s.at))}${s.note ? ' · ' + E(s.note) : ''}${s.bookedBy ? ` · booked by ${E(s.bookedBy)}` : ''}</div></div>
        ${role === 'member' ? (s.mine ? `<button type="button" class="btn" data-cancel="${E(s.id)}">✓ Booked · Cancel</button>` : s.taken ? '<span style="font-size:12px;color:#8b95a5">Taken</span>' : `<button type="button" class="btn" data-book="${E(s.id)}">Book</button>`) : ''}
        ${staff() ? `<a href="#" data-rm="${E(s.id)}" style="font-size:11px;color:#f87171">Remove</a>${s.taken ? ` <a href="#" data-cancel="${E(s.id)}" style="font-size:11px;color:#FBBF24">Free the slot</a>` : ''}` : ''}</div>`).join('') || '<div style="font-size:12px;color:#8b95a5">No sessions yet. Add one below.</div>';
      const add = staff() ? '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px"><input id="bs-t" class="inp" maxlength="60" aria-label="Session title" placeholder="Title, e.g. New-rider chat" style="flex:1;min-width:150px"/><input id="bs-a" type="datetime-local" class="inp" aria-label="Date and time"/><input id="bs-m" type="number" class="inp" value="20" min="5" max="240" aria-label="Minutes" style="width:70px"/><button type="button" id="bs-go" class="btn">Add slot</button></div>' : '';
      b.innerHTML = `<h3 style="margin:0">📅 Book a session</h3>${rows}${add}`;
      b.querySelectorAll('[data-book]').forEach(x => x.onclick = async () => { if (await post('/api/slots/book', { id: x.dataset.book })) { busy = false; load(); } });
      b.querySelectorAll('[data-cancel]').forEach(x => x.onclick = async ev => { ev.preventDefault(); if (confirm('Cancel this booking?') && await post('/api/slots/cancel', { id: x.dataset.cancel })) { busy = false; load(); } });
      b.querySelectorAll('[data-rm]').forEach(a => a.onclick = async ev => { ev.preventDefault(); if (confirm('Remove this slot?') && await post('/api/slots/remove', { id: a.dataset.rm })) { busy = false; load(); } });
      const go = document.getElementById('bs-go'); if (go) go.onclick = async () => { const a = document.getElementById('bs-a').value; if (await post('/api/slots', { title: document.getElementById('bs-t').value, at: a ? new Date(a).toISOString() : '', mins: document.getElementById('bs-m').value })) { busy = false; load(); } };
    } catch (e) { /* page stays as it was */ } finally { busy = false; }
  }
  function start() { const p = document.getElementById('page-dashboard'); if (!p) return; new MutationObserver(() => { if (p.classList.contains('active')) load(); }).observe(p, { attributes: true, attributeFilter: ['class'] }); setTimeout(load, 2400); setTimeout(load, 6200); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
