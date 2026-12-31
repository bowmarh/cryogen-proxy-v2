'use strict';
// 💡 Ride ideas board on Home: members suggest a ride and upvote others'; staff mark an idea Planned or remove it.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const staff = () => typeof role !== 'undefined' && (role === 'admin' || role === 'mod');
  const post = (path, body) => fetch(path, { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) { alert(d.error || 'That did not work. Please try again.'); return null; } return d; });
  let busy = false;
  function box() { const page = document.getElementById('page-dashboard'); if (!page) return null; let b = document.getElementById('ride-ideas'); if (!b) { b = document.createElement('div'); b.id = 'ride-ideas'; b.className = 'card'; b.style.margin = '12px 0'; page.appendChild(b); } return b; }
  async function load() {
    const b = box(); if (!b || busy || typeof role === 'undefined' || !(role === 'member' || staff())) return; busy = true;
    try {
      const r = await fetch('/api/rideideas', { headers: hdr() }); if (!r.ok) { b.style.display = 'none'; return; } const d = await r.json(); b.style.display = '';
      const rows = d.ideas.map(i => `<div style="display:flex;gap:10px;align-items:center;margin:7px 0"><button type="button" data-vote="${E(i.id)}" aria-label="Vote for ${E(i.text)}" ${role === 'member' ? '' : 'disabled'} style="min-width:48px;padding:6px;border-radius:8px;border:1px solid ${i.mine ? 'var(--accent)' : 'rgba(255,255,255,0.15)'};background:rgba(255,255,255,0.04);color:#e5e7eb;font-weight:800">${i.mine ? '▲' : '△'} ${i.votes}</button>
        <div style="flex:1;font-size:13px">${E(i.text)}${i.planned ? ' <b style="color:#34d399">✓ Planned</b>' : ''}<div style="font-size:11px;color:#8b95a5">${E(i.by)}${staff() ? ` · <a href="#" data-plan="${E(i.id)}" data-on="${i.planned ? 0 : 1}" style="color:var(--accent)">${i.planned ? 'Unplan' : 'Mark planned'}</a>` : ''}${staff() || i.own ? ` · <a href="#" data-rm="${E(i.id)}" style="color:#f87171">Remove</a>` : ''}</div></div></div>`).join('') || '<div style="font-size:12px;color:#8b95a5;margin:6px 0">No ideas yet. Be the first!</div>';
      b.innerHTML = `<h3 style="margin:0">💡 Ride ideas</h3>${rows}${role === 'member' ? '<div style="display:flex;gap:6px;margin-top:8px"><input id="ri-t" class="inp" maxlength="120" aria-label="Your ride idea" placeholder="Suggest a ride, for example: Sunday hills loop" style="flex:1 1 auto;width:auto;min-width:0"/><button type="button" id="ri-go" class="btn-cyan" style="flex:0 0 auto;width:auto;padding:8px 18px">Add</button></div>' : ''}`;
      b.querySelectorAll('[data-vote]').forEach(x => x.onclick = async () => { if (await post('/api/rideideas/vote', { id: x.dataset.vote })) { busy = false; load(); } });
      b.querySelectorAll('[data-plan]').forEach(a => a.onclick = async ev => { ev.preventDefault(); if (await post('/api/rideideas/plan', { id: a.dataset.plan, planned: a.dataset.on === '1' })) { busy = false; load(); } });
      b.querySelectorAll('[data-rm]').forEach(a => a.onclick = async ev => { ev.preventDefault(); if (confirm('Remove this idea?') && await post('/api/rideideas/remove', { id: a.dataset.rm })) { busy = false; load(); } });
      const go = document.getElementById('ri-go'); if (go) go.onclick = async () => { if (await post('/api/rideideas', { text: document.getElementById('ri-t').value })) { busy = false; load(); } };
    } catch (e) { /* page stays as it was */ } finally { busy = false; }
  }
  function start() { const p = document.getElementById('page-dashboard'); if (!p) return; new MutationObserver(() => { if (p.classList.contains('active')) load(); }).observe(p, { attributes: true, attributeFilter: ['class'] }); setTimeout(load, 2200); setTimeout(load, 6000); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
