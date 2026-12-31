// Staff Home: "Needs you", one list of everything waiting on a person, with Open and Snooze on each item. Riders never see it (the call is staff-only).
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const staff = () => ['admin', 'mod'].includes(window.role || sessionStorage.getItem('role'));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  let data = null, msg = '';
  async function call(method, url, body) {
    const r = await fetch(url, { method, headers: hdr(), body: body ? JSON.stringify(body) : undefined }), d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Something went wrong.'); return d;
  }
  function open(tab) { const b = [...document.querySelectorAll('#main-nav .navbtn')].find(x => x.getAttribute('onclick') && x.getAttribute('onclick').includes(`'${tab}'`)); if (typeof showTab === 'function') showTab(tab, b); }
  function draw() {
    const el = document.getElementById('needs-card'); if (!el) return;
    if (!staff() || !data) { el.innerHTML = ''; return; }
    const btn = 'padding:3px 10px;font-size:11px;font-weight:700;border-radius:7px;cursor:pointer;background:rgba(var(--accent-rgb),0.1);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.3)';
    const body = data.count ? data.groups.map(g => `<details ${g.urgent ? 'open' : ''} style="margin:6px 0"><summary style="cursor:pointer;font-weight:700;font-size:13px">${g.urgent ? '🚨 ' : ''}${E(g.label)} · ${g.count}${g.error ? ' (could not check)' : ''}</summary>${g.items.map(i => `<div style="display:flex;gap:8px;align-items:center;justify-content:space-between;padding:6px 0;border-top:1px solid rgba(255,255,255,.06);font-size:12px"><span style="flex:1">${E(i.text)}</span><span style="display:flex;gap:6px"><button type="button" style="${btn}" data-open="${E(i.tab)}">Open</button><button type="button" style="${btn};background:none;color:#9ca3af;border-color:rgba(255,255,255,.15)" data-snooze="${E(i.key)}">Snooze 1 day</button></span></div>`).join('')}${g.more ? `<div style="font-size:11px;color:#8b95a5">…and ${g.more} more</div>` : ''}</details>`).join('') : '<div style="font-size:13px;color:#10B981">✅ Nothing is waiting on you.</div>';
    const s = data.settings || {};
    const sw = (k, label) => `<label style="font-size:11px;color:#8b95a5;margin-right:12px;${data.canChange ? 'cursor:pointer' : 'opacity:.6'}"><input type="checkbox" data-set="${k}" ${s[k] ? 'checked' : ''} ${data.canChange ? '' : 'disabled'}/> ${label}</label>`;
    el.innerHTML = `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800;margin-bottom:4px">📥 Needs you${data.count ? ` · ${data.count}` : ''}</div>${body}<div style="margin-top:8px">${sw('daily', 'Daily summary in Discord')}${sw('instant', 'Instant alert for urgent items')}</div>${msg ? `<div style="font-size:11px;color:#f87171;margin-top:4px">${E(msg)}</div>` : ''}</div>`;
    el.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => open(b.dataset.open); });
    el.querySelectorAll('[data-snooze]').forEach(b => { b.onclick = async () => { try { await call('POST', '/api/needs-you/snooze', { key: b.dataset.snooze, days: 1 }); } catch (e) { msg = e.message; } load(); }; });
    el.querySelectorAll('[data-set]').forEach(b => { b.onchange = async () => { try { await call('POST', '/api/needs-you/settings', { [b.dataset.set]: b.checked }); msg = ''; } catch (e) { msg = e.message; } load(); }; });
  }
  async function load() { if (!staff()) return; try { data = await call('GET', '/api/needs-you'); msg = ''; } catch (e) { data = null; } draw(); }
  window.NeedsYou = { load };
  const tick = () => { if (staff() && document.getElementById('page-dashboard') && document.getElementById('page-dashboard').classList.contains('active') && !document.hidden) load(); };
  document.addEventListener('DOMContentLoaded', () => setTimeout(tick, 1500)); setInterval(tick, 90000);
  new MutationObserver(() => { if (staff() && !data && document.getElementById('needs-card')) tick(); }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class'] });
})();
