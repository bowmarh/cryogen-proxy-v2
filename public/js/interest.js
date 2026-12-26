// Staff: riders who have put their name forward for the Ladder or the DIRT Series, with a "Seen" button so the rider's card can tell them a captain has looked.
(function () {
  const SERIES = [['ladder', 'Ladder', '/api/ladder/interest'], ['dirt', 'DIRT Series', '/api/drs/interest']];
  const E = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const call = async (path, body) => { const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: tttHeaders(), body: body ? JSON.stringify(body) : undefined }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); return d; };
  const BADGE = { waiting: ['⏳ Waiting', '#FBBF24'], seen: ['👀 Seen', '#7dd3fc'], team: ['✅ In a team', '#6ee7b7'] };
  async function load() {
    const el = document.getElementById('interest-panel'); if (!el) return;
    const role = window.role || sessionStorage.getItem('role'); if (role !== 'admin' && role !== 'mod') { el.innerHTML = ''; return; }
    let lists; try { lists = await Promise.all(SERIES.map(s => call(s[2]).then(d => d.riders))); } catch (e) { el.innerHTML = ''; return; }
    const total = lists.reduce((n, l) => n + l.length, 0); if (!total) { el.innerHTML = ''; return; }
    const waiting = lists.reduce((n, l) => n + l.filter(r => r.status === 'waiting').length, 0);
    el.innerHTML = `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800">🙋 Names put forward <span style="font-size:12px;font-weight:600;color:#9ca3af">${waiting ? waiting + ' waiting' : 'all seen'}</span></div>
      <div style="font-size:12px;color:#8b95a5;margin:2px 0 8px">Ladder and DIRT riders choose these themselves. Tap Seen and the rider's card says a captain has looked.</div>
      ${SERIES.map((s, i) => lists[i].length ? `<div style="margin-top:10px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5">${s[1]} · ${lists[i].length}</div>${lists[i].map(r => { const b = BADGE[r.status] || BADGE.waiting; return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px solid rgba(255,255,255,0.06);font-size:13px"><b style="min-width:150px">${E(r.name)}${r.associate ? ' <span style="font-size:10px;color:#a5b4fc">Associate</span>' : ''}</b><span style="color:#9ca3af;font-size:12px">${r.cat ? 'Cat ' + E(r.cat) : ''}${r.zmap ? ' · zMAP ' + E(r.zmap) : ''}</span><span style="color:${b[1]};font-size:12px;margin-left:auto">${b[0]}</span>${r.status === 'waiting' ? `<button type="button" class="btn" style="font-size:12px;padding:3px 10px" onclick="interestSeen('${s[0]}','${E(r.zwid)}')">Seen</button>` : ''}</div>`; }).join('')}</div>` : '').join('')}</div>`;
  }
  window.interestSeen = async (id, zwid) => { try { await call(id === 'ladder' ? '/api/ladder/interest/seen' : '/api/drs/interest/seen', { zwid }); } catch (e) { alert(e.message); } load(); };
  window.loadInterestPanel = load;
})();
