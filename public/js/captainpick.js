'use strict';
// Choose team captains from the team's roster by name (instead of typing Zwift IDs). Used by Ladder and DIRT: captainPick({ title, riders:[{zwid,name}], current:[zwid], save: async zwids => ok }).
(function () {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  window.captainPick = function (o) {
    const old = document.getElementById('captain-pick'); if (old) old.remove();
    const riders = (o.riders || []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name))), picked = new Set((o.current || []).map(String));
    const wrap = document.createElement('div'); wrap.id = 'captain-pick'; wrap.className = 'modal-bg'; wrap.style.display = 'flex';
    const draw = () => {
      wrap.innerHTML = `<div class="modal" style="max-width:460px;max-height:86vh;display:flex;flex-direction:column"><div class="modal-head">👑 ${esc(o.title || 'Captains')} <button type="button" id="cp-x" style="background:none;border:none;color:#8b95a5;font-size:20px">×</button></div>
        <div style="font-size:12px;color:#9ca3af;margin-bottom:8px">Tick up to three riders. Captains manage this team's line-ups, answers, posts and results, and nothing else.</div>
        ${riders.length ? `<input id="cp-q" class="inp" placeholder="Search by name" style="margin-bottom:8px"/><div id="cp-list" style="overflow:auto;flex:1;border:1px solid rgba(255,255,255,0.08);border-radius:8px;padding:4px 8px">${riders.map(r => `<label data-n="${esc(String(r.name).toLowerCase())}" style="display:flex;gap:8px;align-items:center;padding:7px 0;font-size:14px"><input type="checkbox" value="${esc(r.zwid)}" ${picked.has(String(r.zwid)) ? 'checked' : ''}/> ${esc(r.name)}</label>`).join('')}</div>` : `<div style="padding:14px;font-size:13px;color:#FBBF24">Nobody is on this team's roster yet. Add riders to the roster first, then come back.</div>`}
        <div style="display:flex;gap:8px;margin-top:12px"><button type="button" id="cp-save" class="btn-cyan" ${riders.length ? '' : 'disabled'}>Save captains</button><button type="button" id="cp-cancel" style="padding:8px 14px;background:rgba(255,255,255,0.05);color:#9ca3af;border:1px solid rgba(255,255,255,0.1);border-radius:8px">Cancel</button></div></div>`;
      const close = () => wrap.remove();
      wrap.querySelector('#cp-x').onclick = close; wrap.querySelector('#cp-cancel').onclick = close;
      const q = wrap.querySelector('#cp-q'); if (q) q.oninput = () => wrap.querySelectorAll('#cp-list label').forEach(l => { l.style.display = l.dataset.n.includes(q.value.trim().toLowerCase()) ? 'flex' : 'none'; });
      wrap.querySelectorAll('#cp-list input').forEach(c => c.onchange = () => { if (c.checked) { if (picked.size >= 3) { c.checked = false; alert('A team has at most three captains.'); return; } picked.add(c.value); } else picked.delete(c.value); });
      wrap.querySelector('#cp-save').onclick = async () => { const ok = await o.save([...picked]); if (ok) close(); };
    };
    draw(); document.body.appendChild(wrap);
  };
})();
