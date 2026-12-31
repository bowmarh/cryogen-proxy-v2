// The community desk. Staff (Control room → Community): newcomer buddies, anniversaries, the records board. Riders: a card with the records, their buddy and their anniversary.
(function () {
  const E = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const btn = 'padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.18);border-radius:6px;cursor:pointer';
  const H = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  async function api(path, body) {
    const r = await fetch(path, body === undefined ? { headers: H() } : { method: 'POST', headers: { ...H(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); return d;
  }
  const STEP = { hello: 'Said hello', ride1: 'First ride', ride2: 'Second ride', ride3: 'Third ride' };
  const field = (id, label, extra = '') => `<label class="lbl" for="${id}">${label}</label><input id="${id}" class="inp" ${extra} style="margin-bottom:6px"/>`;
  const val = id => ((document.getElementById(id) || {}).value || '').trim();
  let staff = null, note = '';

  // ── Staff ──
  const root = () => document.getElementById('comm-root');
  const say = (m, bad) => { note = m ? `<div role="status" style="margin:8px 0;padding:8px 12px;border-radius:8px;font-size:13px;background:${bad ? 'rgba(248,113,113,.12);color:#fca5a5' : 'rgba(52,211,153,.12);color:#6ee7b7'}">${E(m)}</div>` : ''; };
  let rd = null;
  async function load() { try { staff = await api('/api/community/staff'); rd = { fb: (await api('/api/community/ridefeedback')).rides, cl: await api('/api/community/checklist') }; } catch (e) { say(e.message, true); } renderStaff(); }
  function renderStaff() {
    const el = root(); if (!el) return;
    if (!staff) { el.innerHTML = note || 'Loading…'; return; }
    const sect = (t, sub, body) => `<div class="card" style="padding:14px 16px;margin-top:10px"><b>${t}</b><div style="font-size:12px;color:#9ca3af;margin:4px 0 8px">${sub}</div>${body}</div>`;
    const buddies = staff.buddies.map(b => `<div style="padding:8px 0;border-top:1px solid rgba(255,255,255,0.08)"><div style="font-size:13px"><b>${E(b.newcomer.name)}</b> with buddy <b>${E(b.buddy.name)}</b> · ${b.done} of ${b.of}${b.note ? ` · <i>${E(b.note)}</i>` : ''}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${staff.steps.map(s => `<button type="button" style="${btn};${b.steps && b.steps[s] ? 'border-color:#34d399;color:#6ee7b7' : ''}" aria-pressed="${!!(b.steps && b.steps[s])}" onclick="communityStep('${E(b.id)}','${s}',${!(b.steps && b.steps[s])})">${b.steps && b.steps[s] ? '✅' : '⚪'} ${STEP[s]}</button>`).join('')}<button type="button" style="${btn}" onclick="communityDel('buddy','${E(b.id)}')">Remove</button></div></div>`).join('') || '<div style="font-size:13px;color:#9ca3af">No buddy pairs yet.</div>';
    const ann = staff.anniversaries.map(a => `<div style="font-size:13px;padding:4px 0">🎂 <b>${E(a.name)}</b> · ${a.years} year${a.years === 1 ? '' : 's'} · ${a.inDays === 0 ? 'today' : a.inDays < 0 ? Math.abs(a.inDays) + ' day(s) ago' : 'in ' + a.inDays + ' day(s)'} (${E(a.on)})</div>`).join('') || '<div style="font-size:13px;color:#9ca3af">None in the next 30 days.</div>';
    const since = staff.since.map(s => `<span style="display:inline-block;margin:2px 6px 2px 0;font-size:12px">${E(s.name)} ${E(s.date)} <button type="button" style="${btn};padding:1px 6px" aria-label="Remove ${E(s.name)}" onclick="communityDel('since','${E(s.zwid)}')">✕</button></span>`).join('');
    const recs = staff.records.map(r => `<div style="font-size:13px;padding:6px 0;border-top:1px solid rgba(255,255,255,0.08)"><span style="color:#8b95a5">${E(r.category)}</span> · <b>${E(r.title)}</b>: ${E(r.holder)} · ${E(r.value)}${r.date ? ' · ' + E(r.date) : ''} <button type="button" style="${btn};padding:1px 8px" onclick="communityDel('record','${E(r.id)}')">Remove</button></div>`).join('') || '<div style="font-size:13px;color:#9ca3af">No records yet.</div>';
    const FACE = ['', '😕', '😊', '🤩'];
    const fbH = rd && rd.fb.length ? rd.fb.map(r => `<div style="font-size:13px;padding:6px 0;border-top:1px solid rgba(255,255,255,0.08)"><b>${E(r.title)}</b> (${E(r.date)}) · ${FACE[Math.round(r.avg)]} ${r.avg} of 3 from ${r.count}${r.notes.length ? `<ul style="margin:4px 0 0 18px;color:#9ca3af">${r.notes.map(n => `<li>${E(n)}</li>`).join('')}</ul>` : ''}</div>`).join('') : '<div style="font-size:13px;color:#9ca3af">No ratings yet. Riders are asked after each ride.</div>';
    const clH = rd && rd.cl.rides.length ? rd.cl.rides.map(r => `<div style="padding:6px 0;border-top:1px solid rgba(255,255,255,0.08)"><b style="font-size:13px">${E(r.title)}</b> <span style="color:#8b95a5;font-size:12px">${E(r.date)}</span>${rd.cl.items.map((t, i) => `<label style="display:block;font-size:13px;margin-top:4px"><input type="checkbox" ${r.done.includes(i) ? 'checked' : ''} onchange="communityCheck('${E(r.id)}',${i},this.checked)"/> ${E(t)}</label>`).join('')}</div>`).join('') : '<div style="font-size:13px;color:#9ca3af">No upcoming rides.</div>';
    const find = sect('🔎 Find a rider', 'Name or Zwift ID.', `<input id="cf-q" class="inp" aria-label="Find a rider" placeholder="Start typing…" oninput="communityFind(this.value)" style="margin-bottom:6px"/><div id="cf-out" aria-live="polite"></div>`);
    el.innerHTML = `${note}` + find + sect('✅ Ride-day checklist', 'Tick things off for the next rides.', clH) + sect('💬 How the rides went', 'Anonymous: riders rate 1 to 3 after a ride. Names are never shown.', fbH) +
      sect('🤝 Newcomer buddies', 'Pair a new rider with a friendly member and tick off their first rides. Nothing is sent to anyone: it is your checklist.', `${buddies}<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0 10px;margin-top:8px">${field('cb-nz', 'Newcomer Zwift ID', 'inputmode="numeric"')}${field('cb-nn', 'Newcomer name')}${field('cb-bz', 'Buddy Zwift ID', 'inputmode="numeric"')}${field('cb-bn', 'Buddy name')}</div>${field('cb-note', 'Note (staff only)', 'maxlength="200"')}<button type="button" style="${btn}" onclick="communityAdd('buddy')">Add pair</button>`) +
      sect('🎂 Anniversaries', 'Riders reaching a year or more with CRYO-GEN. Enter each rider\'s join date once.', `${ann}<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0 10px;margin-top:8px">${field('cs-z', 'Zwift ID', 'inputmode="numeric"')}${field('cs-n', 'Name')}${field('cs-d', 'Joined (2025-03-14)', 'placeholder="YYYY-MM-DD"')}</div><button type="button" style="${btn}" onclick="communityAdd('since')">Save join date</button><div style="margin-top:8px">${since}</div>`) +
      sect('🏆 Club records', 'Riders see these on their home page.', `${recs}<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:0 10px;margin-top:8px">${field('cr-t', 'Record (Best 20 min)')}${field('cr-h', 'Held by')}${field('cr-v', 'Result (4.3 w/kg)')}${field('cr-c', 'Group (Power)')}${field('cr-d', 'Date (optional)', 'placeholder="YYYY-MM-DD"')}</div><button type="button" style="${btn}" onclick="communityAdd('record')">Save record</button>`);
  }
  window.communityMount = () => { staff = null; note = ''; load(); };
  window.communityAdd = async kind => {
    try {
      if (kind === 'buddy') await api('/api/community/buddy', { newcomerZwid: val('cb-nz'), newcomerName: val('cb-nn'), buddyZwid: val('cb-bz'), buddyName: val('cb-bn'), note: val('cb-note') });
      else if (kind === 'since') await api('/api/community/since', { zwid: val('cs-z'), name: val('cs-n'), date: val('cs-d') });
      else await api('/api/community/record', { title: val('cr-t'), holder: val('cr-h'), value: val('cr-v'), category: val('cr-c'), date: val('cr-d') });
      say('Saved.');
    } catch (e) { say(e.message, true); }
    await load();
  };
  let ft = null;
  window.communityFind = q => { clearTimeout(ft); ft = setTimeout(async () => { const out = document.getElementById('cf-out'); if (!out) return; if (q.trim().length < 2) { out.innerHTML = ''; return; } try { const h = (await api('/api/staff/find?q=' + encodeURIComponent(q.trim()))).hits; out.innerHTML = h.length ? h.map(r => `<div style="font-size:13px;padding:5px 0;border-top:1px solid rgba(255,255,255,0.08)"><b>${E(r.name || r.zwid)}</b> · ${E(r.zwid)}${r.status ? ' · ' + E(r.status) : ''}${r.tier ? ' · ' + E(r.tier) : ''}${r.since ? ' · member since ' + E(r.since) : ''}${r.buddy.length ? ' · ' + r.buddy.map(E).join(', ') : ''}</div>`).join('') : '<div style="font-size:13px;color:#9ca3af">Nobody found.</div>'; } catch (e) { out.innerHTML = `<div style="color:#fca5a5;font-size:13px">${E(e.message)}</div>`; } }, 250); };
  window.communityCheck = async (rideId, item, done) => { try { await api('/api/community/checklist', { rideId, item, done }); } catch (e) { say(e.message, true); renderStaff(); } };
  window.communityStep = async (id, step, done) => { try { await api('/api/community/buddy/step', { id, step, done }); say(''); } catch (e) { say(e.message, true); } await load(); };
  window.communityDel = async (kind, id) => {
    if (!confirm('Remove this?')) return;
    try { await api(`/api/community/${kind}/delete`, kind === 'since' ? { zwid: id } : { id }); say('Removed.'); } catch (e) { say(e.message, true); }
    await load();
  };

  // ── Riders ──
  async function loadCard() {
    const el = document.getElementById('community-card'); if (!el) return;
    if ((window.role || sessionStorage.getItem('role')) !== 'member') { el.innerHTML = ''; return; }
    let d; try { d = await api('/api/me/community'); } catch (e) { el.innerHTML = ''; return; }
    let due = []; try { due = (await api('/api/me/ride-feedback')).rides; } catch (e) { /* no prompt */ }
    const parts = [];
    try { const w = (await api('/api/rides/whos-riding')).ride; if (w) parts.push(`<div style="font-size:13px;margin-bottom:8px">🚴 <b>${E(w.title)}</b> (${E(w.date)}): ${w.going ? `<b>${w.going}</b> going${w.names.length ? ' · ' + w.names.map(E).join(', ') : ''}` : 'be the first to say yes'}</div>`); } catch (e) { /* the line is optional */ }
    due.forEach(r => parts.push(`<div data-ride="${E(r.id)}" style="margin-bottom:10px"><div style="font-size:13px;margin-bottom:6px">How was <b>${E(r.title)}</b> (${E(r.date)})?</div><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">${[[1, '😕', 'Not great'], [2, '😊', 'Good'], [3, '🤩', 'Brilliant']].map(([n, f, l]) => `<button type="button" class="btn" aria-label="${l}" style="font-size:20px;padding:2px 12px" onclick="communityRate('${E(r.id)}',${n})">${f}</button>`).join('')}</div></div>`));
    if (d.anniversary && d.anniversary.today) parts.push(`<div style="font-size:15px;font-weight:800;margin-bottom:8px">🎂 Happy ${d.anniversary.years}-year anniversary with CRYO-GEN!</div>`);
    d.buddies.forEach(b => parts.push(`<div style="font-size:13px;margin-bottom:8px">🤝 ${b.role === 'newcomer' ? `Your club buddy is <b>${E(b.with)}</b>` : `You are looking after <b>${E(b.with)}</b>`} · ${b.done} of ${b.of} first steps done</div>`));
    if (d.records.length) parts.push(`<div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:4px">🏆 Club records</div>${d.records.map(r => `<div style="font-size:13px;padding:3px 0"><b>${E(r.title)}</b> · ${E(r.holder)} · ${E(r.value)}${r.date ? ` <span style="color:#8b95a5">(${E(r.date)})</span>` : ''}</div>`).join('')}`);
    const zwiftParts = [];
    try {
      const zl = await api('/api/me/zwiftlink');
      if (zl.configured) {
        const hint = (location.hash.match(/zwiftlink=(\w+)/) || [])[1], msg = { ok: 'Connected. Your numbers will appear in a minute.', denied: 'No problem, nothing was connected.', expired: 'That link timed out. Please try again.', failed: 'Something went wrong. Please try again.' }[hint] || '';
        let body;
        if (zl.connected) {
          const pr = (await api('/api/me/zwiftlink/profile')).profile, wk = w => (pr.kg && w ? ' · ' + (w / pr.kg).toFixed(2) + ' w/kg' : ''), bits = pr ? [['Racing score', pr.racingScore], ['zFTP', pr.zftp ? Math.round(pr.zftp) + ' W' + wk(pr.zftp) : null], ['zMAP', pr.zmap ? Math.round(pr.zmap) + ' W' + wk(pr.zmap) : null], ['VO2max', pr.vo2max ? Math.round(pr.vo2max * 10) / 10 : null], ['Category', pr.category], ['Women\'s category', pr.categoryWomen]].filter(x => x[1]).map(x => `<span style="margin-right:14px"><b>${E(String(x[1]))}</b> <span style="color:#8b95a5">${x[0]}</span></span>`).join('') : '';
          body = `<div style="font-size:13px;margin:10px 0 6px">${bits || 'Connected. Your numbers will appear after your next ride.'}</div><button type="button" class="btn" style="font-size:12px;padding:3px 12px" onclick="communityZwiftOff()">Disconnect</button>`;
        } else body = `<div style="font-size:13px;margin:10px 0 8px">Connect your Zwift account and the club sees your racing score, zFTP and category automatically. You can disconnect any time.</div><button type="button" class="btn" style="font-size:13px;padding:5px 14px" onclick="communityZwiftOn()">Connect Zwift</button>`;
        zwiftParts.push(`<div style="display:flex;align-items:center;gap:10px"><span class="brand-mark" style="width:32px;height:32px;border-radius:8px;background:#FB6418;display:flex;align-items:center;justify-content:center;flex:none;overflow:hidden" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 32 32" aria-hidden="true"><rect x="6" y="6" width="20" height="5" fill="#fff"/><polygon points="22,11 26,11 14,21 10,21" fill="#fff"/><rect x="6" y="21" width="20" height="5" fill="#fff"/></svg></span><div style="font-weight:800;font-size:16px">Zwift</div></div>${msg ? `<div role="status" style="font-size:12px;margin-top:6px">${E(msg)}</div>` : ''}${body}`);
      }
    } catch (e) { /* Zwift Link is optional */ }
    try {
      const zl2 = await api('/api/me/zwiftlink');
      if (zl2.configured && zl2.connected) {
        const [rd, tr, bd] = await Promise.all([api('/api/me/rides'), api('/api/me/rides/trends').catch(() => null), api('/api/rides/board?by=km').catch(() => null)]);
        const st = rd.streaks || {}, t = x => `${x.rides} rides · ${x.km} km · ${x.hours} h · ${x.climb} m up`;
        const chg = tr && tr.change || {}, ch = (k, n) => chg[k] == null ? '' : `<span style="margin-right:10px">${n} <b>${chg[k] > 0 ? '+' : ''}${chg[k]}</b></span>`;
        const stat = (k, v) => `<div><div style="font-size:15px;font-weight:800">${E(v)}</div><div style="font-size:11px;color:#8b95a5;text-transform:uppercase;letter-spacing:.04em">${k}</div></div>`;
        const row = r => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:13px;padding:6px 0;border-top:1px solid rgba(255,255,255,.06)"><span style="min-width:0">${E(r.name)}${r.race ? ' · race' : ''}</span><span style="color:#8b95a5;white-space:nowrap">${E(r.start.slice(0, 10))} · ${r.km} km${r.watts ? ` · ${r.watts} W` : ''}</span></div>`;
        const a = x => x ? `<a href="${E(x.u)}" target="_blank" rel="noopener" style="font-size:12px;font-weight:700;color:#FB6418;text-decoration:underline;text-underline-offset:2px">${x.t}</a>` : '';
        const lk = rd.links ? [a({ u: rd.links.zwiftpower, t: 'My ZwiftPower profile' }), a({ u: rd.links.zwiftracing, t: 'My ZwiftRacing profile' })].join('<span style="color:#8b95a5"> · </span>') : '';
        const first = rd.hasData && rd.recent[0];
        zwiftParts.push(rd.hasData ? `<div style="margin-top:12px;padding:12px 14px;border-radius:12px;background:rgba(251,100,24,.08);border:1px solid rgba(251,100,24,.22)">
            <div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#FB6418">Latest ride</div>
            <div style="font-size:17px;font-weight:800;line-height:1.25;margin-top:2px">${E(first.name)}</div>
            <div style="display:flex;gap:18px;margin-top:8px">${stat('Date', first.start.slice(0, 10))}${stat('Distance', first.km + ' km')}${first.minutes != null ? stat('Time', first.minutes + ' min') : ''}</div>
          </div>
          <div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:12px">${stat('This week', rd.week.rides + ' rides · ' + rd.week.km + ' km')}${stat('This month', rd.month.rides + ' rides · ' + rd.month.km + ' km')}${stat('Streak (weeks)', (st.weeks ? st.weeks.current : 0) + ' · best ' + (st.weeks ? st.weeks.best : 0))}${stat('Streak (days)', (st.days ? st.days.current : 0) + ' · best ' + (st.days ? st.days.best : 0))}</div>
          <div style="margin-top:10px">${rd.recent.slice(1, 5).map(row).join('')}</div>` : '<div style="font-size:13px;color:#8b95a5;margin-top:10px">Your rides will appear here after your next Zwift ride.</div>');
        zwiftParts.push(`${tr && tr.points && tr.points.length > 1 ? `<div style="font-size:12px;margin-top:8px;color:#8b95a5">Since ${E(String(tr.points[0].at).slice(0, 10))}: ${ch('zftp', 'zFTP')}${ch('zmap', 'zMAP')}${ch('vo2max', 'VO2max')}${ch('racingScore', 'Racing score')}</div>` : ''}
          ${bd && bd.rows.length ? `<div style="font-size:12px;margin-top:8px"><b>Club leaderboard, ${E(bd.month)} (km)</b>${bd.rows.slice(0, 3).map(r => `<div>${r.rank}. ${E(r.name)} · ${r.km} km · ${r.rides} rides</div>`).join('')}</div>` : ''}
          <div style="margin-top:auto;padding-top:10px">${lk ? `<div style="margin-bottom:6px">${lk}</div>` : ''}<label style="font-size:12px"><input type="checkbox" ${rd.board ? 'checked' : ''} onchange="communityBoard(this.checked)"/> Show me on the club monthly leaderboard (name and totals only)</label></div>`);
      }
    } catch (e) { /* ride data is optional */ }
    const zel = document.getElementById('zwift-card');
    if (zel) zel.innerHTML = zwiftParts.length ? `<div class="card" style="padding:16px;margin:0;height:100%;border-left:3px solid #FB6418;display:flex;flex-direction:column">${zwiftParts.join('')}</div>` : '';
    try {
      const so = await api('/api/me/shoutouts');
      if (so.mine.length) parts.push(`<div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin-bottom:4px">💛 Thanks for you</div>${so.mine.map(x => `<div style="font-size:13px;padding:2px 0"><b>${E(x.fromName)}</b>: ${E(x.msg)}</div>`).join('')}`);
      parts.push(`<div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#8b95a5;margin:8px 0 4px">🙌 Thank a clubmate${so.leftToday < 5 ? ` · ${so.leftToday} left today` : ''}</div>
        <input id="so-q" class="inp" aria-label="Find a clubmate" placeholder="Start typing a name…" oninput="communityShoutFind(this.value)" style="margin-bottom:4px"/><div id="so-found" style="margin-bottom:4px"></div>
        <input id="so-msg" class="inp" aria-label="Your thank-you" maxlength="140" placeholder="What are you thanking them for?" style="margin-bottom:4px"/><button type="button" class="btn" style="font-size:12px;padding:4px 12px" onclick="communityShoutSend()">Send thanks</button><div id="so-note" role="status" style="font-size:12px;margin-top:4px"></div>
        ${so.recent.length ? `<div style="margin-top:8px;font-size:12px;color:#8b95a5">Recently: ${so.recent.slice(0, 4).map(x => `${E(x.fromName)} → ${E(x.toName)}`).join(' · ')}</div>` : ''}`);
    } catch (e) { /* the thank-you box is optional */ }
    el.innerHTML = parts.length ? `<div class="card" style="padding:14px 16px;margin-bottom:16px">${parts.join('')}</div>` : '';
  }
  window.communityBoard = async on => { try { await api('/api/me/rides/board', { on }); } catch (e) { alert(e.message); } loadCard(); };
  window.communityZwiftOn = async () => { try { location.href = (await api('/api/me/zwiftlink/start')).url; } catch (e) { alert(e.message); } };
  window.communityZwiftOff = async () => { if (!confirm('Disconnect Zwift from the club app?')) return; try { await api('/api/me/zwiftlink/disconnect', {}); } catch (e) { alert(e.message); } loadCard(); };
  let soTo = '', sot = null;
  window.communityShoutFind = q => { clearTimeout(sot); soTo = ''; sot = setTimeout(async () => { const out = document.getElementById('so-found'); if (!out) return; if (q.trim().length < 2) { out.innerHTML = ''; return; } try { const r = (await api('/api/me/shoutouts/find?q=' + encodeURIComponent(q.trim()))).riders; out.innerHTML = r.map(x => `<button type="button" class="btn" style="font-size:12px;padding:2px 10px;margin:0 4px 4px 0" onclick="communityShoutPick('${E(x.zwid)}','${E(x.name).replace(/'/g, '')}')">${E(x.name)}</button>`).join('') || '<span style="font-size:12px;color:#9ca3af">Nobody found.</span>'; } catch (e) { out.innerHTML = ''; } }, 250); };
  window.communityShoutPick = (z, n) => { soTo = z; document.getElementById('so-q').value = n; document.getElementById('so-found').innerHTML = ''; };
  window.communityShoutSend = async () => {
    const note = document.getElementById('so-note'), msg = val('so-msg'); if (!note) return;
    if (!soTo) { note.textContent = 'Pick a clubmate from the list first.'; return; }
    try { await api('/api/me/shoutouts', { to: soTo, msg }); note.textContent = 'Sent. Lovely.'; soTo = ''; setTimeout(loadCard, 900); } catch (e) { note.textContent = e.message; }
  };
  window.communityRate = async (id, score) => { try { await api('/api/me/ride-feedback', { rideId: id, score }); } catch (e) { alert(e.message); } loadCard(); };
  // ── Race sign-ups: every series on one card, pre-filled, with what is missing flagged ──
  const FIX = { profile: ['My Profile', 'profile'] };
  // "Getting started" (the Duolingo / Notion checklist idea): five small steps for a new rider, hidden when done or dismissed. Pure, so it can be tested.
  function startSteps(d, ls) {
    const goal = k => { const n = parseInt(ls[k], 10); return n > 0; };
    return [
      { id: 'discord', text: 'Link your Discord', done: !!d.profile.discord, tab: 'profile' },
      { id: 'zone', text: 'Set your time zone', done: !!d.profile.zone, tab: 'profile' },
      { id: 'goal', text: 'Pick a weekly or season goal', done: goal('cg:goal:week') || goal('cg:goal:season'), tab: '' },
      { id: 'series', text: 'Sign up for a race series', done: d.series.some(x => x.signedUp), tab: '' },
      { id: 'rides', text: 'Join a social ride', done: !!ls['cg:started:ride'], tab: 'rides' },
    ];
  }
  // After signing up for ZRL: three optional extras (preferred team, happy to captain, a comment). Nothing here is needed to be in.
  const zrlExtras = s => {
    if (s.id !== 'zrl' || !s.signedUp || !s.mine) return '';
    const opts = ['<option value="">No preference</option>'].concat((s.teams || []).map(t => `<option value="${E(t.id)}"${t.id === s.mine.preferred ? ' selected' : ''}>${E(t.name)}</option>`)).join('');
    return `<details style="flex-basis:100%;margin:2px 0 6px"><summary style="cursor:pointer;font-size:12px;color:var(--accent,#22d3ee);font-weight:700">Optional: tell the captains more</summary><div style="display:flex;flex-direction:column;gap:8px;margin-top:8px;font-size:13px">${(s.teams || []).length ? `<label>Team you would like <select id="cg-zrl-pref" style="font-size:13px;padding:4px 6px">${opts}</select></label>` : ''}<label style="display:flex;gap:8px;align-items:center"><input id="cg-zrl-cap" type="checkbox"${s.mine.captain ? ' checked' : ''}> I would be happy to captain a team</label><label>Anything the captains should know<input id="cg-zrl-note" type="text" maxlength="300" value="${E(s.mine.comments)}" style="width:100%;font-size:13px;padding:5px 8px;margin-top:3px"></label><div><button type="button" class="btn" style="font-size:12px;padding:4px 12px" onclick="communityZrlDetails()">Save</button></div></div></details>`;
  };
  window.communityZrlDetails = async () => {
    const pick = document.getElementById('cg-zrl-pref'), body = { captain: !!document.getElementById('cg-zrl-cap').checked, comments: document.getElementById('cg-zrl-note').value };
    if (pick) body.preferred = pick.value;
    try { await api('/api/me/zrl-details', body); } catch (e) { alert(e.message); return; }
    loadSignups();
  };
  async function loadSignups() {
    const el = document.getElementById('signup-card'); if (!el) return;
    if ((window.role || sessionStorage.getItem('role')) !== 'member') { el.innerHTML = ''; return; }
    let d; try { d = await api('/api/me/signups'); } catch (e) { el.innerHTML = ''; return; }
    const warn = d.missing.filter(m => !m.soft).map(m => `<div style="font-size:12px;color:#b45309;margin-top:6px">⚠️ <b>${E(m.label)}</b> · ${E(m.why)}${m.key === 'zone' ? ` <a href="#" style="color:var(--accent,#22d3ee);font-weight:700" onclick="communityTz();return false">Use this device's time zone</a>` : FIX[m.fix] ? ` <a href="#" style="color:var(--accent,#22d3ee);font-weight:700" onclick="showTab('${FIX[m.fix][1]}');return false">Fix in ${FIX[m.fix][0]}</a>` : ''}</div>`).join('');
    const rows = d.series.map(s => `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px solid rgba(255,255,255,0.08)"><div style="flex:1;min-width:160px"><b style="font-size:13px">${E(s.label)}</b> <span style="font-size:12px;color:${s.signedUp ? '#6ee7b7' : '#9ca3af'}">${s.signedUp ? '✅ ' : ''}${s.hoped ? '👋 You said you are interested when you joined. ' : ''}${E(s.note || '')}</span></div>${s.open ? (s.signedUp ? `<button type="button" class="btn-cyan" style="width:auto;font-size:12px;padding:5px 14px" onclick="communitySignup('${s.id}',true)">Withdraw</button>` : `${s.id === 'ladder' ? '<input id="cg-zmap" class="inp" type="number" inputmode="decimal" step="0.01" min="1" max="9.99" placeholder="zMAP w/kg" aria-label="Your zMAP in w/kg" style="width:124px;font-size:12px;padding:5px 8px;margin-right:6px">' : ''}<button type="button" class="btn-cyan" style="width:auto;font-size:12px;padding:5px 14px" onclick="communitySignup('${s.id}',false)">${s.hoped ? 'Confirm' : s.id === 'ladder' || s.id === 'dirt' ? 'Put my name forward' : 'Sign me up'}</button>`) : ''}</div>${zrlExtras(s)}`).join('');
    let ls = {}; try { ls = { 'cg:goal:week': localStorage.getItem('cg:goal:week'), 'cg:goal:season': localStorage.getItem('cg:goal:season'), 'cg:started:ride': localStorage.getItem('cg:started:ride'), 'cg:started:hide': localStorage.getItem('cg:started:hide') }; } catch (e) { /* storage blocked */ }
    const steps = startSteps(d, ls), left = steps.filter(x => !x.done).length;
    const start = left && !ls['cg:started:hide'] ? `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="display:flex;justify-content:space-between;align-items:center"><div style="font-weight:800">🚀 Set up your account · ${steps.length - left} of ${steps.length}</div><button type="button" class="btn" style="font-size:11px;padding:2px 10px" onclick="communityHideStart()">Hide</button></div>${(() => { const n = steps.find(x => !x.done); if (!n) return ''; const act = n.id === 'series' ? 'pickRaces()' : n.tab ? `showTab('${n.tab}');return false` : n.id === 'goal' ? "var g=document.getElementById('goal-card')||document.getElementById('milestones-card');if(g)g.scrollIntoView({behavior:'smooth'})" : ''; return act ? `<button type="button" class="btn-cyan" style="width:auto;padding:9px 16px;margin:10px 0 2px" onclick="${act}">Next: ${E(n.text)} →</button>` : ''; })()}<div role="progressbar" aria-label="Getting started" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${steps.length - left}" style="height:6px;border-radius:3px;background:rgba(255,255,255,0.1);overflow:hidden;margin:8px 0"><div style="height:100%;width:${Math.round((steps.length - left) / steps.length * 100)}%;background:var(--accent,#22d3ee)"></div></div>${steps.map(x => `<div style="font-size:13px;padding:2px 0;color:${x.done ? '#6ee7b7' : '#e5e7eb'}">${x.done ? '✅' : '⬜'} ${x.tab && !x.done ? `<a href="#" style="color:var(--accent,#0e7490);font-weight:700;text-decoration:underline;display:inline-block;padding:4px 0" onclick="showTab('${x.tab}');return false">${E(x.text)}</a>` : E(x.text)}</div>`).join('')}</div>` : '';
    el.innerHTML = start + `<div class="card" style="padding:14px 16px;margin-bottom:16px"><div style="font-weight:800;margin-bottom:2px">🏁 Race sign-ups</div><div style="font-size:12px;color:#8b95a5;margin-bottom:8px">${d.profile.associate ? 'You are an Associate, so you can sign up for every series now. ' : ''}One tap per series. Your details (${E(d.profile.name)}, ${E(d.profile.zwid)}${d.profile.cat ? ', category ' + E(d.profile.cat) : ''}${d.profile.zone ? ', ' + E(d.profile.zone) : ''}) are filled in for you.</div>${rows}${warn ? `<div style="margin-top:8px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.08);font-size:12px;font-weight:700">Two quick things to finish, any time:</div>${warn}` : ''}</div>`;
  }
  window.communityHideStart = () => { try { localStorage.setItem('cg:started:hide', '1'); } catch (e) { /* hidden for this visit */ } loadSignups(); };
  const deviceZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; } };
  window.pickRaces = () => { const b = [...document.querySelectorAll('#main-nav .navbtn')].find(x => /Home/.test(x.textContent)); if (typeof showTab === 'function') showTab('dashboard', b); setTimeout(() => { const c = document.getElementById('signup-card'); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 350); };
  window.communityTz = async () => { const z = deviceZone(); if (!z) { alert('Your device did not tell us its time zone. Set it in My Profile.'); return; } try { await api('/api/me/tz', { zone: z }); } catch (e) { alert(e.message); } loadSignups(); };
  window.communitySignup = async (series, out) => {
    // Instant feedback: lock the tapped button straight away so a second tap cannot double-submit.
    const tapped = window.event && window.event.target && window.event.target.closest ? window.event.target.closest('button') : null;
    if (tapped) { if (tapped.dataset.busy) return; tapped.dataset.busy = '1'; tapped.dataset.was = tapped.textContent; tapped.disabled = true; tapped.textContent = out ? 'Updating…' : 'Signing you up…'; }
    try { await signupInner(series, out); } finally { if (tapped && tapped.isConnected) { tapped.disabled = false; tapped.textContent = tapped.dataset.was; delete tapped.dataset.busy; } }
  };
  const signupInner = async (series, out) => {
    let zmap;
    if (series === 'ladder' && !out) {
      const box = document.getElementById('cg-zmap'); zmap = Number(box && box.value);
      if (!(zmap > 0 && zmap < 10)) { if (box) box.focus(); alert('Type your zMAP in w/kg first (for example 4.26). Find it on zwift.com, your profile, Power tab. Ladder teams are picked inside a 1.20 w/kg zMAP spread, so captains need it.'); return; }
    }
    try { await api('/api/me/signups', { series, out, zmap }); }
    catch (e) {
      if (series === 'zrl' && /time zone/.test(e.message)) {
        // Use the device's time zone: it fills the ZRL region in, and the rider is not asked anything.
        try { const z = deviceZone(); if (!z) throw new Error('no zone'); await api('/api/me/tz', { zone: z }); await api('/api/me/signups', { series }); }
        catch (e2) {
          const r = prompt('Which ZRL time zone(s) can you race in? Type eu, am and/or ap (Europe, Americas, Asia-Pacific), separated by commas:', 'eu');
          if (r) { try { await api('/api/me/signups', { series, regions: r.toLowerCase().split(/[\s,]+/).filter(x => ['eu', 'am', 'ap'].includes(x)) }); } catch (e3) { alert(e3.message); } }
        }
      } else alert(e.message);
    }
    loadSignups();
  };
  // A moderator limited to some areas only sees the staff tools of those areas.
  const NAV = { 'nav-comms': 'comms', 'nav-mail': 'comms', 'nav-studio': 'comms', 'nav-fair': 'fairplay', 'nav-inv': 'fairplay', 'nav-control': '*', 'nav-aidesk': '', 'nav-clubstats': '', 'nav-admin-btn': '' };
  async function limitNav() {
    if ((window.role || sessionStorage.getItem('role')) !== 'mod') return;
    let a; try { a = (await api('/api/staff/my-areas')).areas; } catch (e) { return; }
    if (!a) return;
    Object.entries(NAV).forEach(([id, area]) => { const b = document.getElementById(id); if (b && !(area === '*' || (area && a.includes(area)))) b.style.display = 'none'; });
  }
  window.Community = { load: loadCard, startSteps };
  setTimeout(loadSignups, 1800); setTimeout(loadSignups, 8000); setTimeout(loadCard, 2000); setTimeout(loadCard, 8000); setTimeout(limitNav, 2500); setTimeout(limitNav, 9000);
})();
