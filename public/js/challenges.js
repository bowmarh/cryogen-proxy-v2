'use strict';
// Monthly club challenges on the dashboard: join a challenge, watch live progress, and earn a badge when you finish it.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const auth = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const hdr = () => ({ ...auth(), 'Content-Type': 'application/json' });
  async function api(path, body) {
    const r = await fetch(path, body === undefined ? { headers: auth() } : { method: 'POST', headers: hdr(), body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status));
    return d;
  }
  const btn = 'padding:6px 14px;font-size:12px;font-weight:700;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.06);color:#e5e7eb;cursor:pointer';
  const inp = 'width:100%;padding:8px 10px;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.06);color:#e5e7eb;font-size:13px;margin:4px 0;box-sizing:border-box';
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function monthName(m) {
    const p = String(m || '').split('-');
    const mo = Number(p[1]);
    return mo >= 1 && mo <= 12 ? MONTHS[mo - 1] + ' ' + p[0] : m;
  }
  function challengeHtml(c) {
    const p = c.progress || { value: 0, target: c.target, unit: '', pct: 0, complete: false };
    return `<div style="border:1px solid rgba(255,255,255,0.12);border-radius:10px;padding:10px 12px;margin-top:10px"><div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline"><div style="font-weight:800">${E(c.title)}</div><div style="font-size:12px;color:#8b95a5;white-space:nowrap">${E(monthName(c.month))}</div></div>${c.desc ? `<div style="font-size:12px;color:#9ca3af;margin-top:2px">${E(c.desc)}</div>` : ''}<div style="font-size:12px;color:#8b95a5;margin-top:6px">${c.joined ? 'You are in' : 'Not joined'} · ${c.members} rider${c.members === 1 ? '' : 's'} in</div><div style="font-size:13px;margin-top:6px">${p.value} / ${p.target} ${E(p.unit)} · ${p.pct}%${p.complete ? ' · 🏅 Finished' : ''}</div><div role="progressbar" aria-valuenow="${p.pct}" aria-valuemin="0" aria-valuemax="100" style="height:8px;border-radius:4px;background:rgba(255,255,255,0.1);overflow:hidden;margin-top:6px"><div style="height:100%;width:${p.pct}%;background:var(--accent,#22d3ee)"></div></div><div style="margin-top:8px"><button type="button" style="${btn}" onclick="challenge${c.joined ? 'Leave' : 'Join'}('${E(c.id)}')">${c.joined ? 'Leave' : 'Join'}</button></div></div>`;
  }
  function createHtml() {
    return `<div style="border-top:1px solid rgba(255,255,255,0.08);margin-top:12px;padding-top:10px"><details><summary style="font-weight:800;font-size:13px;margin-bottom:6px;cursor:pointer">➕ New challenge (admin)</summary><input id="ch-id" style="${inp}" placeholder="Id, e.g. dec-500km" maxlength="40"><input id="ch-title" style="${inp}" placeholder="Title, e.g. Ride 500 km in December" maxlength="80"><input id="ch-month" style="${inp}" placeholder="Month YYYY-MM, e.g. 2026-12" maxlength="7"><select id="ch-type" style="${inp}"><option value="distance">Distance (km)</option><option value="climbing">Climbing (m)</option><option value="rides">Ride count</option><option value="ttt">TTT count</option></select><input id="ch-target" type="number" min="1" max="100000" style="${inp}" placeholder="Target, e.g. 500"><input id="ch-desc" style="${inp}" placeholder="Description (optional)" maxlength="200"><div style="margin-top:6px"><button type="button" style="${btn}" onclick="challengeCreate()">Create challenge</button></div><div id="ch-msg" style="font-size:12px;color:#f59e0b;margin-top:6px"></div></details></div>`;
  }
  async function loadChallenges() {
    const el = document.getElementById('challenges-card');
    if (!el) return;
    if (typeof role === 'undefined' || !role) { el.innerHTML = ''; return; } // member-only: skip when signed out
    try {
      const d = await api('/api/challenges');
      const list = d.challenges || [];
      if (!list.length && !d.canCreate) { el.innerHTML = ''; return; }
      el.innerHTML = `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800;margin-bottom:6px">🎯 Monthly challenges</div>${list.map(challengeHtml).join('')}${d.canCreate ? createHtml() : ''}</div>`;
    } catch (e) { el.innerHTML = ''; }
  }
  async function joinChallenge(id) {
    try { await api('/api/challenges/' + encodeURIComponent(id) + '/join', {}); } catch (e) { /* leave the card as it is */ }
    loadChallenges();
  }
  async function leaveChallenge(id) {
    try { await api('/api/challenges/' + encodeURIComponent(id) + '/leave', {}); } catch (e) { /* leave the card as it is */ }
    loadChallenges();
  }
  async function createChallenge() {
    const msg = document.getElementById('ch-msg');
    if (msg) msg.textContent = '';
    const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
    try {
      await api('/api/challenges', { id: val('ch-id'), title: val('ch-title'), month: val('ch-month'), type: val('ch-type'), target: Number(val('ch-target')), desc: val('ch-desc') });
      loadChallenges();
    } catch (e) { if (msg) msg.textContent = e.message; }
  }
  window.Challenges = { load: loadChallenges };
  window.challengeJoin = joinChallenge;
  window.challengeLeave = leaveChallenge;
  window.challengeCreate = createChallenge;
  if (document.readyState !== 'loading') loadChallenges(); else document.addEventListener('DOMContentLoaded', loadChallenges);
})();
