'use strict';
// Badges, a weekly goal ring and a season recap on Home, from the member's own race results (the Duolingo / Apple Fitness / Spotify Wrapped ideas).
// Everything is worked out on this device from /api/me/results; the weekly goal is kept in this browser only.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const place = r => (r.catPos != null ? r.catPos : r.pos);
  const weekOf = t => Math.floor((t * 1000 - 4 * 864e5) / (7 * 864e5));
  const seasonFrom = (now = Date.now()) => { const d = new Date(now); return Date.UTC(d.getUTCMonth() >= 8 ? d.getUTCFullYear() : d.getUTCFullYear() - 1, 8, 1) / 1000; };
  const BADGES = [
    { id: 'first', icon: '🚴', name: 'First race', test: s => s.races >= 1 },
    { id: 'ten', icon: '🔟', name: '10 races', test: s => s.races >= 10 },
    { id: 'fifty', icon: '🏅', name: '50 races', test: s => s.races >= 50 },
    { id: 'podium', icon: '🥉', name: 'First podium', test: s => s.podiums >= 1 },
    { id: 'win', icon: '🥇', name: 'First win', test: s => s.wins >= 1 },
    { id: 'top10', icon: '⭐', name: 'Top-10 finish', test: s => s.best !== null && s.best <= 10 },
    { id: 'streak4', icon: '🔥', name: '4-week streak', test: s => s.bestStreak >= 4 },
    { id: 'streak12', icon: '🌋', name: '12-week streak', test: s => s.bestStreak >= 12 },
  ];
  function stats(list, now = Date.now()) {
    const done = (list || []).filter(r => r.time), ps = done.map(place).filter(p => p != null), weeks = [...new Set(done.map(r => weekOf(r.time)))].sort((a, b) => a - b);
    let best = 0, run = 0, prev = null; for (const w of weeks) { run = prev !== null && w === prev + 1 ? run + 1 : 1; best = Math.max(best, run); prev = w; }
    const wn = weekOf(now / 1000), lastW = weeks.length ? weeks[weeks.length - 1] : null; let cur = 0;
    if (lastW !== null && wn - lastW <= 1) { cur = 1; for (let i = weeks.length - 2; i >= 0 && weeks[i] === weeks[i + 1] - 1; i--) cur++; }   // a run that reaches this week or last week is still alive
    return { currentStreak: cur, weeksAway: lastW === null ? null : wn - lastW, races: done.length, podiums: ps.filter(p => p <= 3).length, wins: ps.filter(p => p === 1).length, best: ps.length ? Math.min(...ps) : null, bestStreak: best,
      thisWeek: done.filter(r => weekOf(r.time) === weekOf(now / 1000)).length };
  }
  function recap(list, now = Date.now()) {
    const from = seasonFrom(now), mine = (list || []).filter(r => r.time && r.time >= from), ps = mine.map(place).filter(p => p != null), st = stats(mine, now);
    const byMonth = {}; mine.forEach(r => { const m = new Date(r.time * 1000).toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' }); byMonth[m] = (byMonth[m] || 0) + 1; });
    const busiest = Object.entries(byMonth).sort((a, b) => b[1] - a[1])[0];
    return { races: mine.length, podiums: st.podiums, wins: st.wins, best: st.best, streak: st.bestStreak, busiest: busiest ? { month: busiest[0], races: busiest[1] } : null, avg: ps.length ? Math.round(ps.reduce((a, b) => a + b, 0) / ps.length) : null };
  }
  // A season target (the Strava / Duolingo yearly-goal idea): races to finish this season, kept on the rider's own device.
  const SEASON_CHOICES = [10, 20, 30, 50];
  const getSeasonGoal = () => { try { const n = parseInt(localStorage.getItem('cg:goal:season'), 10); return n > 0 && n <= 500 ? n : 0; } catch (e) { return 0; } };
  const setSeasonGoal = n => { try { localStorage.setItem('cg:goal:season', String(n)); } catch (e) { /* kept for this visit only */ } };
  function seasonProgress(done, goal, now = Date.now()) {
    if (!goal) return null;
    const from = seasonFrom(now) * 1000, end = Date.UTC(new Date(from).getUTCFullYear() + 1, 8, 1), pct = Math.min(100, Math.round(done / goal * 100));
    const left = Math.max(0, Math.ceil((end - now) / (7 * 864e5))), need = Math.max(0, goal - done);
    return { pct, done, goal, need, weeksLeft: left, perWeek: need && left ? Math.round(need / left * 10) / 10 : 0, met: done >= goal };
  }
  const getGoal = () => { try { const n = parseInt(localStorage.getItem('cg:goal:week'), 10); return n > 0 && n <= 14 ? n : 0; } catch (e) { return 0; } };
  const setGoal = n => { try { localStorage.setItem('cg:goal:week', String(n)); } catch (e) { /* kept for this visit only */ } };
  // One friendly line about momentum: a live streak to protect, or a gentle welcome back. Shown only on the rider's own page; nothing is sent to anyone.
  function momentum(s) {
    if (s.currentStreak >= 2) return { icon: '🔥', text: `${s.currentStreak}-week streak.${s.thisWeek ? ' Safe for this week.' : ' Race this week to keep it going.'}` };
    if (s.weeksAway !== null && s.weeksAway >= 3) return { icon: '👋', text: `It has been ${s.weeksAway} weeks since your last race. Your club mates would love to see you back.` };
    return null;
  }
  function ring(done, goal) {
    const r = 26, c = 2 * Math.PI * r, f = goal ? Math.min(1, done / goal) : 0;
    return `<svg width="64" height="64" viewBox="0 0 64 64" role="img" aria-label="${done} of ${goal} races this week"><circle cx="32" cy="32" r="${r}" fill="none" stroke="rgba(255,255,255,0.1)" stroke-width="7"/><circle cx="32" cy="32" r="${r}" fill="none" stroke="${f >= 1 ? '#22c55e' : 'var(--accent)'}" stroke-width="7" stroke-linecap="round" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 32 32)"/><text x="32" y="37" text-anchor="middle" font-size="15" font-weight="800" fill="currentColor">${done}/${goal || '–'}</text></svg>`;
  }
  let challenge = null, chAt = 0;
  async function loadChallenge() {
    if (Date.now() - chAt < 600000) return; chAt = Date.now();
    try { const r = await fetch('/api/results/leaderboard', { headers: typeof tttHeaders === 'function' ? tttHeaders() : {} }); if (r.ok) { challenge = (await r.json()).challenge || null; render(); } } catch (e) { /* the card just stays out */ }
  }
  function challengeHtml() {
    if (!challenge || !(challenge.goal > 0)) return '';
    const pct = Math.min(100, Math.round(challenge.done / challenge.goal * 100)), met = challenge.done >= challenge.goal;
    return `<div style="margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.08)"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:4px">🤝 Club challenge this month</div>
      <div style="font-size:13px;margin-bottom:6px"><b>${challenge.done}</b> of ${challenge.goal} club race finishes${met ? ' · goal beaten, well done team!' : ` · ${challenge.goal - challenge.done} to go`}</div>
      <div role="progressbar" aria-valuemin="0" aria-valuemax="${challenge.goal}" aria-valuenow="${Math.min(challenge.done, challenge.goal)}" style="height:8px;border-radius:4px;background:rgba(255,255,255,0.1);overflow:hidden"><div style="height:100%;width:${pct}%;background:${met ? '#22c55e' : 'var(--accent)'}"></div></div></div>`;
  }
  // A picture of the season to post or send: drawn in the browser, nothing is uploaded. Shared with the phone's share sheet where there is one, otherwise saved as a PNG.
  function cardLines(rc) {
    const l = [`${rc.races} race${rc.races === 1 ? '' : 's'} · ${rc.podiums} podium${rc.podiums === 1 ? '' : 's'} · ${rc.wins} win${rc.wins === 1 ? '' : 's'}`];
    if (rc.best !== null) l.push(`Best finish #${rc.best}`);
    if (rc.busiest) l.push(`Busiest month: ${rc.busiest.month} (${rc.busiest.races})`);
    if (rc.streak >= 2) l.push(`Longest streak: ${rc.streak} weeks`);
    return l;
  }
  async function shareCard(rc) {
    const c = document.createElement('canvas'); c.width = 1080; c.height = 1080; const g = c.getContext('2d'); if (!g) return;
    const accent = (getComputedStyle(document.documentElement).getPropertyValue('--accent') || '').trim() || '#22d3ee';
    g.fillStyle = '#0b1220'; g.fillRect(0, 0, 1080, 1080); g.fillStyle = accent; g.fillRect(0, 0, 1080, 18);
    g.fillStyle = '#fff'; g.font = '800 64px system-ui,sans-serif'; g.fillText('CRYO-GEN', 80, 170);
    g.fillStyle = accent; g.font = '700 44px system-ui,sans-serif'; g.fillText('My season so far', 80, 240);
    g.fillStyle = '#e5e7eb'; g.font = '600 52px system-ui,sans-serif'; cardLines(rc).forEach((t, i) => g.fillText(t, 80, 400 + i * 120));
    g.fillStyle = '#8b95a5'; g.font = '500 34px system-ui,sans-serif'; g.fillText('club.cryogen.team', 80, 1000);
    const blob = await new Promise(r => c.toBlob(r, 'image/png')); if (!blob) return;
    const file = new File([blob], 'cryogen-season.png', { type: 'image/png' });
    try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'My CRYO-GEN season' }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'cryogen-season.png'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  let last = null, showRecap = false;
  function render(list) {
    if (list) { last = list; if (list.length && (window.role || sessionStorage.getItem('role')) === 'member') loadChallenge(); }
    const el = document.getElementById('milestones-card'); if (!el) return;
    if ((window.role || sessionStorage.getItem('role')) !== 'member' || !last || !last.length) { el.innerHTML = ''; return; }
    const s = stats(last), got = BADGES.filter(b => b.test(s)), goal = getGoal(), rc = recap(last);
    const badges = BADGES.map(b => { const on = b.test(s); return `<span title="${E(b.name)}${on ? '' : ' (not yet)'}" style="display:inline-flex;align-items:center;gap:4px;font-size:12px;padding:3px 9px;border-radius:12px;border:1px solid ${on ? 'rgba(var(--accent-rgb),0.5)' : 'rgba(255,255,255,0.1)'};opacity:${on ? 1 : 0.4}"><span aria-hidden="true">${b.icon}</span>${E(b.name)}</span>`; }).join(' ');
    el.innerHTML = `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:10px">
      <div style="text-align:center">${ring(s.thisWeek, goal)}</div>
      <div style="flex:1;min-width:180px"><div style="font-weight:800">🎯 Weekly goal</div><div style="font-size:12px;color:#8b95a5;margin:2px 0 6px">${goal ? (s.thisWeek >= goal ? 'Goal reached. Nice week.' : `${goal - s.thisWeek} more race${goal - s.thisWeek === 1 ? '' : 's'} to fill the ring.`) : 'Pick how many races you want each week.'}</div>
        <div role="group" aria-label="Races a week goal">${[1, 2, 3, 4].map(n => `<button type="button" class="goal-btn" data-n="${n}" aria-pressed="${goal === n}" style="font-size:12px;padding:2px 10px;margin-right:4px;border-radius:10px;border:1px solid ${goal === n ? 'var(--accent)' : 'rgba(255,255,255,0.15)'};background:${goal === n ? 'rgba(var(--accent-rgb),0.15)' : 'transparent'};color:inherit;cursor:pointer">${n}</button>`).join('')}</div></div></div>
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:6px">Badges · ${got.length} of ${BADGES.length}</div><div style="display:flex;flex-wrap:wrap;gap:6px">${badges}</div>
      ${(g => { const sp = seasonProgress(rc.races, g); return `<div style="margin-top:12px"><div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:4px">🏁 Season goal</div>${sp ? `<div style="font-size:13px;margin-bottom:6px"><b>${sp.done}</b> of ${sp.goal} races${sp.met ? ' · goal reached, brilliant!' : ` · about ${sp.perWeek} a week to get there`}</div><div role="progressbar" aria-label="Season goal" aria-valuemin="0" aria-valuemax="${sp.goal}" aria-valuenow="${Math.min(sp.done, sp.goal)}" style="height:8px;border-radius:4px;background:rgba(255,255,255,0.1);overflow:hidden;margin-bottom:6px"><div style="height:100%;width:${sp.pct}%;background:var(--accent,#22d3ee)"></div></div>` : '<div style="font-size:12px;color:#8b95a5;margin-bottom:6px">Pick a target for the season.</div>'}<div role="group" aria-label="Races this season goal">${SEASON_CHOICES.map(n => `<button type="button" class="season-btn" data-n="${n}" aria-pressed="${g === n}" style="font-size:12px;padding:2px 10px;margin-right:4px;border-radius:10px;border:1px solid rgba(255,255,255,0.18);background:${g === n ? 'var(--accent,#22d3ee)' : 'transparent'};color:${g === n ? '#000' : '#e5e7eb'};cursor:pointer">${n}</button>`).join('')}</div></div>`; })(getSeasonGoal())}
      ${(m => m ? `<div role="status" style="font-size:13px;margin-top:10px;padding:8px 12px;border-radius:8px;background:rgba(255,255,255,0.05)">${m.icon} ${E(m.text)}</div>` : '')(momentum(s))}
      ${challengeHtml()}
      <div style="margin-top:10px"><button type="button" id="recap-toggle" class="btn" style="font-size:12px;padding:4px 12px">${showRecap ? 'Hide' : '📊 My season so far'}</button></div>
      ${showRecap ? `<div style="margin-top:10px;font-size:13px;line-height:1.6">${rc.races ? `This season: <b>${rc.races}</b> race${rc.races === 1 ? '' : 's'}, <b>${rc.podiums}</b> podium${rc.podiums === 1 ? '' : 's'}, <b>${rc.wins}</b> win${rc.wins === 1 ? '' : 's'}${rc.best !== null ? `, best finish <b>#${rc.best}</b>` : ''}${rc.avg !== null ? `, average place <b>#${rc.avg}</b>` : ''}. ${rc.busiest ? `Busiest month: <b>${E(rc.busiest.month)}</b> (${rc.busiest.races}). ` : ''}${rc.streak >= 2 ? `Longest streak: <b>${rc.streak} weeks</b>.` : ''}` : 'No races yet this season. Your first one starts the story.'}</div>${rc.races ? '<div style="margin-top:8px"><button type="button" id="recap-share" class="btn" style="font-size:12px;padding:4px 12px">📤 Share my season card</button></div>' : ''}` : ''}</div>`;
    el.querySelectorAll('.goal-btn').forEach(b => b.addEventListener('click', () => { setGoal(Number(b.dataset.n)); render(); }));
    el.querySelectorAll('.season-btn').forEach(b => b.addEventListener('click', () => { setSeasonGoal(Number(b.dataset.n)); render(); }));
    const sh = document.getElementById('recap-share'); if (sh) sh.addEventListener('click', () => shareCard(rc));
    const t = document.getElementById('recap-toggle'); if (t) t.addEventListener('click', () => { showRecap = !showRecap; render(); });
  }
  window.Milestones = { seasonProgress, momentum, shareCard, cardLines, render, stats, recap, BADGES, challengeHtml, setChallenge: c => { challenge = c; } };
})();
