'use strict';
// 🗳️ Club polls on the Home page: a short question from staff, tap an answer to vote (tap again to take it back), see the totals. Staff add and close polls.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const post = (path, body) => fetch(path, { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) { alert(d.error || 'That did not work. Please try again.'); return null; } return d; });
  const staff = () => typeof role !== 'undefined' && (role === 'admin' || role === 'mod');
  let busy = false;
  function box() {
    const page = document.getElementById('page-dashboard'); if (!page) return null;
    let b = document.getElementById('club-polls'); if (!b) { b = document.createElement('div'); b.id = 'club-polls'; b.className = 'card'; b.style.margin = '12px 0'; page.insertBefore(b, page.firstChild); } return b;
  }
  function pollHtml(p) {
    const max = Math.max(1, ...p.options.map(o => o.votes)), total = p.options.reduce((n, o) => n + o.votes, 0);
    const rows = p.options.map((o, i) => {
      const on = (p.you || []).includes(i), pct = total ? Math.round(o.votes * 100 / total) : 0;
      return `<button type="button" data-poll="${E(p.id)}" data-i="${i}" ${p.open ? '' : 'disabled'} style="position:relative;display:block;width:100%;text-align:left;margin:5px 0;padding:9px 12px;border-radius:8px;border:1px solid ${on ? 'var(--accent)' : 'rgba(255,255,255,0.12)'};background:rgba(255,255,255,0.04);color:#e5e7eb;font-size:13px;overflow:hidden;cursor:${p.open ? 'pointer' : 'default'}">
        <span style="position:absolute;left:0;top:0;bottom:0;width:${Math.round(o.votes * 100 / max)}%;background:rgba(var(--accent-rgb),${on ? 0.28 : 0.14})"></span>
        <span style="position:relative;display:flex;justify-content:space-between;gap:10px"><span>${on ? '✓ ' : ''}${E(o.label)}</span><b>${o.votes}${total ? ` · ${pct}%` : ''}</b></span></button>`;
    }).join('');
    const tools = staff() ? ` · <a href="#" data-close="${E(p.id)}" data-open="${p.open ? 1 : 0}" style="color:var(--accent)">${p.open ? 'Close' : 'Reopen'}</a> · <a href="#" data-rm="${E(p.id)}" style="color:#f87171">Delete</a>` : '';
    return `<div style="margin:10px 0 14px"><div style="font-weight:800;font-size:14px">${E(p.question)}</div>${rows}<div style="font-size:11px;color:#8b95a5">${p.voters} voted${p.multi ? ' · tick as many as you like' : ''}${p.closes ? ` · closes ${E(p.closes)}` : ''}${p.open ? '' : ' · closed'}${tools}</div></div>`;
  }
  const newForm = () => !staff() ? '' : `<details style="margin-top:6px"><summary style="cursor:pointer;font-size:12px;color:var(--accent)">+ Ask the club a question (staff)</summary>
    <div style="display:grid;gap:6px;margin-top:8px"><input id="pl-q" class="inp" maxlength="140" placeholder="Question, for example: Which evening for the social ride?"/>
    <textarea id="pl-o" class="inp" rows="4" placeholder="One answer per line (2 to 6)"></textarea>
    <label style="font-size:12px"><input type="checkbox" id="pl-m"/> Members can pick more than one</label>
    <label style="font-size:12px">Closes (optional) <input type="date" id="pl-c" class="inp" style="width:auto"/></label>
    <button type="button" id="pl-go" class="btn-cyan" style="justify-self:start">Post the poll</button></div></details>`;
  async function load() {
    const b = box(); if (!b || typeof role === 'undefined' || role !== 'member' && !staff() || busy) { if (b && !(role === 'member' || staff())) b.style.display = 'none'; return; }
    busy = true;
    try {
      let d = { polls: [] }; const r = await fetch('/api/polls', { headers: hdr() });
      if (r.ok) d = await r.json(); else if (!staff()) { b.style.display = 'none'; return; }
      if (!d.polls.length && !staff()) { b.style.display = 'none'; return; }
      b.style.display = '';
      b.innerHTML = `<h3 style="margin:0">🗳️ Club polls</h3>${d.polls.map(pollHtml).join('') || '<div style="font-size:12px;color:#8b95a5;margin:6px 0">No polls right now.</div>'}${newForm()}`;
      b.querySelectorAll('[data-poll]').forEach(btn => btn.onclick = async () => {
        const p = d.polls.find(x => x.id === btn.dataset.poll), i = Number(btn.dataset.i), cur = new Set(p.you || []);
        if (cur.has(i)) cur.delete(i); else { if (!p.multi) cur.clear(); cur.add(i); }
        if (await post('/api/polls/vote', { id: p.id, choices: [...cur] })) { busy = false; load(); }
      });
      b.querySelectorAll('[data-close]').forEach(a => a.onclick = async ev => { ev.preventDefault(); if (await post('/api/polls/close', { id: a.dataset.close, reopen: a.dataset.open === '0' })) { busy = false; load(); } });
      b.querySelectorAll('[data-rm]').forEach(a => a.onclick = async ev => { ev.preventDefault(); if (confirm('Delete this poll and its votes?') && await post('/api/polls/remove', { id: a.dataset.rm })) { busy = false; load(); } });
      const go = document.getElementById('pl-go');
      if (go) go.onclick = async () => { const o = document.getElementById('pl-o').value.split('\n').map(x => x.trim()).filter(Boolean); if (await post('/api/polls', { question: document.getElementById('pl-q').value, options: o, multi: document.getElementById('pl-m').checked, closes: document.getElementById('pl-c').value })) { busy = false; load(); } };
    } catch (e) { /* the page stays as it was */ } finally { busy = false; }
  }
  const page = () => document.getElementById('page-dashboard');
  function start() { const p = page(); if (!p) return; new MutationObserver(() => { if (p.classList.contains('active')) load(); }).observe(p, { attributes: true, attributeFilter: ['class'] }); setTimeout(load, 1500); setTimeout(load, 5000); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
