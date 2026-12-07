'use strict';
// Cadence Club: the AI coach, on its own page. A yes is asked for once; the conversation lives in this page only (the last few turns are sent with
// each question) and a FIT file of the rider's own ride is read here in the browser and explained, never stored. The coach itself is the club's
// coach; this page asks it as Cadence, so allowances are decided by Cadence supporter status. Sign-in is the cryogen.team account, as on the club
// home page; the token lives in this tab only.
(function () {
  // Coming back from Stripe (?supporter=thanks or =cancelled): say so once, in plain words, then tidy the address.
  try {
    const q = new URLSearchParams(location.search), v = q.get('supporter');
    if (v === 'thanks' || v === 'cancelled') { sessionStorage.setItem('cg:cadence:supporter:note', v); q.delete('supporter'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash); }
  } catch (e) { /* the page still works without the note */ }
  function supporterNote() {
    let v = ''; try { v = sessionStorage.getItem('cg:cadence:supporter:note') || ''; } catch (e) { return true; }
    if (!v) return true;
    try { sessionStorage.removeItem('cg:cadence:supporter:note'); } catch (e) { /* shown anyway */ }
    const b = document.createElement('div'); b.setAttribute('role', 'status');
    b.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:9996;max-width:92vw;padding:10px 14px;border-radius:10px;font-size:13px;box-shadow:0 6px 24px rgba(0,0,0,.4);background:' + (v === 'thanks' ? '#365314' : '#1f2937') + ';color:#fff;border:1px solid rgba(255,255,255,.2)';
    b.innerHTML = (v === 'thanks' ? '⭐ <b>Thank you for supporting Cadence Club!</b> Your star and bigger coach allowance can take a minute to appear.' : 'No payment was taken. You can become a Cadence supporter any time from this page.') + ' <button type="button" style="margin-left:8px;background:transparent;border:1px solid rgba(255,255,255,.4);color:#fff;border-radius:6px;cursor:pointer;padding:1px 8px">OK</button>';
    b.querySelector('button').onclick = () => b.remove(); document.body.appendChild(b); setTimeout(() => b.remove(), 15000); return true;
  }
  supporterNote();
  let st = null, chat = [], busy = false, ride = null, mode = 'coach', rideMode = 'training', plan = null;
  const E = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const root = () => document.getElementById('coach-content');
  const btn = 'padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.18);border-radius:6px;cursor:pointer';
  const tttHeaders = () => { const t = sessionStorage.getItem('token'); return t ? { Authorization: 'Bearer ' + t } : {}; };
  const hdr = () => ({ ...tttHeaders(), 'Content-Type': 'application/json' });
  async function api(path, body) {
    const r = await fetch(path, body === undefined ? { headers: tttHeaders() } : { method: 'POST', headers: hdr(), body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); return d;
  }
  // The coach writes plain text with short lists: shown safely, bullets as bullets.
  function pretty(t) {
    return E(t).split(/\n{2,}/).map(par => { const lines = par.split('\n'); return lines.every(l => /^\s*[-•*]\s+/.test(l)) ? `<ul style="margin:4px 0 4px 18px">${lines.map(l => `<li>${l.replace(/^\s*[-•*]\s+/, '')}</li>`).join('')}</ul>` : `<p style="margin:4px 0">${lines.join('<br>')}</p>`; }).join('');
  }
  // Sign-in lives on the club home page: the rider signs in there, then comes back here.
  function signInCard() {
    return `<div class="card" style="padding:20px 22px"><h2 style="font-size:18px;font-weight:900;margin-bottom:6px">Sign in to open your coach</h2><p style="font-size:13px;color:#d1d5db">The Cadence coach is for Cadence Club riders. Sign in with your cryogen.team account, then come back to this page.</p><p style="margin-top:14px"><a id="cadence-signin" class="btn-cyan" href="https://cryogen.team/club-login" style="display:inline-block;width:auto;padding:10px 20px;text-decoration:none">Sign in with your cryogen.team account</a></p></div>`;
  }
  async function wireSignIn() {
    const a = document.getElementById('cadence-signin'); if (!a) return;
    try { const d = await api('/api/auth/status'); if (d.url) a.href = d.url; } catch (e) { /* the fallback link stays */ }
  }
  async function open() {
    const el = root(); if (!el) return;
    if (!sessionStorage.getItem('token')) { el.innerHTML = signInCard(); wireSignIn(); return; }
    try { st = await api('/api/cadence/status'); try { plan = await api('/api/plan'); } catch (x) { plan = null; } }
    catch (e) {
      if (/401|Sign in/.test(e.message)) { el.innerHTML = signInCard(); wireSignIn(); return; }
      el.innerHTML = `<div class="card" style="padding:20px;color:#f87171">${E(e.message)}</div>`; return;
    }
    render();
  }
  function render() {
    const el = root(); if (!el || !st) return;
    const head = `<h2 style="font-size:20px;font-weight:900;margin-bottom:4px">🚴 Cadence Coach</h2><p style="font-size:13px;color:#8b95a5;margin-bottom:12px">Training, tactics and pacing from your own numbers.</p>`;
    if (!st.enabled) { el.innerHTML = head + 'Not switched on yet.'; return; }
    if (!st.consent) {
      el.innerHTML = head + `<div class="card" style="padding:16px 18px"><b>Before you start</b><div style="font-size:13px;color:#d1d5db;margin-top:6px">To coach you, the coach reads your numbers from the Cadence roster: your category, FTP, best power per kilo, vELO and the events in your week. It is an AI (Claude, by Anthropic), so these numbers are sent to Anthropic to write the answer.</div>
        <ul style="margin:8px 0 8px 18px;font-size:13px;color:#d1d5db"><li>It never gets your name, your weight or your contact details.</li><li>Your questions are not saved by the club. Only a count of how many you asked today is.</li><li>It is a coach, not a doctor. For pain, dizziness or anything medical, see a professional.</li><li>You can take your yes back at any time.</li></ul>
        <button type="button" class="btn-cyan" style="width:auto;padding:9px 20px;font-size:14px" onclick="coachConsent(true)">Yes, coach me</button></div>`; return;
    }
    const msgs = chat.map(m => `<div style="display:flex;justify-content:${m.role === 'user' ? 'flex-end' : 'flex-start'};margin:6px 0"><div style="max-width:90%;padding:8px 12px;border-radius:12px;font-size:13px;background:${m.role === 'user' ? 'rgba(var(--accent-rgb),.18)' : 'rgba(255,255,255,.06)'}">${m.role === 'user' ? E(m.content) : pretty(m.content)}</div></div>`).join('');
    const chips = (mode === 'club' ? ['Who is racing this week?', 'How are our teams doing?', 'What is on this weekend?', 'Where do I ride next?'] : ['Plan my week', 'How can I climb better?', 'Tactics for my next race', 'What should I eat before a race?']).map(q => `<button type="button" style="${btn}" onclick="coachAsk('${E(q)}')">${E(q)}</button>`).join(' ');
    const rd = ride ? `<div class="card" style="padding:14px 16px;margin-top:12px"><b>Your ride</b><div style="display:flex;gap:14px;flex-wrap:wrap;margin:8px 0;font-size:13px">${[['Time', ride.minutes + ' min'], ['Average', ride.avgPower + ' W'], ['NP', (ride.normalizedPower || '–') + ' W'], ['Variability', ride.variabilityIndex || '–'], ['20 min best', (ride.bestWatts['1200s'] || '–') + ' W'], ['Heart rate', ride.heartRate.avg ? ride.heartRate.avg + ' bpm' : 'none'], ['Drift', ride.heartRate.decouplingPercent == null ? '–' : ride.heartRate.decouplingPercent + '%']].map(([l, v]) => `<div class="lbl" style="margin:0">${l}<div><b>${E(v)}</b></div></div>`).join('')}</div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:6px"><select id="coach-ridemode" class="inp" style="padding:6px 8px;font-size:13px" onchange="coachRideMode(this.value)"><option value="training" ${rideMode === 'training' ? 'selected' : ''}>Training ride</option><option value="debrief" ${rideMode === 'debrief' ? 'selected' : ''}>Race debrief</option></select><input type="file" id="coach-fit" accept=".fit,.FIT" style="display:none" onchange="coachRide(this)"/><button type="button" style="${btn}" onclick="document.getElementById('coach-fit').click()">Upload a FIT file</button></div>
      <div style="font-size:12px;color:#8b95a5;margin-top:6px">The file is read here in the browser: only a summary of numbers (power, heart rate, time) is sent to the coach.</div></div>` : '';
    el.innerHTML = head + `<div class="card" style="padding:14px 16px"><div style="font-size:12px;color:#8b95a5">${st.tier === 'supporter' ? '⭐ Supporter' : 'Free'} · ${st.remaining} of ${st.limit} questions left ${E(st.period)}${st.ridesLeft === null ? '' : ` · ${st.ridesLeft} ride${st.ridesLeft === 1 ? '' : 's'} explained left this month`}<a href="#" onclick="return coachConsent(false)" style="float:right;color:#8b95a5">Stop using my numbers</a></div>
      <div style="margin:10px 0 8px;display:flex;gap:8px;align-items:center"><select id="coach-mode" class="inp" style="padding:6px 8px;font-size:13px" onchange="coachMode(this.value)"><option value="coach" ${mode === 'coach' ? 'selected' : ''}>🧠 Coach me</option><option value="club" ${mode === 'club' ? 'selected' : ''}>🏁 Ask about the club</option></select><button type="button" style="${btn}" onclick="coachStory()">📖 My season story</button></div>
      <div style="max-height:52vh;overflow:auto">${msgs}${busy ? '<div style="font-size:13px;color:#8b95a5">Thinking…</div>' : ''}</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin:8px 0">${chips}</div>
      <div style="display:flex;gap:8px"><input id="coach-q" class="inp" style="flex:1" placeholder="Ask the coach" ${busy ? 'disabled' : ''} onkeydown="if(event.key==='Enter'){coachSend()}"/><button type="button" class="btn-cyan" onclick="coachSend()" ${busy ? 'disabled' : ''}>Ask</button></div></div>${rd}${planCard()}${support()}`;
    const box = document.getElementById('coach-q'); if (box && !busy) box.focus();
  }
  function planCard() {
    if (!plan || !plan.enabled) return '';
    if (!plan.supporter) return `<div class="card" style="padding:12px 16px;margin-top:12px;font-size:13px">📋 A weekly plan is a supporter extra: a week of training and the club events in it, sent on Monday to Discord or as a notification.</div>`;
    return `<div class="card" style="padding:12px 16px;margin-top:12px;font-size:13px"><label style="display:flex;gap:8px;align-items:flex-start;cursor:pointer"><input type="checkbox" ${plan.optedIn ? 'checked' : ''} onchange="coachPlan(this.checked)" style="margin-top:2px"/><span><b>Weekly plan</b><br/>Every Monday: a week of training and the club events in it, sent to Discord or as a notification. ${plan.optedIn ? 'You are in — the next one lands on Monday.' : ''}</span></label></div>`;
  }
  function support() {
    if (st.tier === 'supporter') return `<div class="card" style="padding:12px 16px;margin-top:12px;font-size:13px">⭐ Thank you for supporting Cadence Club. You are helping keep the coach running for everyone.${st.checkout ? ` <button type="button" class="btn" style="font-size:12px;padding:3px 10px;margin-left:6px" onclick="coachPortal()">Manage my subscription</button>` : ''}</div>${cost()}`;
    const out = st.remaining === 0 || st.ridesLeft === 0;
    const link = st.checkout ? `<button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px;margin-top:8px" onclick="coachSupport()">⭐ Become a Cadence supporter${st.price ? ' · £' + E(st.price) + ' a month' : ''}</button>` : '';
    return `<details class="card" ${out ? 'open' : ''} style="padding:12px 16px;margin-top:12px"><summary style="cursor:pointer;font-size:13px">⭐ Keep the coach going</summary><div style="font-size:13px;color:#d1d5db;margin-top:8px">The coach is the one thing that costs Cadence Club money each time it is used, so it has a free allowance and a bigger one for supporters.</div>
      <ul style="margin:8px 0 0 18px;font-size:13px;color:#d1d5db"><li>Free: ${E(st.limit)} questions a week and one ride explained a month</li><li>Supporters: up to ${E(st.supporterDaily)} questions a day, any number of rides explained, and a ⭐ by their name</li></ul>${link || '<div style="font-size:12px;color:#8b95a5;margin-top:8px">Supporter membership opens soon.</div>'}</details>${cost()}`;
  }
  function cost() {
    const t = st.transparency; if (!t || t.cost == null) return '';
    return `<div style="font-size:12px;color:#8b95a5;margin-top:8px">This month the coach has cost the club about £${E(t.cost)}. ${E(t.supporters)} supporter${t.supporters === 1 ? '' : 's'} give about £${E(t.monthly)} a month. Thank you.</div>`;
  }
  const merge = d => { const { reply, ride: _ride, ...rest } = d; return { ...st, ...rest }; };
  async function ask(text) {
    if (busy || !text.trim()) return;
    const history = chat.slice(-6); chat.push({ role: 'user', content: text }); busy = true; render();
    try { const d = mode === 'club' ? await api('/api/coach/club', { message: text, brand: 'cadence' }) : await api('/api/coach/chat', { message: text, history, brand: 'cadence' }); chat.push({ role: 'assistant', content: d.reply || '⚠️ The coach had no answer that time. Please ask again.' }); st = merge(d); }
    catch (e) { chat.push({ role: 'assistant', content: '⚠️ ' + e.message }); }
    busy = false; render();
  }
  window.coachPortal = async () => { try { const d = await api('/api/support/portal', {}); if (d.url) location.href = d.url; } catch (e) { alert(e.message); } };
  window.coachSupport = async () => { try { const d = await api('/api/support/cadence-checkout', {}); if (d.url) location.href = d.url; } catch (e) { alert(e.message); } };
  window.coachMode = v => { mode = v === 'club' ? 'club' : 'coach'; render(); };
  window.coachRideMode = v => { rideMode = v === 'debrief' ? 'debrief' : 'training'; };
  window.coachStory = async () => {
    if (busy) return; busy = true; render();
    try { const d = await api('/api/coach/story', { brand: 'cadence' }); chat.push({ role: 'assistant', content: d.reply }); st = merge(d); }
    catch (e) { chat.push({ role: 'assistant', content: '⚠️ ' + e.message }); }
    busy = false; render();
  };
  window.coachPlan = async on => { try { plan = { ...plan, ...(await api('/api/plan/optin', { on })) }; } catch (e) { alert(e.message); plan = await api('/api/plan').catch(() => plan); } render(); };
  window.coachSend = () => { const b = document.getElementById('coach-q'); if (!b) return; const v = b.value; b.value = ''; ask(v); };
  window.coachAsk = q => { ask(q); };
  window.coachConsent = async on => { try { await api('/api/coach/consent', { on }); if (!on) chat = []; st = await api('/api/cadence/status'); render(); } catch (e) { alert(e.message); } };
  window.coachRide = async input => {
    const f = input && input.files && input.files[0]; if (!f || busy) return;
    busy = true; render();
    try {
      if (typeof FitParse === 'undefined') throw new Error('The FIT reader did not load. Please reload the page.');
      const p = FitParse.parse(await f.arrayBuffer());
      if (!p || !p.samples || !p.samples.t || p.samples.t.length < 120) throw new Error('That file has no ride in it, or it is too short to explain.');
      const d = await api('/api/coach/ride', { samples: p.samples, question: '', mode: rideMode, brand: 'cadence' });
      ride = d.ride; chat.push({ role: 'assistant', content: d.reply }); st = merge(d);
    } catch (e) { chat.push({ role: 'assistant', content: '⚠️ ' + e.message }); }
    busy = false; render();
  };
  window.cadenceCoachOpen = open;
})();
