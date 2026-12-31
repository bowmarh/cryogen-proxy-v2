// Staff: riders who have put their name forward for the Ladder or the DIRT Series, with a "Seen" button so the rider's card can tell them a captain has looked.
(function () {
  const SERIES = [['ladder', 'Ladder', '/api/ladder/interest'], ['dirt', 'DIRT Series', '/api/drs/interest']];
  const E = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const call = async (path, body) => { const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: tttHeaders(), body: body ? JSON.stringify(body) : undefined }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); return d; };
  const BADGE = { waiting: ['⏳ Waiting', '#FBBF24'], seen: ['👀 Seen', '#7dd3fc'], team: ['✅ In a team', '#6ee7b7'] };
  let undoNote = null;
  async function load() {
    const el = document.getElementById('interest-panel'); if (!el) return;
    const role = window.role || sessionStorage.getItem('role'); if (role !== 'admin' && role !== 'mod') { el.innerHTML = ''; return; }
    let lists; try { lists = await Promise.all(SERIES.map(s => call(s[2]).then(d => d.riders))); } catch (e) { el.innerHTML = ''; return; }
    const total = lists.reduce((n, l) => n + l.length, 0); if (!total) { el.innerHTML = ''; return; }
    const waiting = lists.reduce((n, l) => n + l.filter(r => r.status === 'waiting').length, 0);
    el.innerHTML = `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800">🙋 Names put forward <span style="font-size:12px;font-weight:600;color:#9ca3af">${waiting ? waiting + ' waiting' : 'all seen'}</span></div>
      <div style="font-size:12px;color:#8b95a5;margin:2px 0 8px">Ladder and DIRT riders choose these themselves. Tap Seen and the rider's card says a captain has looked.</div>
      <div id="int-bar" style="display:none;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0;padding:8px 10px;border-radius:8px;background:rgba(var(--accent-rgb),0.08);font-size:12px"></div>${undoNote ? `<div role="status" style="font-size:12px;margin:6px 0;color:#6ee7b7">${E(undoNote.text)} <button type="button" class="btn" style="font-size:11px;padding:2px 10px" onclick="interestUndo()">Undo</button></div>` : ''}
      ${SERIES.map((s, i) => lists[i].length ? `<div style="margin-top:10px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;display:flex;gap:10px;align-items:center">${s[1]} · ${lists[i].length}<label style="text-transform:none;font-weight:600;cursor:pointer"><input type="checkbox" onchange="interestAll('${s[0]}',this.checked)"/> Select all</label></div>${lists[i].map(r => { const b = BADGE[r.status] || BADGE.waiting; return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px solid rgba(255,255,255,0.06);font-size:13px"><input type="checkbox" class="int-pick" data-s="${s[0]}" data-z="${E(r.zwid)}" aria-label="Select ${E(r.name)}" onchange="interestBar()"/><b style="min-width:150px">${E(r.name)}${r.associate ? ' <span style="font-size:10px;color:#a5b4fc">Associate</span>' : ''}</b><span style="color:#9ca3af;font-size:12px">${r.cat ? 'Cat ' + E(r.cat) : ''}${r.zmap ? ' · zMAP ' + E(r.zmap) : ''}</span><span style="color:${b[1]};font-size:12px;margin-left:auto">${b[0]}</span>${r.status === 'waiting' ? `<button type="button" class="btn" style="font-size:12px;padding:3px 10px" onclick="interestSeen('${s[0]}','${E(r.zwid)}')">Seen</button>` : ''}</div>`; }).join('')}</div>` : '').join('')}</div>`;
  }
  window.interestSeen = async (id, zwid) => { try { await call(id === 'ladder' ? '/api/ladder/interest/seen' : '/api/drs/interest/seen', { zwid }); } catch (e) { alert(e.message); } load(); };
  const picked = () => [...document.querySelectorAll('.int-pick:checked')];
  window.interestAll = (sid, on) => { document.querySelectorAll(`.int-pick[data-s="${sid}"]`).forEach(c => { c.checked = on; }); window.interestBar(); };
  window.interestBar = () => {
    const bar = document.getElementById('int-bar'); if (!bar) return; const p = picked(), sid = p[0] && p[0].dataset.s, mixed = p.some(c => c.dataset.s !== sid);
    if (!p.length) { bar.style.display = 'none'; return; }
    bar.style.display = 'flex';
    bar.innerHTML = mixed ? '<span>Pick riders from one series at a time.</span>' : `<b>${p.length} selected</b><button type="button" class="btn-cyan" style="width:auto;padding:4px 12px;font-size:12px" onclick="interestDo('seen')">Seen</button><button type="button" class="btn" style="font-size:12px;padding:3px 10px" onclick="interestDo('unseen')">Not seen</button><button type="button" class="btn" style="font-size:12px;padding:3px 10px" onclick="interestDo('remove')">Remove</button>`;
  };
  window.interestDo = async action => {
    const p = picked(); if (!p.length) return; const sid = p[0].dataset.s;
    if (action === 'remove' && !confirm(`Remove ${p.length} name${p.length === 1 ? '' : 's'} from the list? You can undo it straight after.`)) return;
    try { const r = await call(sid === 'ladder' ? '/api/ladder/interest/bulk' : '/api/drs/interest/bulk', { zwids: p.map(c => c.dataset.z), action }); undoNote = { sid, undo: r.undo, text: `${r.done} ${action === 'remove' ? 'removed' : action === 'seen' ? 'marked seen' : 'marked not seen'}.` }; } catch (e) { alert(e.message); return; }
    load();
  };
  window.interestUndo = async () => { if (!undoNote) return; const u = undoNote; undoNote = null; try { await call(u.sid === 'ladder' ? '/api/ladder/interest/restore' : '/api/drs/interest/restore', { undo: u.undo }); } catch (e) { alert(e.message); } load(); };
  window.loadInterestPanel = load;
})();
