// Home: "Rider of the month" for everyone, and for staff a short list of suggestions with one tap to pick (and an optional line saying why).
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const role = () => window.role || sessionStorage.getItem('role');
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  let data = null, msg = '', tried = false;
  async function call(method, url, body) {
    const r = await fetch(url, { method, headers: { ...hdr(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Something went wrong.'); return d;
  }
  function draw() {
    const el = document.getElementById('spot-card'); if (!el) return;
    if (!data) { el.innerHTML = ''; return; }
    const staff = ['admin', 'mod'].includes(role()), p = data.pick;
    let h = '';
    if (p) h += `<div style="font-weight:800">⭐ Rider of the month · ${E(p.title)}</div><div style="font-size:16px;font-weight:800;margin-top:4px">${E(p.name)}</div>${p.why ? `<div style="font-size:13px;color:#9ca3af;margin-top:2px">${E(p.why)}</div>` : ''}<div style="font-size:12px;color:#8b95a5;margin-top:4px">Thank you for everything you do for the club.</div>`;
    if (staff && data.staff) {
      const btn = 'padding:4px 10px;font-size:12px;font-weight:700;border-radius:8px;cursor:pointer;background:rgba(var(--accent-rgb),0.1);color:var(--accent);border:1px solid rgba(var(--accent-rgb),0.3)';
      h += `<details style="margin-top:${p ? 10 : 0}px"><summary style="cursor:pointer;font-weight:700;font-size:13px">${p ? 'Staff: change the pick' : '⭐ Staff: pick a rider of the month'}</summary>
        ${data.staff.months.map(m => `<div style="margin-top:8px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5">${E(m.title)}${m.picked ? ` · picked: ${E(m.picked.name)}` : ''}</div>
          ${(data.staff.suggestions[m.month] || []).map(c => `<div style="display:flex;gap:8px;align-items:center;justify-content:space-between;font-size:12px;padding:4px 0"><span><b>${E(c.name)}</b> <span style="color:#9ca3af">${E(c.why)}</span></span><button type="button" style="${btn}" data-pick="${E(m.month)}" data-name="${E(c.name)}" data-why="${E(c.why)}">Pick</button></div>`).join('') || '<div style="font-size:12px;color:#8b95a5">No suggestions yet: nobody has ridden or helped this month.</div>'}
          ${m.picked ? `<button type="button" style="${btn};background:none;color:#9ca3af;margin-top:4px" data-clear="${E(m.month)}">Remove the pick</button>` : ''}</div>`).join('')}
        <div style="font-size:11px;color:#8b95a5;margin-top:8px">Picking posts one thank-you in the club Discord channel and puts the card on everyone's Home.</div></details>`;
    }
    if (msg) h += `<div style="font-size:12px;color:#f87171;margin-top:4px">${E(msg)}</div>`;
    el.innerHTML = h ? `<div class="card" style="padding:14px 16px;margin-bottom:16px">${h}</div>` : '';
    el.querySelectorAll('[data-pick]').forEach(b => { b.onclick = async () => { if (!confirm(`Pick ${b.dataset.name} as rider of the month? This posts in the club Discord.`)) return; try { await call('POST', '/api/spotlight/pick', { month: b.dataset.pick, name: b.dataset.name, why: b.dataset.why }); msg = ''; } catch (e) { msg = e.message; } load(); }; });
    el.querySelectorAll('[data-clear]').forEach(b => { b.onclick = async () => { try { await call('POST', '/api/spotlight/clear', { month: b.dataset.clear }); } catch (e) { msg = e.message; } load(); }; });
  }
  async function load() { try { data = await call('GET', '/api/spotlight'); } catch (e) { data = null; } draw(); }
  window.Spotlight = { load };
  const tick = () => { if (role() && document.getElementById('spot-card') && !document.hidden) load(); };
  document.addEventListener('DOMContentLoaded', () => setTimeout(tick, 2000));
  new MutationObserver(() => { if (!tried && role() && document.getElementById('spot-card')) { tried = true; tick(); } }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class'] });
})();
