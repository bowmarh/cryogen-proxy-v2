'use strict';
// Member cards on the dashboard: the first-race checklist for new members and the rider's own race recap (with a picture they can save, and a share
// button that posts to the club channel only when pressed).
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => ({ ...tttHeaders(), 'Content-Type': 'application/json' });
  async function api(path, post) {
    const r = await fetch(path, post ? { method: 'POST', headers: hdr(), body: '{}' } : { headers: tttHeaders() });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); return d;
  }
  const btn = 'padding:6px 14px;font-size:12px;font-weight:700;border-radius:8px;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.06);color:#e5e7eb;cursor:pointer';
  let recap = null;

  // ── First-race checklist ──
  function onboardHtml(d) {
    const pct = Math.round(d.done / d.total * 100), next = d.steps.find(x => x.id === d.next);
    return `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap"><div style="font-weight:800">🚦 Your first race: ${d.done} of ${d.total} done</div><div style="font-size:12px;color:#8b95a5">Welcome to CRYO-GEN!</div></div>
      <div style="height:6px;border-radius:3px;background:rgba(255,255,255,.08);margin:8px 0 10px" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><div style="height:6px;border-radius:3px;width:${pct}%;background:var(--accent,#22d3ee)"></div></div>
      ${d.steps.map(s => `<div style="display:flex;gap:8px;align-items:flex-start;padding:3px 0;font-size:13px;opacity:${s.done ? .65 : 1}"><span aria-hidden="true">${s.done ? '✅' : '☐'}</span><span>${E(s.label)}</span></div>`).join('')}
      ${next ? `<div style="margin-top:10px;padding:8px 10px;border-radius:8px;background:rgba(var(--accent-rgb,34,211,238),0.08);font-size:12px;color:#d1d5db"><b>Next:</b> ${E(next.label)}. ${E(next.hint)} ${next.ack ? `<button type="button" style="${btn};margin-left:6px" onclick="onboardAck()">I've read it</button>` : ''}${next.tab ? `<button type="button" style="${btn};margin-left:6px" onclick="showTab('${next.tab}',document.getElementById('nav-${next.tab}')||this)">Open</button>` : ''}</div>` : ''}</div>`;
  }
  async function loadOnboard() {
    const el = document.getElementById('onboard-card'); if (!el) return;
    try { const d = await api('/api/onboarding/me'); el.innerHTML = d.show ? onboardHtml(d) : ''; } catch (e) { el.innerHTML = ''; }
  }
  window.onboardAck = async () => { const el = document.getElementById('onboard-card'); try { const d = await api('/api/onboarding/ack', true); el.innerHTML = d.show ? onboardHtml(d) : ''; } catch (e) { alert(e.message); } };

  // ── Race recap ──
  function recapHtml(r) {
    return `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800;margin-bottom:4px">⭐ ${E(r.headline)}</div>
      ${r.lines.map(l => `<div style="font-size:13px;color:#d1d5db;padding:2px 0">${E(l)}</div>`).join('')}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px"><button type="button" style="${btn}" onclick="recapImage()">Share / save as picture</button><button type="button" style="${btn}" onclick="recapShare()">Share to the club channel</button><span id="recap-msg" role="status" style="font-size:12px;color:#8b95a5;align-self:center"></span></div>
      <div style="font-size:11px;color:#8b95a5;margin-top:6px">Only you see this unless you press share.</div></div>`;
  }
  async function loadRecap() {
    const el = document.getElementById('recap-card'); if (!el) return;
    try { recap = await api('/api/me/recap'); el.innerHTML = recap.empty ? '' : recapHtml(recap); } catch (e) { el.innerHTML = ''; }
  }
  window.recapImage = async () => {
    const m = document.getElementById('recap-msg');
    try {
      const b64 = await uiPostCardPng(recap.headline, recap.lines), a = document.createElement('a');
      a.href = 'data:image/png;base64,' + b64; a.download = 'cryogen-recap.png'; document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { m.textContent = e.message; }
  };
  window.recapShare = async () => {
    const m = document.getElementById('recap-msg'); m.textContent = 'Sharing…';
    try { await api('/api/me/recap/share', true); m.textContent = 'Shared. Nice one!'; } catch (e) { m.textContent = e.message; }
  };

  // ── The member's own Strava. Never anyone else's. ──
  let strava = null, stravaNote = '';
  try {
    const m = /#strava=(\w+)/.exec(location.hash || '');
    if (m) { sessionStorage.setItem('cg:strava:note', m[1]); history.replaceState(null, '', location.pathname + location.search); }
  } catch (e) { /* the card still loads */ }
  const STRAVA_MARK = '<span class="brand-mark" style="width:36px;height:36px;border-radius:10px;background:#fff;display:flex;align-items:center;justify-content:center;flex:none;overflow:hidden"><svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path fill="#FC4C02" d="M15.387 17.944l-2.089-4.116h-3.065L15.387 24l5.15-10.172h-3.066m-7.008-5.599l2.836 5.598h4.172L10.463 0l-7 13.828h4.169"/></svg></span>';
  function stravaHead(pill) {
    return `<div style="display:flex;align-items:center;gap:10px">${STRAVA_MARK}<div style="font-weight:800;font-size:16px;letter-spacing:-.02em;flex:1">Strava</div>${pill || ''}</div>`;
  }
  // A name that opens on Strava in a new tab; plain text when there is no Strava address. Only https://www.strava.com addresses are ever linked.
  const link = (url, text) => /^https:\/\/www\.strava\.com\//.test(String(url || '')) ? `<a href="${E(url)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline;text-decoration-color:rgba(252,76,2,.6);text-underline-offset:2px">${E(text)}</a>` : E(text);
  function stravaHtml() {
    const note = stravaNote ? `<div role="status" style="font-size:13px;margin:8px 0 0;color:#d1d5db">${E(stravaNote)}</div>` : '';
    const shell = inner => `<div class="card" style="padding:16px 16px 14px;margin-bottom:0;height:100%;border-left:3px solid #FC4C02">${inner}</div>`;
    if (!strava) return '';
    if (sessionStorage.getItem('assoc') === '1') return '';   // Strava is for full members: Associates see nothing rather than a dead end
    if (!strava.configured) return shell(`${stravaHead()}<div style="font-size:13px;color:#8b95a5;margin-top:10px">${E(strava.detail || 'Strava is not configured yet.')}</div>${note}`);
    if (!strava.connected) {
      const full = strava.slots && strava.slots.full;
      return shell(`${stravaHead()}
      <div style="font-size:13px;color:#9ca3af;margin:10px 0 8px">${full ? `The club Strava list is full (${E(strava.slots.used)} of ${E(strava.slots.cap)}). A captain needs to raise the plan before another rider can connect. Nothing is sent to Strava.` : 'Optional. Your recent rides and your own records on starred climbs stay on this page. Other riders are not loaded.'}</div>${note}
      ${full ? '' : `<label style="display:block;font-size:13px;line-height:1.4"><input id="strava-consent" type="checkbox"/> ${E(strava.consentText || '')}</label>
      <button type="button" style="margin-top:10px;padding:8px 14px;font-size:13px;font-weight:800;border:0;border-radius:8px;background:#FC4C02;color:#fff;cursor:pointer" onclick="stravaConnect()">Connect with Strava</button>`}
      <div id="strava-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div>`);
    }
    const club = strava.inClub === true ? 'In the CRYO-GEN club' : strava.inClub === false ? 'Not in the club yet' : 'Club check unavailable';
    const pill = `<span style="font-size:11px;font-weight:700;padding:3px 8px;border-radius:99px;background:rgba(16,185,129,.15);color:#34d399">${E(club)}</span>`;
    const latest = (strava.rides || [])[0];
    const failed = strava.detail && /did not|slow down/.test(strava.detail);
    const needsPrivate = strava.activityAccess === false;
    const stat = (k, v) => `<div><div style="font-size:15px;font-weight:800">${E(v)}</div><div style="font-size:11px;color:#8b95a5;text-transform:uppercase;letter-spacing:.04em">${k}</div></div>`;
    const arrived = strava.arrived ? `<div role="status" style="margin-top:12px;padding:10px 12px;border-radius:10px;background:rgba(16,185,129,.12);color:#6ee7b7;font-size:13px;font-weight:700">${strava.arrived.name ? `Your ride “${E(strava.arrived.name)}” is in.` : 'A new ride is in.'}</div>` : '';
    const privatePanel = needsPrivate ? `<div style="margin-top:12px;padding:12px 14px;border-radius:12px;background:rgba(252,76,2,.1);border:1px solid rgba(252,76,2,.45)">
        <div style="font-size:15px;font-weight:800">Your rides are not on this card yet</div>
        <div style="font-size:13px;color:#d1d5db;margin-top:4px;line-height:1.45">Strava only shared public rides. Most club rides are set to Only You, so this list stays empty until you allow those. On the next screen, leave the private-activities box ticked.</div>
        <button type="button" style="margin-top:10px;padding:8px 14px;font-size:13px;font-weight:800;border:0;border-radius:8px;background:#FC4C02;color:#fff;cursor:pointer" onclick="stravaUpgrade()">Include rides set to Only You</button>
        <div id="strava-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div>
      </div>` : '';
    const head = latest
      ? `<div style="margin-top:12px;padding:12px 14px;border-radius:12px;background:rgba(252,76,2,.08);border:1px solid rgba(252,76,2,.22)">
          <div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#FC4C02">Latest ride</div>
          <div style="font-size:17px;font-weight:800;line-height:1.25;margin-top:2px">${link(latest.url, latest.name)}</div>
          <div style="display:flex;gap:18px;margin-top:8px">${stat('Date', latest.when)}${stat('Distance', latest.km + ' km')}${latest.minutes != null ? stat('Time', latest.minutes + ' min') : ''}</div>
        </div>`
      : (needsPrivate || failed ? '' : '<div style="font-size:13px;color:#8b95a5;margin-top:10px">No recent activities on this account.</div>');
    const failedNote = failed && !latest ? `<div style="font-size:13px;color:#8b95a5;margin-top:10px">${E(strava.detail)}</div>` : '';
    const older = (strava.rides || []).slice(1).map(r => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;padding:6px 0;border-top:1px solid rgba(255,255,255,.06)"><span style="min-width:0">${link(r.url, r.name)}</span><span style="color:#8b95a5;white-space:nowrap">${E(r.when)} · ${E(r.km)} km</span></div>`).join('');
    const clock = s => { const m = Math.floor(s / 60), sec = s % 60; return m + ':' + String(sec).padStart(2, '0'); };
    const segs = (strava.segments || []).map(s => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;padding:6px 0;border-top:1px solid rgba(255,255,255,.06)"><span>${link(s.url, s.name)} <span style="color:#8b95a5">${E(s.km)} km</span></span><span style="font-variant-numeric:tabular-nums;font-weight:700">${s.prSeconds != null ? E(clock(s.prSeconds)) : '—'}</span></div>`).join('');
    const scopeNote = strava.segmentAccess === false ? '<div style="font-size:13px;color:#FBBF24;margin-top:8px">Segment records need the extra Strava permission. Use the button above and leave every box ticked.</div>' : '';
    return shell(`${stravaHead(pill)}${note}
      ${strava.inClub === false && strava.clubUrl ? `<div style="margin-top:6px"><a href="${E(strava.clubUrl)}" target="_blank" rel="noopener" style="font-size:12px;color:#FC4C02;font-weight:700">Open the club on Strava</a></div>` : ''}
      ${arrived}${privatePanel}${failedNote}
      ${head}
      ${older ? `<div style="margin-top:8px">${older}</div>` : ''}
      <div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#8b95a5;margin:14px 0 2px">Starred climbs</div>
      ${segs || '<div style="font-size:13px;color:#8b95a5;padding-top:4px">Star a cycling segment on Strava and your own PR will show here.</div>'}
      ${scopeNote}
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px"><button type="button" style="${btn}" onclick="stravaDisconnect()">Disconnect</button></div>
      <div style="font-size:11px;color:#8b95a5;margin-top:8px">Only you see this. A new ride shows here, and on your phone if alerts are on.</div>`);
  }
  async function loadStrava() {
    const el = document.getElementById('strava-card'); if (!el) return;
    let associate = false;
    try { associate = sessionStorage.getItem('assoc') === '1'; } catch (e) { associate = false; }
    if (associate) { el.innerHTML = ''; return; }   // Strava is for full members: Associates see no card at all
    if (!el.querySelector('.card')) el.innerHTML = `<div class="card" style="padding:16px;margin:0;height:100%;border-left:3px solid #FC4C02">${stravaHead()}<div style="font-size:13px;color:#8b95a5;margin-top:10px">Loading your rides…</div></div>`;
    try {
      const n = sessionStorage.getItem('cg:strava:note');
      if (n) { sessionStorage.removeItem('cg:strava:note'); stravaNote = { ok: 'Strava connected. Your rides and your own segment records stay on your page.', denied: 'No problem, nothing was connected.', expired: 'That Strava link timed out. Please try again.', not_configured: 'Strava is not configured yet, so nothing was connected.', failed: 'Strava did not confirm that connection. Please try again.' }[n] || ''; }
    } catch (e) { /* no note */ }
    try { strava = await api('/api/me/strava'); el.innerHTML = stravaHtml(); } catch (e) { el.innerHTML = `<div class="card" style="padding:16px;margin-bottom:16px;border-left:3px solid #FC4C02">${stravaHead()}<div style="font-size:13px;color:#8b95a5;margin-top:10px">${E(e.message || 'Strava did not load. Your connection is still saved.')}</div></div>`; }
  }
  window.stravaConnect = async () => {
    const msg = document.getElementById('strava-msg');
    try {
      msg.textContent = 'Taking you to Strava…';
      const box = document.getElementById('strava-consent');
      const r = await fetch('/api/me/strava/connect', { method: 'POST', headers: hdr(), body: JSON.stringify({ consent: !!(box && box.checked), version: strava && strava.consentVersion }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'Could not start Strava.');
      if (!d.authorizeUrl) throw new Error('Strava is not configured yet.');
      location.href = d.authorizeUrl;
    } catch (e) { if (msg) msg.textContent = e.message; }
  };
  window.stravaUpgrade = async () => {
    const msg = document.getElementById('strava-msg');
    try {
      const r = await fetch('/api/me/strava/connect', { method: 'POST', headers: hdr(), body: JSON.stringify({ consent: true, upgrade: true, version: strava && strava.consentVersion }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.authorizeUrl) throw new Error(d.error || 'Could not start Strava.');
      location.href = d.authorizeUrl;
    } catch (e) { if (msg) msg.textContent = e.message; else alert(e.message); }
  };
  window.stravaDisconnect = async () => { try { strava = await api('/api/me/strava/disconnect', true); stravaNote = 'Strava disconnected. The stored tokens were deleted.'; const el = document.getElementById('strava-card'); if (el) el.innerHTML = stravaHtml(); } catch (e) { alert(e.message); } };
  // ── Badges ──
  async function loadBadges() {
    const el = document.getElementById('badges-card'); if (!el) return;
    try {
      const d = await api('/api/me/badges');
      if (!d.earned.length && !d.next) { el.innerHTML = ''; return; }
      const chip = b => `<span title="${E(b.label)}" style="display:inline-flex;gap:6px;align-items:center;padding:4px 10px;margin:3px 4px 3px 0;border-radius:99px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.05);font-size:12px"><span aria-hidden="true">${b.icon}</span>${E(b.label)}</span>`;
      el.innerHTML = `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800;margin-bottom:6px">🏅 Your badges (${d.earned.length})</div>${d.earned.map(chip).join('') || '<div style="font-size:12px;color:#8b95a5">None yet: your first race earns one.</div>'}${d.next ? `<div style="font-size:12px;color:#8b95a5;margin-top:6px">${E(d.next.text)}</div>` : ''}</div>`;
    } catch (e) { el.innerHTML = ''; }
  }
  // ── Captain's cockpit ──
  const names = (l, c) => (l && l.length ? `<span style="color:${c}">${l.map(E).join(', ')}</span>` : '<span style="color:#8b95a5">nobody</span>');
  function cockpitHtml(d) {
    return d.teams.map(t => {
      const n = t.next;
      if (!n) return `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800">🎖️ Captain's cockpit · ${E(t.name)}</div><div style="font-size:12px;color:#8b95a5;margin-top:4px">No race coming up.</div></div>`;
      return `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800">🎖️ Captain's cockpit · ${E(t.name)} · race ${n.week}, ${E(n.date)}</div>
        <div style="font-size:13px;line-height:1.7;margin-top:6px"><div>✅ Yes (${n.yes.length} of ${n.racing} needed): ${names(n.yes, '#34d399')}</div><div>🤔 Maybe: ${names(n.maybe, '#FBBF24')}</div><div>❌ No: ${names(n.no, '#f87171')}</div><div>⏳ Not answered: ${names(n.pending, '#e5e7eb')}</div>${n.inPen.length ? `<div>🏁 In the pen: ${names(n.inPen, '#22d3ee')}</div>` : ''}</div>
        ${n.lineupSet ? `<div style="font-size:12px;color:#8b95a5;margin-top:6px">Line-up set: ${n.lineup.map(E).join(', ')}</div>` : n.suggestion.length ? `<div style="font-size:12px;color:#d1d5db;margin-top:6px"><b>Suggested line-up</b> (yes first, then maybe, strongest vELO first): ${n.suggestion.map(E).join(', ')}${n.short ? `. Still ${n.short} short on yeses.` : ''}</div>` : ''}
        ${n.unreachable && n.unreachable.length ? `<div style="font-size:12px;color:#FBBF24;margin-top:6px">📵 Can't be messaged (no linked Discord): ${n.unreachable.map(E).join(', ')}. Ask them to link it on the dashboard.</div>` : ''}
        ${n.pending.length ? `<div style="margin-top:10px"><button type="button" style="${btn}" onclick="cockpitNudge('${E(t.id)}',${n.weekIndex},this)">Ask the ${n.pending.length} who haven't answered</button> <span class="cockpit-msg" role="status" style="font-size:12px;color:#8b95a5"></span></div>` : ''}</div>`;
    }).join('');
  }
  async function loadCockpit() {
    const el = document.getElementById('cockpit-card'); if (!el) return;
    try { const d = await api('/api/me/cockpit'); el.innerHTML = d.captain ? cockpitHtml(d) : ''; } catch (e) { el.innerHTML = ''; }
  }
  window.cockpitNudge = async (team, week, b) => {
    const m = b.parentElement.querySelector('.cockpit-msg'); m.textContent = 'Asking…'; b.disabled = true;
    try {
      const r = await fetch('/api/me/cockpit/nudge', { method: 'POST', headers: hdr(), body: JSON.stringify({ team, week }) }); const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); m.textContent = d.note;
    } catch (e) { m.textContent = e.message; b.disabled = false; }
  };
  // ── The club streak and a gentle welcome back (on the rider's own screen only; nothing is sent to anyone) ──
  async function loadClubStreak() {
    const el = document.getElementById('clubstreak-card'); if (!el) return;
    try {
      const [cs, me] = await Promise.all([api('/api/rides/club-streak'), api('/api/rides/rideon').catch(() => null)]);
      const t = cs.thisWeek, lines = [];
      if (cs.current >= 2) lines.push(`<b>${cs.current}-week club streak</b> 🔥 The club has had ${cs.goal}+ social-ride places every week. ${t.met ? 'This week is already safe.' : `This week: ${t.places} of ${cs.goal}. Join a ride to keep it alive.`}`);
      else if (t.places) lines.push(`This week the club has ${t.places} of ${cs.goal} social-ride places. Hit ${cs.goal} to start a club streak${cs.best >= 2 ? ` (our best is ${cs.best} weeks)` : ''}.`);
      if (me && me.weeksAway >= 3 && !(me.upcoming || []).length) lines.push(`👋 It has been ${me.weeksAway} weeks since your last social ride. Your club mates would love to see you back.`);
      el.innerHTML = lines.length ? `<div class="card" style="padding:12px 16px;margin-bottom:16px;font-size:13px;line-height:1.6">${lines.join('<br>')}</div>` : '';
    } catch (e) { el.innerHTML = ''; }
  }

  // ── Wrapped: your season in a few numbers ──
  let wrapped = null;
  async function loadWrapped() {
    const el = document.getElementById('wrapped-card'); if (!el) return;
    try {
      wrapped = await api('/api/me/wrapped');
      if (wrapped.empty) { el.innerHTML = ''; return; }
      el.innerHTML = `<details class="card" style="padding:14px 16px;margin-bottom:16px"><summary style="cursor:pointer;font-weight:800">🎁 ${E(wrapped.title)}${wrapped.season ? ` <span style="font-weight:400;color:#8b95a5;font-size:12px">· ${E(wrapped.season)}</span>` : ''}</summary>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:8px;margin-top:10px">${wrapped.stats.map(x => `<div style="padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.05)"><div style="font-size:11px;color:#8b95a5">${x.icon} ${E(x.label)}</div><div style="font-size:16px;font-weight:800;margin-top:2px">${E(x.value)}</div></div>`).join('')}</div>
        ${wrapped.badges.length ? `<div style="margin-top:8px">${wrapped.badges.map(b => `<span style="display:inline-block;margin:2px 4px 2px 0;padding:3px 9px;border-radius:99px;border:1px solid rgba(255,255,255,.18);font-size:12px">${b.icon} ${E(b.label)}</span>`).join('')}</div>` : ''}
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px"><button type="button" style="${btn}" onclick="wrappedImage()">Save as picture</button><button type="button" style="${btn}" onclick="wrappedShare()">Share to the club channel</button><span id="wrapped-msg" role="status" style="font-size:12px;color:#8b95a5;align-self:center"></span></div>
        <div style="font-size:11px;color:#8b95a5;margin-top:6px">Only you see this unless you press share.</div></details>`;
    } catch (e) { el.innerHTML = ''; }
  }
  window.wrappedImage = async () => {
    const m = document.getElementById('wrapped-msg');
    try {
      const b64 = await uiPostCardPng(wrapped.title, wrapped.stats.slice(0, 6).map(x => `${x.icon} ${x.label}: ${x.value}`)), a = document.createElement('a');
      try {   // phones and tablets: the share sheet (Facebook, WhatsApp, Strava...) with the picture attached
        const bin = atob(b64), bytes = Uint8Array.from(bin, c => c.charCodeAt(0)), file = new File([bytes], 'cryogen-season.png', { type: 'image/png' });
        if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: wrapped.title, text: wrapped.title + ' with CRYO-GEN' }); return; }
      } catch (e) { if (e && e.name === 'AbortError') return; }
      a.href = 'data:image/png;base64,' + b64; a.download = 'cryogen-season.png'; document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { m.textContent = e.message; }
  };
  window.wrappedShare = async () => { const m = document.getElementById('wrapped-msg'); m.textContent = 'Sharing…'; try { await api('/api/me/wrapped/share', true); m.textContent = 'Shared. Nice season!'; } catch (e) { m.textContent = e.message; } };

  // ── My data: download what the app holds about you, or ask for it to be erased ──
  async function loadMyData() {
    const el = document.getElementById('mydata-card'); if (!el) return;
    el.innerHTML = `<div class="card" style="padding:14px 16px;margin-top:16px"><div style="font-weight:800">🔒 My data</div>
      <p style="font-size:12px;color:#8b95a5;margin:4px 0 8px">The club app keeps your sign-ups and answers, your vELO line, a daily snapshot of your numbers (including the weight on file), your Discord link and your choices. Daily snapshots are kept for 100 days and the vELO line for 60. Staff also keep fair play and safeguarding records, which are not in the download: ask an administrator about those.</p>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><button type="button" style="${btn}" onclick="myDataDownload()">Download my data</button><button type="button" style="${btn}" onclick="myDataErase()">Ask for my data to be erased</button><span id="mydata-msg" role="status" style="font-size:12px;color:#8b95a5"></span></div></div>`;
  }
  window.myDataDownload = async () => {
    const m = document.getElementById('mydata-msg'); m.textContent = 'Preparing…';
    try {
      const d = await api('/api/me/data'), a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })); a.download = 'cryogen-my-data.json'; document.body.appendChild(a); a.click(); a.remove();
      m.textContent = `Downloaded (${d.stores.length} kinds of record).`;
    } catch (e) { m.textContent = e.message; }
  };
  window.myDataErase = async () => {
    if (!confirm('Ask the club to erase what the app holds about you? An administrator will review it. Your sign-ups and answers will be removed, and you will drop off teams you are on.')) return;
    const m = document.getElementById('mydata-msg');
    try { const d = await api('/api/me/data/erase-request', true); m.textContent = d.already ? 'You have already asked: an administrator will be in touch.' : 'Asked. An administrator will review it.'; } catch (e) { m.textContent = e.message; }
  };

  // ── Reach: a rider who cannot be messaged is shown how to join in ──
  async function loadReach() {
    const el = document.getElementById('reach-card'); if (!el) return;
    try {
      const d = await api('/api/me/reach');
      el.innerHTML = d.reachable ? '' : `<div class="card" style="padding:12px 16px;margin-bottom:16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:220px"><div style="font-weight:800;font-size:13px">💬 Link your Discord</div><div style="font-size:12px;color:#8b95a5">Then your captain, ride leaders and the club can reach you with race reminders, and you can answer in one tap (and use /week, /recap and /answer in Discord). It takes a minute.</div></div><button type="button" style="${btn}" onclick="reachGo()">Link now</button></div>`;
    } catch (e) { el.innerHTML = ''; }
  }
  window.reachGo = () => { const b = document.querySelector('.navbtn[onclick*="\'profile\'"]'); if (b) b.click(); setTimeout(() => { const h = [...document.querySelectorAll('#page-profile *')].find(x => /Discord/i.test(x.textContent) && x.children.length === 0); if (h) h.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 400); };

  // ── Install the app, and a note while the phone is offline ──
  let installEvent = null;
  const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const dismissed = () => { try { return localStorage.getItem('install:dismissed') === '1'; } catch (e) { return false; } };
  function showInstall() {
    const el = document.getElementById('install-card'); if (!el || standalone() || dismissed()) return;
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent), how = installEvent ? `<button type="button" style="${btn}" onclick="installApp()">Install</button>` : ios ? '<span style="font-size:12px;color:#d1d5db">On iPhone or iPad: tap the Share button, then <b>Add to Home Screen</b>.</span>' : '';
    if (!how) { el.innerHTML = ''; return; }
    el.innerHTML = `<div class="card" style="padding:12px 16px;margin-bottom:16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:220px"><div style="font-weight:800;font-size:13px">📲 Put CRYO-GEN on your home screen</div><div style="font-size:12px;color:#8b95a5">Opens like an app, quicker, and still opens when your connection drops.</div></div>${how}<button type="button" style="${btn}" onclick="installDismiss()" aria-label="Hide this">Not now</button></div>`;
  }
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; showInstall(); });
  window.addEventListener('appinstalled', () => { installEvent = null; const el = document.getElementById('install-card'); if (el) el.innerHTML = ''; });
  window.installApp = async () => { if (!installEvent) return; installEvent.prompt(); try { await installEvent.userChoice; } catch (e) { /* closed */ } installEvent = null; showInstall(); };
  window.installDismiss = () => { try { localStorage.setItem('install:dismissed', '1'); } catch (e) { /* kept for this visit only */ } const el = document.getElementById('install-card'); if (el) el.innerHTML = ''; };
  const offlineNote = () => {
    let b = document.getElementById('offline-banner');
    if (navigator.onLine) { if (b) b.remove(); return; }
    if (!b) { b = document.createElement('div'); b.id = 'offline-banner'; b.setAttribute('role', 'status'); b.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9998;background:#1e3a5f;color:#dbeafe;padding:6px 12px;font-size:12px;text-align:center'; document.body.appendChild(b); }
    b.textContent = "You're offline. The app has opened from this device, and answers will not save until you're back online.";
  };
  window.addEventListener('offline', offlineNote); window.addEventListener('online', offlineNote);
  if (document.readyState !== 'loading') offlineNote(); else document.addEventListener('DOMContentLoaded', offlineNote);
  window.MemberCards = { loadMyData, load: () => { [loadClubStreak, loadReach, showInstall, loadOnboard, loadRecap, loadStrava, loadBadges, loadWrapped, loadCockpit].forEach(fn => { try { fn(); } catch (e) { /* one card must not hide the others */ } }); } };
  try { if ((window.role || sessionStorage.getItem('role')) === 'member') MemberCards.load(); } catch (e) { /* sign-in calls load itself */ }
})();
