// The club calendar on Social Rides → Calendar: the next four weeks of club activity in the rider's own time zone (lib/clubcal.js).
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ICON = { TTT: '🏁', ZRL: '🚀', Ride: '🚴', 'Weekly ride': '🔁' };
  const COLOR = { TTT: '#f59e0b', ZRL: '#a78bfa', Ride: '#34d399', 'Weekly ride': '#22d3ee' };
  let data = null, kind = 'all', failed = false;

  window.loadClubCal = async function () {
    const root = document.getElementById('clubcal-root'); if (!root) return;
    if (!data) root.innerHTML = '<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">Loading the calendar…</div>';
    try {
      const r = await fetch('/api/club-calendar', { headers: tttHeaders() });
      if (r.status === 401) { root.innerHTML = '<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">Sign in to see the club calendar.</div>'; return; }
      if (!r.ok) throw new Error('bad');
      data = await r.json(); failed = false;
    } catch (e) { failed = true; }
    render();
  };

  window.clubCalKind = k => { kind = k; render(); };

  function render() {
    const root = document.getElementById('clubcal-root'); if (!root) return;
    if (failed && !data) { root.innerHTML = '<div class="card" style="padding:16px;font-size:13px;color:#FBBF24">Could not load the calendar. <a href="#" onclick="loadClubCal();return false" style="color:var(--accent)">Try again</a></div>'; return; }
    const now = Date.now(), tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const items = data.items.filter(i => kind === 'all' || i.kind === kind);
    const kinds = ['all', ...Array.from(new Set(data.items.map(i => i.kind)))];
    const chip = k => `<button onclick="clubCalKind('${E(k)}')" style="padding:5px 12px;font-size:12px;font-weight:700;border-radius:99px;cursor:pointer;border:1px solid ${kind === k ? 'rgba(var(--accent-rgb),0.5)' : 'rgba(255,255,255,0.15)'};background:${kind === k ? 'rgba(var(--accent-rgb),0.15)' : 'transparent'};color:${kind === k ? 'var(--accent)' : '#e5e7eb'}">${k === 'all' ? 'Everything' : E(k)}</button>`;
    const dayKey = ms => new Date(ms).toLocaleDateString('en-CA');   // local yyyy-mm-dd
    const todayKey = dayKey(now), tomorrowKey = dayKey(now + 86400000);
    const days = [];
    for (const i of items) { const k = i.timed ? dayKey(i.atMs) : i.date; let d = days.find(x => x.k === k); if (!d) days.push(d = { k, ms: i.timed ? i.atMs : Date.parse(i.date + 'T12:00:00'), rows: [] }); d.rows.push(i); }
    const head = d => { const dt = new Date(d.ms), nice = dt.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' }); return d.k === todayKey ? `Today · ${nice}` : d.k === tomorrowKey ? `Tomorrow · ${nice}` : nice; };
    const row = i => {
      const t = i.timed ? new Date(i.atMs).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : 'All day', c = COLOR[i.kind] || '#9ca3af';
      return `<div style="display:flex;gap:12px;align-items:flex-start;padding:10px 14px;border-top:1px solid rgba(255,255,255,0.06);${i.cancelled ? 'opacity:.5' : ''}"><div style="width:78px;flex:none;white-space:nowrap;font-size:13px;font-weight:800;color:${c}">${E(t)}</div><div style="flex:1;min-width:0"><div style="font-size:14px;font-weight:700;${i.cancelled ? 'text-decoration:line-through' : ''}">${ICON[i.kind] || '📅'} ${E(i.title)}${i.cancelled ? ' <span style="font-size:11px;color:#f87171;font-weight:700;text-decoration:none">CANCELLED</span>' : ''}${i.gaps ? ' <span style="font-size:11px;color:#FBBF24;font-weight:700">needs cover</span>' : ''}</div>${i.note ? `<div style="font-size:12px;color:#9ca3af;margin-top:2px">${E(i.note)}</div>` : ''}</div><div style="font-size:11px;color:${c};font-weight:700;flex:none">${E(i.kind)}</div></div>`;
    };
    root.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">${kinds.map(chip).join('')}</div>`
      + (days.length ? days.map(d => `<div class="card" style="margin-bottom:12px;overflow:hidden"><div style="padding:9px 14px;font-size:12px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--accent);background:rgba(var(--accent-rgb),0.07)">${E(head(d))}</div>${d.rows.map(row).join('')}</div>`).join('')
        : '<div class="card" style="padding:16px;font-size:13px;color:#9ca3af">Nothing is on the calendar for the next four weeks yet.</div>')
      + `<div style="font-size:11px;color:#8b95a5;margin-top:4px">Times are in your time zone${tz ? ` (${E(tz.replace('_', ' '))})` : ''}.${data.problems && data.problems.length ? ` Could not read: ${E(data.problems.join(', '))}.` : ''}</div>`;
  }
})();
