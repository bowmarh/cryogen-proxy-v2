'use strict';
// Events page: special events (stage-race entries, charity rides…). Members answer In / Maybe / Not this time.
// Staff add one by pasting the announcement (the AI fills the form in), see who answered, and get an AI-written reminder to read, change and post.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => { const h = { 'Content-Type': 'application/json' }, t = sessionStorage.getItem('token'); if (t) h.Authorization = 'Bearer ' + t; return h; };
  async function call(path, body) {
    const r = await fetch(path, body === undefined ? { headers: hdr() } : { method: 'POST', headers: hdr(), body: JSON.stringify(body) }), j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.'); return j;
  }
  let st = null, msg = '', edit = null, who = null, writing = null, kit = null, dup = null;
  const root = () => document.getElementById('cevents-root');
  const fmt = d => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
  const when = e => e.start ? (e.end && e.end !== e.start ? `${fmt(e.start)} – ${fmt(e.end)}` : fmt(e.start)) : 'Date to be confirmed';
  const lab = { in: 'I\'m in', maybe: 'Maybe', out: 'Not this time' }, col = { in: '#6ee7b7', maybe: '#fcd34d', out: '#9ca3af' };
  const say = t => { msg = t; draw(); };
  const note = t => `<div role="status" style="font-size:12px;margin:0 0 10px;color:#fcd34d">${E(t)}</div>`;

  function card(e) {
    const m = e.mine, staff = st.canManage;
    let h = `<div class="card" style="padding:16px;margin-bottom:12px" data-cev="${E(e.id)}"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap"><div><b style="font-size:16px">${E(e.title)}</b>${e.status === 'draft' ? ' <span style="font-size:11px;color:#fcd34d">DRAFT – only staff see this</span>' : ''}${e.status === 'closed' ? ' <span style="font-size:11px;color:#9ca3af">CLOSED</span>' : ''}${e.practice ? ' <span style="font-size:11px;color:#34d399">🎓 PRACTICE RACE</span>' : ''}<div style="font-size:12px;color:#9ca3af;margin-top:2px">${E(when(e))}${e.audience ? ' · ' + E(e.audience) : ''}${e.deadline ? ' · answer by ' + E(fmt(e.deadline)) : ''}</div></div><div style="font-size:12px;color:#9ca3af;text-align:right">${e.counts.in} in · ${e.counts.maybe} maybe${e.capacity ? ` · ${e.capacity} places` : ''}</div></div>`;
    if (e.summary) h += `<p style="font-size:13px;margin:10px 0 0">${E(e.summary)}</p>`;
    if (e.details) h += `<details style="margin-top:8px"><summary style="cursor:pointer;font-size:12px;color:#9ca3af">More details</summary><div style="font-size:13px;white-space:pre-wrap;margin-top:6px">${E(e.details)}</div></details>`;
    if (e.links.length) h += `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">${e.links.map(l => `<a href="${E(l.url)}" target="_blank" rel="noopener noreferrer" class="btn-ghost" style="width:auto;padding:6px 12px;font-size:12px">${E(l.label)} ↗</a>`).join('')}</div>`;
    if (e.status !== 'draft') {
      if (e.open) {
        h += `<div style="margin-top:12px;display:flex;gap:6px;flex-wrap:wrap;align-items:center">${['in', 'maybe', 'out'].map(s => `<button class="${m && m.status === s ? 'btn-cyan' : 'btn-ghost'}" style="width:auto;padding:7px 14px" data-cev-ans="${s}" aria-pressed="${!!(m && m.status === s)}">${lab[s]}</button>`).join('')}</div>`;
        h += `<div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">${e.extraQuestion ? `<input class="inp" data-cev-team maxlength="80" placeholder="${E(e.extraQuestion)}" value="${E(m ? m.team : '')}" style="max-width:260px" aria-label="${E(e.extraQuestion)}">` : ''}<input class="inp" data-cev-note maxlength="200" placeholder="Anything we should know? (optional)" value="${E(m ? m.note : '')}" style="max-width:320px" aria-label="Note"></div>`;
      } else h += `<div style="margin-top:10px;font-size:12px;color:#9ca3af">Sign-ups are closed.${m ? ` You said <b style="color:${col[m.status]}">${E(lab[m.status])}</b>.` : ''}</div>`;
      if (m) h += `<div style="margin-top:6px;font-size:12px;color:${col[m.status]}">Your answer: <b>${E(lab[m.status])}</b></div>`;
    }
    if (staff && e.share) h += `<div style="margin-top:10px;font-size:12px;color:#9ca3af">Share link: <a href="${E(e.share)}" target="_blank" rel="noopener noreferrer">${E(e.share)}</a> <button class="btn-ghost" style="width:auto;padding:2px 10px;font-size:11px" data-cev-copy="${E(e.share)}">Copy</button></div>`;
    if (staff) h += `<div style="margin-top:12px;padding-top:10px;border-top:1px solid rgba(255,255,255,.08);display:flex;gap:6px;flex-wrap:wrap"><button class="btn-ghost" style="width:auto;padding:6px 12px;font-size:12px" data-cev-who>Who answered</button><button class="btn-ghost" style="width:auto;padding:6px 12px;font-size:12px" data-cev-dup>⧉ Duplicate / series</button><button class="btn-ghost" style="width:auto;padding:6px 12px;font-size:12px" data-cev-kit>Share kit</button><button class="btn-ghost" style="width:auto;padding:6px 12px;font-size:12px" data-cev-write>Write a message</button><button class="btn-ghost" style="width:auto;padding:6px 12px;font-size:12px" data-cev-edit>Edit</button>${e.status === 'draft' ? '<button class="btn-cyan" style="width:auto;padding:6px 12px;font-size:12px" data-cev-pub>Open sign-ups</button>' : e.status === 'open' ? '<button class="btn-ghost" style="width:auto;padding:6px 12px;font-size:12px" data-cev-close>Close sign-ups</button>' : '<button class="btn-ghost" style="width:auto;padding:6px 12px;font-size:12px" data-cev-pub>Re-open</button>'}</div>`;
    if (dup && dup.id === e.id) h += dupHtml();
    if (who && who.event.id === e.id) h += whoHtml();
    if (kit && kit.id === e.id) h += kitHtml();
    if (writing && writing.id === e.id) h += writeHtml();
    return h + '</div>';
  }
  function dupHtml() {
    const d = dup, f = (id, l, v, ex = '') => `<div><label class="lbl" for="${id}">${l}</label><input class="inp" id="${id}" value="${E(v)}" ${ex}></div>`;
    return `<div class="card" style="padding:14px;margin-top:12px;background:rgba(34,211,238,.06)"><b>⧉ Duplicate or make a series</b><div style="font-size:12px;color:#9ca3af;margin:4px 0 8px">Makes copies of this event as <b>drafts</b> (no answers copied). Nothing is public until you open sign-ups on each one.</div>
<div style="display:flex;gap:10px;flex-wrap:wrap">${f('dp-n', 'How many copies (1 to 12)', d.copies, 'type="number" min="1" max="12"')}${f('dp-first', 'First copy starts (optional)', d.first, 'type="date"')}${f('dp-every', 'Repeat every … days', d.every, 'type="number" min="1" max="365"')}</div>
${st.ai ? `<label class="lbl" for="dp-ai">Let the AI customise each copy (optional)</label><textarea class="inp" id="dp-ai" rows="2" maxlength="300" style="width:100%" placeholder="e.g. Round 1 hilly, round 2 flat, round 3 a team time trial">${E(d.instruction)}</textarea>` : ''}
${d.note ? note(d.note) : ''}<div style="margin-top:10px;display:flex;gap:8px"><button class="btn-cyan" style="width:auto;padding:8px 16px" id="dp-go"${d.busy ? ' disabled' : ''}>${d.busy ? 'Making…' : 'Make the copies'}</button><button class="btn-ghost" style="width:auto;padding:8px 16px" id="dp-cancel">Cancel</button></div></div>`;
  }
  const CH = { discord: 'Discord', whatsapp: 'WhatsApp', facebook: 'Facebook', email: 'Email' };
  function kitHtml() {
    const k = kit, b = 'class="btn-ghost" style="width:auto;padding:3px 10px;font-size:11px"';
    const rows = (k.stats && k.stats.rows || []).map(r => `<tr><td style="padding:2px 8px">${E(CH[r.src] || (r.src === 'qr' ? 'QR code' : r.src === 'site' ? 'In the app' : 'Other / direct'))}</td><td style="padding:2px 8px">${r.views} opened</td><td style="padding:2px 8px">${r.answers} in or maybe</td></tr>`).join('');
    return `<div style="margin-top:10px;padding:10px;border:1px solid rgba(255,255,255,.1);border-radius:8px;font-size:12px"><b>Share kit</b> <span style="color:#9ca3af">· each channel has its own link, so you can see what works</span>
      ${Object.keys(CH).map(c => `<div style="margin-top:8px"><b>${CH[c]}</b> <button ${b} data-cev-copy="${E(k.texts[c])}">Copy message</button> <button ${b} data-cev-copy="${E(k.links[c])}">Copy link</button><div style="white-space:pre-wrap;color:#9ca3af;margin-top:3px">${E(k.texts[c])}</div></div>`).join('')}
      <div style="margin-top:10px"><b>QR code</b> (for posters and screens) <button ${b} data-cev-copy="${E(k.links.qr)}">Copy link</button><div style="background:#fff;display:inline-block;padding:6px;margin-top:4px;border-radius:6px;line-height:0">${k.qr}</div></div>
      <div style="margin-top:10px"><b>How it is going</b>${rows ? `<table style="margin-top:4px;border-collapse:collapse">${rows}</table>` : '<div style="color:#9ca3af">Nothing yet. Share the links above.</div>'}</div>
      ${k.interested ? `<div style="margin-top:10px">${k.interested} member${k.interested === 1 ? '' : 's'} said they were in but are not on the real sign-up list yet. <button ${b} data-cev-tell>Sign-ups are open: tell them</button></div>` : ''}
      <div style="margin-top:10px">${k.waiting != null ? `${k.waiting} member${k.waiting === 1 ? ' has' : 's have'} not answered. <button ${b} data-cev-nudge>Nudge them (personal message with a one-tap link)</button>` : ''}</div></div>`;
  }
  function whoHtml() {
    const w = who; let h = `<div style="margin-top:10px;font-size:13px"><b>${w.counts.in} in, ${w.counts.maybe} maybe</b> ${w.signups.length} answers`;
    h += `<table style="width:100%;font-size:12px;margin-top:6px;border-collapse:collapse">${w.signups.map(a => `<tr><td style="padding:3px 6px">${E(a.name)}${a.guest ? ` <span style="color:#9ca3af">(guest · ${E(a.email || '')})</span>` : ''}</td><td style="color:${col[a.status]};padding:3px 6px">${E(lab[a.status])}</td><td style="padding:3px 6px;color:#9ca3af">${E([a.team, a.note].filter(Boolean).join(' · '))}</td><td><button class="btn-ghost" style="width:auto;padding:2px 8px;font-size:11px" data-cev-rm="${E(a.key || a.zwid)}" aria-label="Remove ${E(a.name)}'s answer">✕</button></td></tr>`).join('') || '<tr><td style="color:#9ca3af">Nobody has answered yet.</td></tr>'}</table></div>`;
    return h;
  }
  function writeHtml() {
    const w = writing;
    return `<div style="margin-top:10px"><div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">${[['announce', 'Announcement'], ['last_call', 'LAST CALL'], ['thanks', 'Thank you']].map(([k, t]) => `<button class="${w.kind === k ? 'btn-cyan' : 'btn-ghost'}" style="width:auto;padding:5px 12px;font-size:12px" data-cev-kind="${k}">${t}</button>`).join('')}<button class="btn-ghost" style="width:auto;padding:5px 12px;font-size:12px" data-cev-gen ${w.busy ? 'disabled' : ''}>${w.busy ? 'Writing…' : '✨ Write it for me'}</button></div><textarea class="inp" id="cev-text" rows="8" maxlength="1900" style="width:100%" placeholder="${st.ai ? 'Press "Write it for me", then read and change it.' : 'Write your message here.'}">${E(w.text)}</textarea><div style="margin-top:6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><button class="btn-cyan" style="width:auto;padding:7px 14px" data-cev-post>Post to Discord</button><span style="font-size:12px;color:#9ca3af">Nothing is posted until you press this. No one is pinged.</span></div></div>`;
  }
  function form() {
    const f = edit, v = k => E(f[k] || '');
    const inp = (k, l, t = 'text', ex = '') => `<label class="lbl" for="cf-${k}">${l}</label><input class="inp" id="cf-${k}" type="${t}" value="${v(k)}" ${ex}>`;
    return `<div class="card" style="padding:16px;margin-bottom:14px"><b>${f.id ? 'Edit event' : 'New event'}</b>
${st.ai && !f.id ? `<label class="lbl" for="cf-paste">Paste the announcement and let the AI fill this in</label><textarea class="inp" id="cf-paste" rows="5" maxlength="6000" style="width:100%" placeholder="Paste the Discord message here…"></textarea><button class="btn-ghost" style="width:auto;padding:6px 14px;margin:6px 0 10px" id="cf-ai" ${f.busy ? 'disabled' : ''}>${f.busy ? 'Reading…' : '✨ Fill in from this'}</button>` : ''}
${f.note ? note(f.note) : ''}${inp('title', 'Name of the event', 'text', 'maxlength="120"')}${inp('summary', 'One-line summary', 'text', 'maxlength="400"')}
<label class="lbl" for="cf-details">Details</label><textarea class="inp" id="cf-details" rows="5" maxlength="4000" style="width:100%">${v('details')}</textarea>
<div style="display:flex;gap:10px;flex-wrap:wrap"><div>${inp('start', 'Starts', 'date')}</div><div>${inp('end', 'Ends', 'date')}</div><div>${inp('deadline', 'Answer by', 'date')}</div></div>
${inp('audience', 'Who is it for? (optional)', 'text', 'maxlength="60"')}${inp('extraQuestion', 'Ask each person something (e.g. "Which team are you on?") – optional', 'text', 'maxlength="120"')}${inp('capacity', 'Places (0 = no limit)', 'number', 'min="0" max="500"')}
<label style="display:flex;gap:8px;align-items:center;font-size:13px;margin-top:10px"><input type="checkbox" id="cf-practice"${f.practice ? ' checked' : ''} style="width:auto"> Practice race: a friendly, no-pressure club race with a mentor. It counts towards a rider's Race Ready path.</label>
<label style="display:flex;gap:8px;align-items:center;font-size:13px;margin-top:10px"><input type="checkbox" id="cf-autoLastCall"${f.autoLastCall ? ' checked' : ''} style="width:auto"> Post one automatic LAST CALL in Discord 2 days before the answer-by date</label>
<label class="lbl" for="cf-links">Links, one per line (name | https://…)</label><textarea class="inp" id="cf-links" rows="3" style="width:100%">${E((f.links || []).map(l => `${l.label} | ${l.url}`).join('\n'))}</textarea>
<div style="margin-top:10px;display:flex;gap:8px"><button class="btn-cyan" style="width:auto;padding:8px 16px" id="cf-save">Save</button><button class="btn-ghost" style="width:auto;padding:8px 16px" id="cf-cancel">Cancel</button>${f.id ? '<button class="btn-ghost" style="width:auto;padding:8px 16px;margin-left:auto" id="cf-del">Delete</button>' : ''}</div></div>`;
  }
  function draw() {
    const el = root(); if (!el) return;
    if (!st) { el.innerHTML = ''; return; }
    let h = `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px"><h3 style="font-size:16px;font-weight:900">Special events</h3>${st.canManage ? '<button class="btn-cyan" style="width:auto;padding:7px 14px" id="cev-new">+ New event</button>' : ''}</div>`;
    if (msg) h += `<div role="status" style="font-size:12px;margin-bottom:8px;color:#6ee7b7">${E(msg)}</div>`;
    if (edit) h += form();
    h += st.events.length ? st.events.map(card).join('') : `<div class="card" style="padding:14px;font-size:13px;color:#8b95a5">No special events right now.${st.canManage ? ' Press “New event” to add one.' : ''}</div>`;
    if (st.canManage && st.series && st.series.length) h += `<details style="margin-top:6px"><summary style="cursor:pointer;font-size:13px;color:#9ca3af">Share links for the regular series (ZRL, TTT, DIRT, Ladder, WTRL)</summary>${st.series.map(x => `<div style="font-size:12px;margin:6px 0"><b>${E(x.title)}</b> · ${x.counts.in} interested${x.counts.guests ? ` (${x.counts.guests} not yet members)` : ''}<br><a href="${E(x.share)}" target="_blank" rel="noopener noreferrer">${E(x.share)}</a> <button class="btn-ghost" style="width:auto;padding:2px 10px;font-size:11px" data-cev-copy="${E(x.share)}">Copy</button> <button class="btn-ghost" style="width:auto;padding:2px 10px;font-size:11px" data-cev-who-series="${E(x.id)}">Who</button> <button class="btn-ghost" style="width:auto;padding:2px 10px;font-size:11px" data-cev-kit-series="${E(x.id)}">Share kit</button>${kit && kit.id === x.id ? kitHtml() : ''}</div>`).join('')}${who && who.event && st.series.some(x => x.id === who.event.id) ? whoHtml() : ''}</details>`;
    const keep = document.activeElement && document.activeElement.id === 'cev-text' ? document.getElementById('cev-text').value : null;
    el.innerHTML = h; if (keep != null && writing) writing.text = keep;
  }
  const readForm = () => {
    const g = k => (document.getElementById('cf-' + k) || {}).value || '';
    return { id: edit.id, status: edit.status, title: g('title'), summary: g('summary'), details: g('details'), start: g('start'), end: g('end'), deadline: g('deadline'), audience: g('audience'), extraQuestion: g('extraQuestion'), capacity: g('capacity'), practice: !!(document.getElementById('cf-practice') || {}).checked, autoLastCall: !!(document.getElementById('cf-autoLastCall') || {}).checked,
      links: g('links').split('\n').map(l => { const [a, ...b] = l.split('|'); return b.length ? { label: a.trim(), url: b.join('|').trim() } : { label: 'Link', url: a.trim() }; }).filter(l => l.url) };
  };
  async function load() { try { st = await call('/api/cevents'); } catch (e) { st = null; } draw(); }
  const ev = id => st.events.find(e => e.id === id);
  async function click(t) {
    const c = t.closest('[data-cev]'), id = c && c.dataset.cev;
    try {
      if (t.id === 'cev-new') { edit = { status: 'draft' }; return draw(); }
      if (t.id === 'cf-cancel') { edit = null; return draw(); }
      if ('cevDup' in t.dataset) { dup = dup && dup.id === id ? null : { id, copies: 3, first: '', every: 7, instruction: '' }; return draw(); }
      if (t.id === 'dp-cancel') { dup = null; return draw(); }
      if (t.id === 'dp-go') {
        const g = k => (document.getElementById(k) || {}).value || '';
        dup = { ...dup, copies: g('dp-n') || 3, first: g('dp-first'), every: g('dp-every') || 7, instruction: g('dp-ai'), busy: true }; draw();
        try { const r = await call('/api/cevents/duplicate', { id: dup.id, copies: Number(dup.copies), firstStart: dup.first, everyDays: Number(dup.every), instruction: dup.instruction }); dup = null; msg = `Made ${r.events.length} draft cop${r.events.length === 1 ? 'y' : 'ies'}${r.ai ? ' (customised by the AI)' : ''}. Read each one, then open sign-ups.${r.note ? ' ' + r.note : ''}`; return load(); }
        catch (e) { dup = { ...dup, busy: false, note: e.message }; return draw(); }
      }
      if (t.id === 'cf-ai') {
        const text = document.getElementById('cf-paste').value; edit = { ...readForm(), busy: true }; draw();
        try { const r = await call('/api/cevents/ai-draft', { text }); edit = { ...r.draft, status: 'draft', note: r.note || 'Read it through and fix anything wrong before you save.' }; } catch (e) { edit = { ...edit, busy: false, note: e.message }; } return draw();
      }
      if (t.id === 'cf-save') { const r = await call('/api/cevents/save', readForm()); edit = null; msg = 'Saved.'; return load(); }
      if (t.id === 'cf-del') { if (!confirm('Delete this event and everyone\'s answers?')) return; await call('/api/cevents/delete', { id: edit.id }); edit = null; msg = 'Deleted.'; return load(); }
      if (t.dataset.cevCopy) { try { await navigator.clipboard.writeText(t.dataset.cevCopy); msg = 'Link copied.'; } catch (e) { msg = 'Copy it from the line above.'; } return draw(); }
      if (t.dataset.cevKitSeries || 'cevKit' in t.dataset) {
        const kid = t.dataset.cevKitSeries || id; if (kit && kit.id === kid) { kit = null; return draw(); }
        const [k, stt, w, i] = await Promise.all([call('/api/cevents/kit?id=' + encodeURIComponent(kid)), call('/api/cevents/stats?id=' + encodeURIComponent(kid)), call('/api/cevents/nudge', { id: kid, preview: true }).catch(() => null), (st.series || []).some(x => x.id === kid) ? call('/api/cevents/nudge', { id: kid, preview: true, audience: 'interested' }).catch(() => null) : null]);
        kit = { ...k, stats: stt, waiting: w ? w.waiting : null, interested: i ? i.waiting : null }; return draw();
      }
      if ('cevTell' in t.dataset) {
        if (!confirm(`Tell the ${kit.interested} member${kit.interested === 1 ? '' : 's'} who said they were in that sign-ups are open? Each gets a personal message with a one-tap link.`)) return;
        const r = await call('/api/cevents/nudge', { id: kit.id, audience: 'interested' }); msg = `Told ${r.sent} member${r.sent === 1 ? '' : 's'}${r.waiting ? `, ${r.waiting} more waiting (press again later)` : ''}.`; kit.interested = r.waiting; return draw();
      }
      if ('cevNudge' in t.dataset) {
        if (!confirm(`Send a personal message to the ${kit.waiting} members who have not answered? Each gets one, with their own one-tap link.`)) return;
        const r = await call('/api/cevents/nudge', { id: kit.id }); msg = `Sent to ${r.sent} member${r.sent === 1 ? '' : 's'}${r.waiting ? `, ${r.waiting} more waiting (press again later)` : ''}.`; kit.waiting = r.waiting; return draw();
      }
      if (t.dataset.cevWhoSeries) { who = await call('/api/cevents/who?id=' + encodeURIComponent(t.dataset.cevWhoSeries)); return draw(); }
      if (t.dataset.cevRm && !id) { await call('/api/cevents/remove-answer', { id: who.event.id, key: t.dataset.cevRm }); who = await call('/api/cevents/who?id=' + encodeURIComponent(who.event.id)); return draw(); }
      if (!id) return;
      if (t.dataset.cevAns) {
        const note = c.querySelector('[data-cev-note]'), team = c.querySelector('[data-cev-team]');
        await call('/api/cevents/signup', { id, status: t.dataset.cevAns, note: note ? note.value : '', team: team ? team.value : '' }); msg = 'Thanks, your answer is saved.'; return load();
      }
      if ('cevEdit' in t.dataset) { const e = ev(id); edit = { ...e }; return draw(); }
      if ('cevPub' in t.dataset) { const e = ev(id); await call('/api/cevents/save', { ...e, status: 'open' }); msg = 'Sign-ups are open.'; return load(); }
      if ('cevClose' in t.dataset) { const e = ev(id); await call('/api/cevents/save', { ...e, status: 'closed' }); msg = 'Sign-ups closed.'; return load(); }
      if ('cevWho' in t.dataset) { who = who && who.event.id === id ? null : await call('/api/cevents/who?id=' + encodeURIComponent(id)); return draw(); }
      if (t.dataset.cevRm) { await call('/api/cevents/remove-answer', { id, key: t.dataset.cevRm }); who = await call('/api/cevents/who?id=' + encodeURIComponent(id)); return draw(); }
      if ('cevWrite' in t.dataset) { writing = writing && writing.id === id ? null : { id, kind: 'announce', text: '' }; return draw(); }
      if (t.dataset.cevKind) { writing.kind = t.dataset.cevKind; return draw(); }
      if ('cevGen' in t.dataset) { writing.busy = true; draw(); try { writing.text = (await call('/api/cevents/ai-message', { id, kind: writing.kind })).text; } catch (e) { msg = e.message; } writing.busy = false; return draw(); }
      if ('cevPost' in t.dataset) {
        const text = (document.getElementById('cev-text') || {}).value || ''; if (!confirm('Post this to the club Discord now?')) return;
        const r = await call('/api/cevents/post', { id, text }); msg = r.posted ? 'Posted to Discord.' : 'Discord did not take it. Check the Discord webhook setting.'; writing = null; return draw();
      }
    } catch (e) { msg = e.message; draw(); }
  }
  document.addEventListener('click', e => { const r = root(); if (r && r.contains(e.target)) { const b = e.target.closest('button'); if (b) click(b); } });
  window.CEvents = { load };
})();
