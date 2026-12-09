'use strict';
// 🏆 Personal records on the dashboard: your best 5-min and 20-min power, vELO peak and fastest TTT — the Strava / Garmin personal-bests idea, worked out live from your own data.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const auth = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function prettyDate(d) {
    const p = String(d || '').split('-');
    if (p.length !== 3) return d || '';
    const mo = Number(p[1]);
    return mo >= 1 && mo <= 12 ? `${Number(p[2])} ${MONTHS[mo - 1]} ${p[0]}` : d;
  }
  function rowHtml(rec) {
    const val = rec.value == null ? '—' : `${E(rec.value)}${rec.unit ? ' ' + E(rec.unit) : ''}`;
    const sub = [rec.detail, rec.date ? prettyDate(rec.date) : ''].filter(Boolean).join(' · ');
    return `<div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline;padding:8px 0;border-top:1px solid rgba(255,255,255,0.08)"><div><div style="font-weight:700;font-size:13px">${E(rec.label)}</div>${sub ? `<div style="font-size:12px;color:#8b95a5">${E(sub)}</div>` : ''}</div><div style="font-weight:900;font-size:16px;white-space:nowrap">${val}</div></div>`;
  }
  async function loadRecords() {
    const el = document.getElementById('records-card');
    if (!el) return;
    if (typeof role === 'undefined' || !role) { el.innerHTML = ''; return; } // member-only: skip when signed out
    try {
      const r = await fetch('/api/me/records', { headers: auth() });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
      const list = d.records || [];
      const any = list.some(rec => rec.value != null);
      el.innerHTML = `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800;margin-bottom:6px">🏆 Personal records</div>${list.map(rowHtml).join('')}${any ? '' : '<div style="font-size:12px;color:#8b95a5;margin-top:6px">No records yet — connect ZwiftPower and race a TTT to set your first ones.</div>'}</div>`;
    } catch (e) { el.innerHTML = ''; }
  }
  window.Records = { load: loadRecords };
  if (document.readyState !== 'loading') loadRecords(); else document.addEventListener('DOMContentLoaded', loadRecords);
})();
