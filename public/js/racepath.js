// Home: "Your racing path", the step between social riding and racing. Four stages, a short checklist the rider can tick, and a clear way to skip straight to racing.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  let d = null, tried = false, open = false;
  async function call(method, url, body) {
    const r = await fetch(url, { method, headers: { ...hdr(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j;
  }
  function draw() {
    const el = document.getElementById('racepath-card'); if (!el) return;
    if (!d) { el.innerHTML = ''; return; }
    const assoc = sessionStorage.getItem('assoc') === '1', cur = d.stages[d.stage - 1];
    const track = d.stages.map(s => `<div style="flex:1;min-width:0;text-align:center;padding:6px 2px;border-radius:10px;${s.n === d.stage ? 'background:rgba(var(--accent-rgb),0.16);border:1px solid rgba(var(--accent-rgb),0.5);font-weight:800' : s.n < d.stage ? 'opacity:.85' : 'opacity:.5'}"><div style="font-size:18px">${s.n < d.stage ? '✅' : s.icon}</div><div style="font-size:11px;line-height:1.2">${E(s.name)}</div></div>`).join('<div style="align-self:center;color:#8b95a5">›</div>');
    let h = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap"><div style="font-weight:800">🛤️ Your racing path</div><div style="font-size:13px">You are a <b>${E(cur.name)}</b></div></div>
      <div style="display:flex;gap:4px;margin-top:10px">${track}</div>`;
    if (d.stage === 4) {
      h += `<div style="font-size:13px;color:#9ca3af;margin-top:10px">${d.skipped ? 'You went straight to racing, which is perfectly fine. ' : 'Well done, you came the whole way. '}Good luck out there.</div>`;
    } else {
      h += `<div style="font-size:13px;margin-top:10px">${E(d.next)}</div>
        <details ${open ? 'open' : ''} id="rp-details" style="margin-top:8px"><summary style="cursor:pointer;font-size:13px;font-weight:700">Race Ready checklist (${d.items.filter(i => i.done).length} of ${d.items.length})</summary>
        ${d.items.map(i => `<div style="display:flex;gap:10px;align-items:flex-start;padding:7px 0;border-top:1px solid rgba(255,255,255,.06)">${i.auto ? `<span style="font-size:16px">${i.done ? '✅' : '⬜'}</span>` : `<input type="checkbox" data-rp="${E(i.id)}" ${i.done ? 'checked' : ''} style="width:20px;height:20px;margin-top:1px" aria-label="${E(i.label)}">`}<div style="font-size:13px"><b>${E(i.label)}</b>${i.progress && !i.done ? ` <span style="color:#8b95a5">${E(i.progress)}</span>` : ''}${i.hint && !i.done ? `<div style="font-size:12px;color:#8b95a5">${E(i.hint)}</div>` : ''}</div></div>`).join('')}
        <div style="font-size:13px;padding:7px 0;border-top:1px solid rgba(255,255,255,.06)">${d.practice.done >= d.practice.needed ? '✅' : '⬜'} <b>A Practice race</b> <span style="color:#8b95a5">${d.practice.done} of ${d.practice.needed}</span><div style="font-size:12px;color:#8b95a5">Friendly, with a mentor, nothing counts. It appears under Events when staff set one up.</div></div></details>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">${d.stage === 2 && !assoc ? '<button type="button" class="btn" style="font-size:12px;padding:4px 12px" id="rp-mentor">Find a mentor</button>' : ''}<button type="button" class="btn" style="font-size:12px;padding:4px 12px" id="rp-skip">Skip ahead: sign up for a race</button></div>`;
    }
    el.innerHTML = `<div class="card" style="padding:14px 16px;margin-bottom:16px">${h}</div>`;
    const det = el.querySelector('#rp-details'); if (det) det.ontoggle = () => { open = det.open; };
    el.querySelectorAll('[data-rp]').forEach(b => { b.onchange = async () => { try { d = await call('POST', '/api/racepath/tick', { id: b.dataset.rp, done: b.checked }); open = true; } catch (e) { b.checked = !b.checked; } draw(); }; });
    const m = el.querySelector('#rp-mentor'); if (m) m.onclick = () => { const t = document.getElementById('mentoring'); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    const k = el.querySelector('#rp-skip'); if (k) k.onclick = () => { if (typeof showTab === 'function') showTab('events', document.getElementById('nav-events')); };
  }
  async function load() { try { d = await call('GET', '/api/racepath'); } catch (e) { d = null; } draw(); }
  window.RacePath = { load };
  const tick = () => { if ((window.role || sessionStorage.getItem('role')) === 'member' && document.getElementById('racepath-card') && !document.hidden) load(); };
  document.addEventListener('DOMContentLoaded', () => setTimeout(tick, 2200));
  new MutationObserver(() => { if (!tried && (window.role || sessionStorage.getItem('role')) === 'member' && document.getElementById('racepath-card')) { tried = true; tick(); } }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class'] });
})();
