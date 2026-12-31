'use strict';
// Members: the AI coach. A yes is asked for once; the conversation lives in this page only (the last few turns are sent with each question) and a
// FIT file of the rider's own ride is read here in the browser and explained, never stored.
(function () {
  // Coming back from Stripe (?supporter=thanks or =cancelled): say so once, in plain words, then tidy the address.
  try {
    const q = new URLSearchParams(location.search), v = q.get('supporter');
    if (v === 'thanks' || v === 'cancelled') { sessionStorage.setItem('cg:supporter:note', v); q.delete('supporter'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '') + location.hash); }
  } catch (e) { /* the page still works without the note */ }
  function supporterNote() {
    let v = ''; try { v = sessionStorage.getItem('cg:supporter:note') || ''; } catch (e) { return true; }
    if (!v) return true;
    if (!(window.role || sessionStorage.getItem('role')) || !document.getElementById('main')) return false;
    try { sessionStorage.removeItem('cg:supporter:note'); } catch (e) { /* shown anyway */ }
    const b = document.createElement('div'); b.setAttribute('role', 'status');
    b.style.cssText = 'position:fixed;left:50%;top:14px;transform:translateX(-50%);z-index:9996;max-width:92vw;padding:10px 14px;border-radius:10px;font-size:13px;box-shadow:0 6px 24px rgba(0,0,0,.4);background:' + (v === 'thanks' ? '#065f46' : '#1f2937') + ';color:#fff;border:1px solid rgba(255,255,255,.2)';
    b.innerHTML = (v === 'thanks' ? '⭐ <b>Thank you for supporting the club!</b> Your star and bigger coach allowance can take a minute to appear.' : 'No payment was taken. You can become a supporter any time from the AI Coach page.') + ' <button type="button" style="margin-left:8px;background:transparent;border:1px solid rgba(255,255,255,.4);color:#fff;border-radius:6px;cursor:pointer;padding:1px 8px">OK</button>';
    b.querySelector('button').onclick = () => b.remove(); document.body.appendChild(b); setTimeout(() => b.remove(), 15000); return true;
  }
  { let n = 0; const t = setInterval(() => { if (supporterNote() || ++n > 40) clearInterval(t); }, 1000); }
  let st = null, chat = [], busy = false, ride = null, mode = 'coach', rideMode = 'training', plan = null, adaptive = null, oura = null, ouraNote = '', garmin = null, garminNote = '', whoop = null, whoopNote = '', polar = null, polarNote = '', huawei = null, huaweiNote = '', healthConnect = null, hcToken = '', hcSetup = null, hcNote = '', apple = null, appleToken = '', appleSetup = null, appleNote = '', zwift = null, zwiftNote = '', workouts = null;
  // Coming back from Oura (/#oura=<outcome>): say so once on the coach page, then tidy the address.
  try {
    const m = /#oura=(\w+)/.exec(location.hash || '');
    if (m) { sessionStorage.setItem('cg:oura:note', m[1]); history.replaceState(null, '', location.pathname + location.search); }
    const g = /#garmin=(\w+)/.exec(location.hash || '');
    if (g) { sessionStorage.setItem('cg:garmin:note', g[1]); history.replaceState(null, '', location.pathname + location.search); }
    const z = /#zwiftlink=(\w+)/.exec(location.hash || '');
    if (z) { sessionStorage.setItem('cg:zwift:note', z[1]); history.replaceState(null, '', location.pathname + location.search); }
    for (const prov of ['whoop', 'polar', 'huawei']) {
      const m2 = new RegExp('#' + prov + '=(\\w+)').exec(location.hash || '');
      if (m2) { sessionStorage.setItem('cg:' + prov + ':note', m2[1]); history.replaceState(null, '', location.pathname + location.search); }
    }
  } catch (e) { /* the page still works without the note */ }
  const E = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const root = () => document.getElementById('coach-content');
  const btn = 'padding:6px 14px;font-size:12px;background:rgba(255,255,255,0.05);color:#e5e7eb;border:1px solid rgba(255,255,255,0.18);border-radius:6px;cursor:pointer';
  const hdr = () => ({ ...tttHeaders(), 'Content-Type': 'application/json' });
  async function api(path, body) {
    const r = await fetch(path, body === undefined ? { headers: tttHeaders() } : { method: 'POST', headers: hdr(), body: JSON.stringify(body) });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); return d;
  }
  // The coach writes plain text with short lists: shown safely, bullets as bullets.
  function pretty(t) {
    return E(t).split(/\n{2,}/).map(par => { const lines = par.split('\n'); return lines.every(l => /^\s*[-•*]\s+/.test(l)) ? `<ul style="margin:4px 0 4px 18px">${lines.map(l => `<li>${l.replace(/^\s*[-•*]\s+/, '')}</li>`).join('')}</ul>` : `<p style="margin:4px 0">${lines.join('<br>')}</p>`; }).join('');
  }
  async function open() {
    const el = root(); if (!el) return;
    try { st = await api('/api/coach/status'); try { plan = await api('/api/plan'); } catch (x) { plan = null; } try { adaptive = await api('/api/coach/intervals'); } catch (x) { adaptive = null; } try { oura = await api('/api/coach/oura'); } catch (x) { oura = null; } try { const n = sessionStorage.getItem('cg:oura:note'); if (n) { sessionStorage.removeItem('cg:oura:note'); ouraNote = { ok: '✓ Oura connected. Your coach can now use readiness and sleep aggregates.', denied: 'No problem, nothing was connected.', expired: 'That Oura link timed out. Please try again.', consent_required: 'Say yes to the AI Coach first, then connect Oura.', not_configured: 'Oura is not configured yet, so nothing was connected.', failed: 'Oura did not confirm that connection. Please try again.' }[n] || ''; } } catch (e) { /* no note */ } try { garmin = await api('/api/coach/garmin'); } catch (x) { garmin = null; } try { whoop = await api('/api/coach/whoop'); } catch (x) { whoop = null; } try { polar = await api('/api/coach/polar'); } catch (x) { polar = null; } try { huawei = await api('/api/coach/huawei'); } catch (x) { huawei = null; } try { healthConnect = await api('/api/coach/health-connect'); } catch (x) { healthConnect = null; } try { for (const prov of ['whoop', 'polar', 'huawei']) { const n = sessionStorage.getItem('cg:' + prov + ':note'); if (n) { sessionStorage.removeItem('cg:' + prov + ':note'); const label = prov === 'whoop' ? 'Whoop' : prov === 'polar' ? 'Polar' : 'Huawei Health'; const note = { ok: '✓ ' + label + ' connected. Recovery and sleep aggregates will help your coach.', denied: 'No problem, nothing was connected.', expired: 'That ' + label + ' link timed out. Please try again.', consent_required: 'Say yes to the AI Coach first, then connect ' + label + '.', not_configured: label + ' is not configured yet, so nothing was connected.', failed: label + ' did not confirm that connection. Please try again.' }[n] || ''; if (prov === 'whoop') whoopNote = note; else if (prov === 'polar') polarNote = note; else huaweiNote = note; } } } catch (e) { /* no note */ } try { apple = await api('/api/coach/apple-health'); } catch (x) { apple = null; } try { zwift = await api('/api/coach/zwiftlink'); } catch (x) { zwift = null; } try { const n = sessionStorage.getItem('cg:zwift:note'); if (n) { sessionStorage.removeItem('cg:zwift:note'); zwiftNote = { ok: '✓ Zwift connected. Your coach can now use zFTP, zMAP, VO2max, racing score and category aggregates.', denied: 'No problem, nothing was connected.', expired: 'That Zwift link timed out. Please try again.', consent_required: 'Say yes to the AI Coach first, then connect Zwift.', not_configured: 'Zwift Link is not configured yet, so nothing was connected.', failed: 'Zwift did not confirm that connection. Please try again.' }[n] || ''; } } catch (e) { /* no note */ } try { const n = sessionStorage.getItem('cg:garmin:note'); if (n) { sessionStorage.removeItem('cg:garmin:note'); garminNote = { ok: '✓ Garmin connected. Sleep and steps aggregates will help your coach.', denied: 'No problem, nothing was connected.', expired: 'That Garmin link timed out. Please try again.', consent_required: 'Say yes to the AI Coach first, then connect Garmin.', not_configured: 'Garmin is not configured yet, so nothing was connected.', failed: 'Garmin did not confirm that connection. Please try again.' }[n] || ''; } } catch (e) { /* no note */ } try { workouts = await api('/api/plan/workouts'); } catch (x) { workouts = null; } } catch (e) { el.innerHTML = `<div class="card" style="padding:20px;color:#f87171">${E(e.message)}</div>`; return; }
    render();
  }
  function render() {
    const el = root(); if (!el || !st) return;
    const head = `<h2 style="font-size:20px;font-weight:900;margin-bottom:4px">🧠 AI Coach</h2><p style="font-size:13px;color:#8b95a5;margin-bottom:12px">Training, tactics and pacing from your own numbers.</p>`;
    if (!st.enabled) { el.innerHTML = head + (window.uiEmpty ? `<div class="card">${uiEmpty('🛠️', 'The coach is not switched on yet', 'A club admin needs to switch it on. Check back soon.', '', '')}</div>` : 'Not switched on yet.'); return; }
    if (!st.consent) {
      el.innerHTML = head + `<div class="card" style="padding:16px 18px"><b>Before you start</b><div style="font-size:13px;color:#d1d5db;margin-top:6px">To coach you, the coach reads your numbers from the club roster: your category, FTP, best power per kilo, vELO and the events in your week. It is an AI (Claude, by Anthropic), so these numbers are sent to Anthropic to write the answer.</div>
        <ul style="margin:8px 0 8px 18px;font-size:13px;color:#d1d5db"><li>It never gets your name, your weight or your contact details.</li><li>Optional extra, only if you connect it separately: Intervals.icu aggregates (fitness/fatigue/form and 7-day HRV/sleep trends) can make the coach adaptive. Your API key is stored encrypted, never shown to staff, and disconnecting deletes it.</li><li>Optional extra, only if you connect it separately: Zwift aggregates (zFTP, zMAP, VO2max, racing score, category) via Zwift Link. Tokens are stored encrypted, never shown to staff, and disconnecting revokes access at Zwift and deletes them.</li><li>Optional extra, only if you connect it separately: Oura readiness and sleep aggregates (Daily scope only; HRV and raw Oura data are never stored). Tokens are stored encrypted, never shown to staff, and disconnecting deletes them.</li><li>Your questions are not saved by the club. Only a count of how many you asked today is.</li><li>It is a coach, not a doctor. For pain, dizziness or anything medical, see a professional.</li><li>You can take your yes back at any time.</li></ul>
        <button type="button" class="btn-cyan" style="width:auto;padding:9px 20px;font-size:14px" onclick="coachConsent(true)">Yes, coach me</button></div>`; return;
    }
    const msgs = chat.map(m => `<div style="display:flex;justify-content:${m.role === 'user' ? 'flex-end' : 'flex-start'};margin:6px 0"><div style="max-width:90%;padding:8px 12px;border-radius:12px;font-size:13px;background:${m.role === 'user' ? 'rgba(var(--accent-rgb),.18)' : 'rgba(255,255,255,.06)'}">${m.role === 'user' ? E(m.content) : pretty(m.content)}</div></div>`).join('');
    const chips = (mode === 'club' ? ['Who is racing this week?', 'How are our teams doing?', 'What is on this weekend?', 'Where do I ride next?'] : ['Plan my week', 'How can I climb better?', 'Tactics for my next race', 'What should I eat before a race?']).map(q => `<button type="button" style="${btn}" onclick="coachAsk('${E(q)}')">${E(q)}</button>`).join(' ');
    const rd = ride ? `<div class="card" style="padding:14px 16px;margin-top:12px"><b>Your ride</b><div style="display:flex;gap:14px;flex-wrap:wrap;margin:8px 0;font-size:13px">${[['Time', ride.minutes + ' min'], ['Average', ride.avgPower + ' W'], ['NP', (ride.normalizedPower || '–') + ' W'], ['Variability', ride.variabilityIndex || '–'], ['20 min best', (ride.bestWatts['1200s'] || '–') + ' W'], ['Heart rate', ride.heartRate.avg ? ride.heartRate.avg + ' bpm' : 'none'], ['Drift', ride.heartRate.decouplingPercent == null ? '–' : ride.heartRate.decouplingPercent + '%']].map(([l, v]) => `<div><div class="lbl" style="margin:0">${l}</div><b>${E(v)}</b></div>`).join('')}</div>
      ${ride.minutesInZones ? `<div style="font-size:12px;color:#9ca3af">Minutes in zones: ${Object.entries(ride.minutesInZones).map(([k, v]) => `${E(k)} ${v}`).join(' · ')}</div>` : ''}</div>` : '';
    el.innerHTML = head + `<div class="card" style="padding:14px 16px"><div style="min-height:80px">${msgs || '<div style="font-size:13px;color:#8b95a5">Ask anything about your training or racing.</div>'}${busy ? '<div style="font-size:12px;color:#8b95a5;margin:6px 0">The coach is thinking…</div>' : ''}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin:8px 0">${chips}</div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px"><select class="inp" aria-label="Who to ask" onchange="coachMode(this.value)" style="width:auto"><option value="coach" ${mode === 'coach' ? 'selected' : ''}>🧠 Coach me</option><option value="club" ${mode === 'club' ? 'selected' : ''}>🏁 Ask about the club</option></select><button type="button" style="${btn}" ${busy ? 'disabled' : ''} onclick="coachStory()">📖 My season story</button></div>
      <div style="display:flex;gap:8px"><input id="coach-q" class="inp" maxlength="700" onkeydown="if(event.key==='Enter')coachSend()" style="flex:1" aria-label="Your question" placeholder="${mode === 'club' ? 'Ask about results, teams or fixtures…' : 'Ask your coach…'}"/><button type="button" class="btn-cyan" style="width:auto;padding:0 18px" ${busy ? 'disabled' : ''} onclick="coachSend()">Ask</button></div>
      <div style="font-size:11px;color:#8b95a5;margin-top:6px">${st.tier === 'supporter' ? '⭐ Supporter · ' : ''}${st.remaining} of ${st.limit} questions left ${E(st.period)} · <a href="#" onclick="coachConsent(false);return false">Stop using my numbers</a></div></div>
      <div class="card" style="padding:14px 16px;margin-top:12px"><b>Explain my ride</b><div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">Choose a FIT file from Zwift or your head unit. It is read here in your browser; only the recorded power and heart rate are sent to the coach, and nothing is kept. Counts as one question.${st.tier === 'free' ? ` Free riders can have ${st.ridesLeft > 0 ? 'one ride explained a month (you have it left)' : 'one ride explained a month (used this month)'}; supporters can explain as many as they like.` : ''}</div><div style="margin:0 0 6px"><label style="font-size:12px"><input type="radio" name="rm" ${rideMode === 'training' ? 'checked' : ''} onchange="coachRideMode('training')"/> Training ride</label> <label style="font-size:12px;margin-left:10px"><input type="radio" name="rm" ${rideMode === 'debrief' ? 'checked' : ''} onchange="coachRideMode('debrief')"/> Race debrief</label></div><input type="file" accept=".fit,application/octet-stream" aria-label="Choose a FIT file" ${st.tier === 'free' && st.ridesLeft === 0 ? 'disabled' : ''} onchange="coachRide(this)"/><div id="coach-ride-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div></div>${rd}${adaptiveCard()}${zwiftCard()}${ouraCard()}${garminCard()}${providerCard('whoop', whoop, whoopNote)}${providerCard('polar', polar, polarNote)}${providerCard('huawei', huawei, huaweiNote)}${appleCard()}${healthConnectCard()}${planCard()}${support()}`;
    const box = document.getElementById('coach-q'); if (box && !busy) box.focus();
  }
  function adaptiveCard() {
    if (!adaptive) return '';
    if (!adaptive.connected) return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>🔗 Connect Intervals.icu (optional)</b>
      <div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">Make the coach adaptive with aggregates only: CTL/ATL/TSB and 7-day HRV/sleep trends, plus your next club races. Never your name, weight or contact details to the model. Your API key is stored encrypted, never visible to staff, and you can disconnect any time (that deletes it). Find your key in Intervals.icu → Settings → Developer Settings; your athlete ID looks like i123456.</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><input id="icu-athlete" class="inp" style="width:150px" placeholder="Athlete ID (i…)" aria-label="Intervals athlete ID"/><input id="icu-key" class="inp" type="password" autocomplete="off" style="flex:1;min-width:180px" placeholder="API key" aria-label="Intervals API key"/></div>
      <label style="display:block;font-size:13px;margin-top:8px"><input id="icu-consent" type="checkbox"/> I consent to the club reading those aggregates from Intervals.icu for my coaching</label>
      <label style="display:block;font-size:13px;margin-top:4px"><input id="icu-share" type="checkbox"/> Also show my captain only my load band (fresh / neutral / fatigued), no numbers</label>
      <label style="display:block;font-size:13px;margin-top:4px"><input id="icu-calendar" type="checkbox"/> Also allow “Push to my Intervals calendar” for structured plan workouts</label>
      <button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px;margin-top:10px" onclick="coachIntervalsConnect()">Connect Intervals.icu</button>
      <div id="icu-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div></div>`;
    const a = adaptive.aggregates;
    return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>🔗 Intervals.icu connected</b> <span style="font-size:12px;color:#8b95a5">(${E(adaptive.athleteId || '')} · key encrypted, never shown to staff)</span>
      ${a ? `<div style="font-size:13px;margin-top:6px">CTL ${E(a.ctl ?? '–')} · ATL ${E(a.atl ?? '–')} · TSB ${E(a.tsb ?? '–')} (${E(adaptive.loadBand || 'no band yet')})${a.hrv7d ? ` · HRV 7-day avg ${E(a.hrv7d.average)} ms (${E(a.hrv7d.trendPercent ?? '–')}%)` : ''}${a.sleep7dHours ? ` · sleep 7-day avg ${E(a.sleep7dHours.average)} h (${E(a.sleep7dHours.trendPercent ?? '–')}%)` : ''}</div>` : '<div style="font-size:12px;color:#8b95a5;margin-top:6px">No recent aggregates yet; the coach will use them when Intervals.icu has them.</div>'}
      <label style="display:block;font-size:13px;margin-top:8px"><input type="checkbox" ${adaptive.shareLoadBand ? 'checked' : ''} onchange="coachIntervalsPref('shareLoadBand',this.checked)"/> Show my captain only my load band</label>
      <label style="display:block;font-size:13px;margin-top:4px"><input type="checkbox" ${adaptive.calendarPush ? 'checked' : ''} onchange="coachIntervalsPref('calendarPush',this.checked)"/> Allow “Push to my Intervals calendar”</label>
      <button type="button" style="${btn};margin-top:10px" onclick="coachIntervalsDisconnect()">Disconnect and delete my key</button></div>`;
  }

  function zwiftAggLine(a) {
    if (!a) return 'No Zwift aggregates yet; they appear a minute after connecting, and after each ride or race.';
    const bits = [];
    if (a.zftpW) bits.push('zFTP ' + a.zftpW + ' W');
    if (a.zmapW) bits.push('zMAP ' + a.zmapW + ' W');
    if (a.vo2max) bits.push('VO2max ' + a.vo2max);
    if (a.racingScore) bits.push('racing score ' + a.racingScore);
    if (a.category) bits.push('category ' + a.category);
    return bits.length ? bits.join(' · ') : 'No Zwift aggregates yet.';
  }
  function zwiftCard() {
    if (!zwift) return '';
    const note = zwiftNote ? `<div role="status" style="font-size:13px;margin:6px 0">${E(zwiftNote)}</div>` : '';
    if (!zwift.configured) return `<div class="card" style="padding:12px 16px;margin-top:12px;border-left:3px solid #FB6418"><b><span class="brand-mark" style="width:28px;height:28px;border-radius:8px;background:#FB6418;display:inline-flex;align-items:center;justify-content:center;vertical-align:-8px;margin-right:8px;overflow:hidden" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 32 32" aria-hidden="true"><rect x="6" y="6" width="20" height="5" fill="#fff"/><polygon points="22,11 26,11 14,21 10,21" fill="#fff"/><rect x="6" y="21" width="20" height="5" fill="#fff"/></svg></span>Connect Zwift (optional)</b>${note}
      <div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">${E(zwift.detail || 'Zwift Link is not configured yet.')}</div>${setupGuideHtml(zwift)}</div>`;
    if (!zwift.connected || !zwift.coachConsent) return `<div class="card" style="padding:12px 16px;margin-top:12px;border-left:3px solid #FB6418"><b><span class="brand-mark" style="width:28px;height:28px;border-radius:8px;background:#FB6418;display:inline-flex;align-items:center;justify-content:center;vertical-align:-8px;margin-right:8px;overflow:hidden" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 32 32" aria-hidden="true"><rect x="6" y="6" width="20" height="5" fill="#fff"/><polygon points="22,11 26,11 14,21 10,21" fill="#fff"/><rect x="6" y="21" width="20" height="5" fill="#fff"/></svg></span>${zwift.connected ? 'Let your coach use Zwift (optional)' : 'Connect Zwift (optional)'}</b>${note}
      <div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">${E(zwift.detail || '')} Tokens are stored encrypted, never visible to staff, and you can revoke coach use or disconnect any time.</div>
      <label style="display:block;font-size:13px;margin-top:8px"><input id="zwift-consent" type="checkbox"/> ${E(zwift.consentText || 'I consent to the club coach using my Zwift aggregates for my coaching')}</label>
      <button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px;margin-top:10px" onclick="coachZwiftConnect()">${zwift.connected ? 'Allow coach to use Zwift' : 'Connect Zwift'}</button>
      ${zwift.connected ? `<button type="button" style="${btn};margin-top:10px" onclick="coachZwiftDisconnect()">Disconnect Zwift entirely</button>` : ''}
      <div id="zwift-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div>${setupGuideHtml(zwift)}</div>`;
    return `<div class="card" style="padding:12px 16px;margin-top:12px;border-left:3px solid #FB6418"><b><span class="brand-mark" style="width:28px;height:28px;border-radius:8px;background:#FB6418;display:inline-flex;align-items:center;justify-content:center;vertical-align:-8px;margin-right:8px;overflow:hidden" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 32 32" aria-hidden="true"><rect x="6" y="6" width="20" height="5" fill="#fff"/><polygon points="22,11 26,11 14,21 10,21" fill="#fff"/><rect x="6" y="21" width="20" height="5" fill="#fff"/></svg></span>Zwift connected</b> <span style="font-size:12px;color:#8b95a5">(aggregates only · tokens encrypted, never shown to staff · weight never sent to the model)</span>${note}
      <div style="font-size:13px;margin-top:6px">${E(zwiftAggLine(zwift.aggregates))}</div>
      <button type="button" style="${btn};margin-top:10px" onclick="coachZwiftSync()">Sync now</button>
      <button type="button" style="${btn};margin-top:10px" onclick="coachZwiftRevoke()">Stop coach using Zwift</button>
      <button type="button" style="${btn};margin-top:10px" onclick="coachZwiftDisconnect()">Disconnect Zwift entirely</button>
      <div id="zwift-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div>${setupGuideHtml(zwift)}</div>`;
  }
  function ouraCard() {
    if (!oura) return '';
    const note = ouraNote ? `<div role="status" style="font-size:13px;margin:6px 0">${E(ouraNote)}</div>` : '';
    if (!oura.configured) return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>💍 Connect Oura (optional)</b>${note}
      <div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">${E(oura.detail || 'Oura is not configured yet.')}</div></div>`;
    if (!oura.connected) return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>💍 Connect Oura (optional)</b>${note}
      <div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">Let your coach use readiness and sleep aggregates only (Daily scope). HRV and raw Oura data are never stored, and never your name, weight or contact details to the model. Tokens are stored encrypted, never visible to staff, and you can disconnect any time (that deletes them).</div>
      <label style="display:block;font-size:13px;margin-top:8px"><input id="oura-consent" type="checkbox"/> ${E(oura.consentText || 'I consent to the club reading readiness and sleep aggregates from Oura for my coaching')}</label>
      <button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px;margin-top:10px" onclick="coachOuraConnect()">Connect Oura</button>
      <div id="oura-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div></div>`;
    const a = oura.aggregates;
    return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>💍 Oura connected</b> <span style="font-size:12px;color:#8b95a5">(Daily scope only · tokens encrypted, never shown to staff · HRV never stored)</span>${note}
      ${a && (a.readiness || a.sleep7dHours) ? `<div style="font-size:13px;margin-top:6px">${a.readiness ? `Readiness ${E(a.readiness.latest)} (7-day avg ${E(a.readiness.average)})` : ''}${a.readiness && a.sleep7dHours ? ' · ' : ''}${a.sleep7dHours ? `sleep 7-day avg ${E(a.sleep7dHours.average)} h (latest ${E(a.sleep7dHours.latest)} h)` : ''}</div>` : '<div style="font-size:12px;color:#8b95a5;margin-top:6px">No recent readiness or sleep aggregates yet; the coach will use them when Oura has them.</div>'}
      <button type="button" style="${btn};margin-top:10px" onclick="coachOuraDisconnect()">Disconnect and delete my tokens</button></div>`;
  }
  function aggLine(a) {
    if (!a) return 'No recent sleep or steps aggregates yet; the coach will use them when they arrive.';
    const bits = [];
    if (a.readiness) bits.push('recovery ' + a.readiness.latest + ' (7-day avg ' + a.readiness.average + ')');
    if (a.rechargeStatus) bits.push('Nightly Recharge status ' + a.rechargeStatus.latest);
    if (a.sleepHours) bits.push('sleep 7-day avg ' + a.sleepHours.average + ' h (latest ' + a.sleepHours.latest + ' h)');
    if (a.sleepScore) bits.push('sleep score ' + a.sleepScore.latest);
    if (a.steps) bits.push('steps 7-day avg ' + a.steps.average);
    return bits.length ? bits.join(' · ') : 'No recent sleep or steps aggregates yet.';
  }
  // Collapsed admin setup guide (Rick): exact redirect to register + env
  // names for hPanel. Names only, never secret values.
  function setupGuideHtml(data) {
    const g = data && data.setupGuide; if (!g) return '';
    const steps = (g.steps || []).map(x => `<li>${E(x)}</li>`).join('');
    const envs = (g.envNames || []).map(x => `<code>${E(x)}</code>`).join('<br/>');
    return `<details style="margin-top:10px;font-size:12px;color:#8b95a5"><summary style="cursor:pointer">Setting up ${E(g.label)} (admin guide)</summary>
      <div style="margin-top:6px">Portal: <a href="${E(g.portalUrl)}" target="_blank" rel="noopener" style="color:#67e8f9">${E(g.portalLabel)}</a>${g.docsUrl ? ` · <a href="${E(g.docsUrl)}" target="_blank" rel="noopener" style="color:#67e8f9">Docs</a>` : ''}<br/>
      Exact redirect URI to register:<br/><code style="word-break:break-all;color:#e5e7eb">${E(g.redirectUri)}</code>
      ${g.webhookUrl ? `<br/>Webhook URL (push + ping, sleeps + dailies):<br/><code style="word-break:break-all;color:#e5e7eb">${E(g.webhookUrl)}</code>` : ''}
      <br/>hPanel env names (values go in hPanel only, never chat):<br/>${envs}</div>
      <ol style="margin:8px 0 0 18px;line-height:1.6">${steps}</ol></details>`;
  }
  function garminCard() {
    if (!garmin) return '';
    const note = garminNote ? `<div role="status" style="font-size:13px;margin:6px 0">${E(garminNote)}</div>` : '';
    if (!garmin.configured) return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>⌚ Connect Garmin (optional)</b>${note}
      <div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">${E(garmin.detail || 'Garmin is not configured yet.')}</div>${setupGuideHtml(garmin)}</div>`;
    if (!garmin.connected) return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>⌚ Connect Garmin (optional)</b>${note}
      <div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">Let your coach use sleep and steps aggregates only. HRV and raw Garmin data are never stored. Tokens are stored encrypted, never visible to staff, and you can disconnect any time (that deletes them).</div>
      <label style="display:block;font-size:13px;margin-top:8px"><input id="garmin-consent" type="checkbox"/> ${E(garmin.consentText || 'I consent to the club reading sleep and steps aggregates from Garmin for my coaching')}</label>
      <button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px;margin-top:10px" onclick="coachGarminConnect()">Connect Garmin</button>
      <div id="garmin-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div>${setupGuideHtml(garmin)}</div>`;
    return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>⌚ Garmin connected</b> <span style="font-size:12px;color:#8b95a5">(sleep/steps aggregates · tokens encrypted, never shown to staff · HRV never stored)</span>${note}
      <div style="font-size:13px;margin-top:6px">${E(aggLine(garmin.aggregates))}</div>
      <button type="button" style="${btn};margin-top:10px" onclick="coachGarminDisconnect()">Disconnect and delete my tokens</button>${setupGuideHtml(garmin)}</div>`;
  }
  function providerCard(prov, data, noteText) {
    if (!data) return '';
    const label = prov === 'whoop' ? 'Whoop' : prov === 'polar' ? 'Polar' : 'Huawei Health';
    const note = noteText ? `<div role="status" style="font-size:13px;margin:6px 0">${E(noteText)}</div>` : '';
    if (!data.configured) return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>⌚ Connect ${label} (optional)</b>${note}
      <div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">${E(data.detail || (label + ' is not configured yet.'))}</div>${setupGuideHtml(data)}</div>`;
    if (!data.connected) return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>⌚ Connect ${label} (optional)</b>${note}
      <div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">Let your coach use recovery/readiness and sleep aggregates only. HRV and raw ${label} data are never stored. Tokens are stored encrypted, never visible to staff, and you can disconnect any time (that deletes them and revokes access).</div>
      <label style="display:block;font-size:13px;margin-top:8px"><input id="${prov}-consent" type="checkbox"/> ${E(data.consentText || ('I consent to the club reading recovery and sleep aggregates from ' + label + ' for my coaching'))}</label>
      <button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px;margin-top:10px" onclick="coachProviderConnect('${prov}')">Connect ${label}</button>
      <div id="${prov}-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div>${setupGuideHtml(data)}</div>`;
    return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>⌚ ${label} connected</b> <span style="font-size:12px;color:#8b95a5">(recovery/sleep aggregates · tokens encrypted, never shown to staff · HRV never stored)</span>${note}
      <div style="font-size:13px;margin-top:6px">${E(aggLine(data.aggregates))}</div>
      <button type="button" style="${btn};margin-top:10px" onclick="coachProviderSync('${prov}')">Sync now</button>
      <button type="button" style="${btn};margin-top:10px" onclick="coachProviderDisconnect('${prov}')">Disconnect and delete my tokens</button>
      <div id="${prov}-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div>${setupGuideHtml(data)}</div>`;
  }
  function appleCard() {
    if (!apple) return '';
    const setup = appleSetup || apple.setup || {};
    const steps = (setup.steps || apple.instructions || []).map(x => `<li>${E(x)}</li>`).join('');
    const signed = setup.signedShortcut || {};
    const links = setup.deepLinks || {};
    const cp = setup.copyPaste || {};
    const installBtn = signed.available && signed.installUrl
      ? `<a href="${E(signed.installUrl)}" class="btn-cyan" style="display:inline-block;width:auto;padding:8px 18px;font-size:13px;text-decoration:none;margin-top:10px">📲 Install Shortcut (one tap)</a>`
      : `<a href="${E(links.createShortcut || 'shortcuts://create-shortcut')}" class="btn-cyan" style="display:inline-block;width:auto;padding:8px 18px;font-size:13px;text-decoration:none;margin-top:10px">Open Shortcuts to create it</a>`;
    const qrBox = setup.qrSvg ? `<div style="margin-top:10px"><div style="background:#fff;display:inline-block;padding:6px;border-radius:8px;line-height:0" role="img" aria-label="QR code for Apple Health Shortcut setup">${setup.qrSvg}</div><div style="font-size:11px;color:#8b95a5;margin-top:4px">${setup.qrKind === 'own-token-setup' ? 'On a computer? Scan with your iPhone camera to copy your own setup text to the phone. It contains your token — treat it like a password and do not share screenshots.' : 'Scan with your iPhone camera to install the Shortcut.'}</div></div>` : '';
    const copyRow = appleToken ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
      <button type="button" style="${btn}" onclick="coachAppleCopy('token',this)">Copy token</button>
      <button type="button" style="${btn}" onclick="coachAppleCopy('url',this)">Copy intake URL</button>
      <button type="button" style="${btn}" onclick="coachAppleCopy('auth',this)">Copy Authorization header</button>
      <button type="button" style="${btn}" onclick="coachAppleCopy('json',this)">Copy JSON body</button>
      <button type="button" style="${btn}" onclick="coachAppleDownload()">Download my setup file</button></div>` : '';
    const tokenBox = appleToken ? `<div style="font-size:13px;margin-top:8px">Your intake token (shown once, only here and in your own setup download — copy it into your Shortcut, or paste it when the installed Shortcut asks):<br/><code style="word-break:break-all">${E(appleToken)}</code><br/>Intake URL: <code style="word-break:break-all">${E(cp.intakeUrl || apple.intakeUrl || '')}</code><br/>Header: <code style="word-break:break-all">Authorization: ${E(cp.authorization || '')}</code><br/>JSON body: <code style="word-break:break-all">${E(cp.jsonBody || '')}</code></div>${copyRow}${qrBox}` : qrBox;
    const last = apple.lastSyncAt ? `<div style="font-size:12px;color:#6ee7b7;margin-top:6px">Last received from your Shortcut: ${E(new Date(apple.lastSyncAt).toLocaleString())}</div>`
      : apple.connected ? '<div style="font-size:12px;color:#8b95a5;margin-top:6px">Nothing received from your Shortcut yet — run it once, then tap Test sync.</div>' : '';
    const note = appleNote ? `<div role="status" style="font-size:13px;margin:6px 0">${E(appleNote)}</div>` : '';
    const honest = `<div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">${E(setup.honestNote || 'Apple Health has no web API, so your own iOS Shortcut sends daily sleep hours and steps.')} HRV is never stored, your token is stored only as a hash, and you can disconnect any time (that deletes token and aggregates).</div>
      <div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">${E(signed.note || '')}</div>
      <ol style="margin:8px 0 0 18px;font-size:13px;color:#d1d5db;line-height:1.6">${steps}</ol>`;
    if (!apple.connected) return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>🍎 Apple Health via Shortcut (optional)</b>${note}
      ${honest}
      <label style="display:block;font-size:13px;margin-top:8px"><input id="apple-consent" type="checkbox"/> ${E(apple.consentText || 'I consent to sending sleep hours and steps from Apple Health for my coaching')}</label>
      <button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px;margin-top:10px" onclick="coachAppleConnect()">1 · Get my Shortcut token</button>
      ${installBtn}
      <div id="apple-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div>${tokenBox}</div>`;
    return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>🍎 Apple Health Shortcut connected</b> <span style="font-size:12px;color:#8b95a5">(sleep/steps aggregates · token stored as hash · HRV never stored)</span>${note}
      <div style="font-size:13px;margin-top:6px">${E(aggLine(apple.aggregates))}</div>${last}
      ${honest}${tokenBox}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
      <a href="${E(links.runShortcut || 'shortcuts://')}" style="${btn};text-decoration:none;display:inline-block">▶ Run my Shortcut</a>
      <button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px" onclick="coachAppleTest()">Test sync</button>
      <button type="button" style="${btn}" onclick="coachAppleConnect()">New token (replaces the old one)</button>
      <button type="button" style="${btn}" onclick="coachAppleDisconnect()">Disconnect and delete</button></div>
      <div id="apple-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div></div>`;
  }

  function healthConnectCard() {
    if (!healthConnect) return '';
    const setup = hcSetup || healthConnect.setup || {};
    const steps = (setup.steps || healthConnect.instructions || []).map(x => `<li>${E(x)}</li>`).join('');
    const cp = setup.copyPaste || {};
    const qrBox = setup.qrSvg ? `<div style="margin-top:10px"><div style="background:#fff;display:inline-block;padding:6px;border-radius:8px;line-height:0" role="img" aria-label="QR code for Health Connect setup">${setup.qrSvg}</div><div style="font-size:11px;color:#8b95a5;margin-top:4px">On a computer? Scan with your Android phone camera to copy your own setup text. It contains your token — treat it like a password and do not share screenshots.</div></div>` : '';
    const copyRow = hcToken ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
      <button type="button" style="${btn}" onclick="coachHcCopy('token',this)">Copy token</button>
      <button type="button" style="${btn}" onclick="coachHcCopy('url',this)">Copy intake URL</button>
      <button type="button" style="${btn}" onclick="coachHcCopy('auth',this)">Copy Authorization header</button>
      <button type="button" style="${btn}" onclick="coachHcCopy('json',this)">Copy JSON body</button>
      <button type="button" style="${btn}" onclick="coachHcDownload()">Download my setup file</button></div>` : '';
    const tokenBox = hcToken ? `<div style="font-size:13px;margin-top:8px">Your intake token (shown once, only here and in your own setup download):<br/><code style="word-break:break-all">${E(hcToken)}</code><br/>Intake URL: <code style="word-break:break-all">${E(cp.intakeUrl || healthConnect.intakeUrl || '')}</code><br/>Header: <code style="word-break:break-all">Authorization: ${E(cp.authorization || '')}</code><br/>JSON body: <code style="word-break:break-all">${E(cp.jsonBody || '')}</code></div>${copyRow}${qrBox}` : '';
    const manual = hcToken ? `<div style="margin-top:10px"><label style="font-size:13px">Manual import (no automation app): paste one day as JSON, e.g. {"date":"2026-12-21","sleepHours":7.5,"readiness":80}<br/><textarea id="hc-manual" class="inp" rows="2" style="width:100%;margin-top:6px" aria-label="Manual Health Connect import JSON"></textarea></label>
      <button type="button" style="${btn};margin-top:6px" onclick="coachHcImport()">Import this day</button></div>` : '';
    const last = healthConnect.lastSyncAt ? `<div style="font-size:12px;color:#6ee7b7;margin-top:6px">Last received: ${E(new Date(healthConnect.lastSyncAt).toLocaleString())}</div>`
      : healthConnect.connected ? '<div style="font-size:12px;color:#8b95a5;margin-top:6px">Nothing received yet — run your automation (or manual import) once, then tap Test sync.</div>' : '';
    const note = hcNote ? `<div role="status" style="font-size:13px;margin:6px 0">${E(hcNote)}</div>` : '';
    const honest = `<div style="font-size:12px;color:#8b95a5;margin:4px 0 8px">${E(setup.honestNote || 'Android Health Connect has no web API, so your own Android automation sends daily sleep/readiness aggregates.')} HRV is never stored, your token is stored only as a hash, and you can disconnect any time (that deletes token and aggregates).</div>
      <ol style="margin:8px 0 0 18px;font-size:13px;color:#d1d5db;line-height:1.6">${steps}</ol>`;
    if (!healthConnect.connected) return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>🤖 Android Health Connect (optional)</b>${note}
      ${honest}
      <label style="display:block;font-size:13px;margin-top:8px"><input id="health-connect-consent" type="checkbox"/> ${E(healthConnect.consentText || 'I consent to sending sleep and readiness aggregates from Health Connect for my coaching')}</label>
      <button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px;margin-top:10px" onclick="coachHcConnect()">1 · Get my Health Connect token</button>
      <div id="health-connect-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div>${tokenBox}${manual}</div>`;
    return `<div class="card" style="padding:12px 16px;margin-top:12px"><b>🤖 Health Connect intake connected</b> <span style="font-size:12px;color:#8b95a5">(sleep/readiness aggregates · token stored as hash · HRV never stored)</span>${note}
      <div style="font-size:13px;margin-top:6px">${E(aggLine(healthConnect.aggregates))}</div>${last}
      ${honest}${tokenBox}${manual}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
      <button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px" onclick="coachHcTest()">Test sync</button>
      <button type="button" style="${btn}" onclick="coachHcConnect()">New token (replaces the old one)</button>
      <button type="button" style="${btn}" onclick="coachHcDisconnect()">Disconnect and delete</button></div>
      <div id="health-connect-msg" role="status" style="font-size:12px;color:#8b95a5;margin-top:6px"></div></div>`;
  }
  // The weekly plan: a supporter extra, sent on Monday to Discord or as a notification, and kept here to read.
  function planCard() {
    if (!plan || !plan.enabled) return '';
    if (!plan.supporter) return `<div class="card" style="padding:12px 16px;margin-top:12px;font-size:13px">📅 <b>Weekly plan</b> <span style="color:#8b95a5">· a supporter extra: every Monday, a plan for your week from your own numbers and the races you have on.</span></div>`;
    const last = plan.last ? `<div style="margin-top:8px;font-size:13px;white-space:pre-wrap;padding:8px 10px;border-radius:8px;background:rgba(255,255,255,.05)">${E(plan.last.text)}</div><div style="font-size:11px;color:#8b95a5;margin-top:3px">Week of ${E(plan.last.week)}</div>` : '<div style="font-size:12px;color:#8b95a5;margin-top:6px">Your first plan arrives next Monday morning.</div>';
    const ws = workouts && workouts.workouts && workouts.workouts.length ? `<div style="margin-top:10px"><b style="font-size:13px">Structured workouts</b>${workouts.workouts.map((w, i) => `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px;font-size:13px"><span>${E(['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][w.dayOffset] || '')} · ${E(w.name)} · ${E(w.steps.reduce((a, x) => a + x.minutes, 0))} min</span><button type="button" style="${btn}" onclick="coachZwo(${i})">Download .zwo</button>${workouts.pushed && workouts.pushed[i] ? '<span style="color:#6ee7b7">On Intervals calendar ✓</span>' : ''}</div>`).join('')}${adaptive && adaptive.connected && adaptive.calendarPush ? `<button type="button" class="btn-cyan" style="width:auto;padding:7px 16px;font-size:13px;margin-top:10px" onclick="coachPushIntervals()">Push to my Intervals calendar</button>` : '<div style="font-size:12px;color:#8b95a5;margin-top:8px">Downloads need no key. To push instead, connect Intervals.icu above and turn on calendar push.</div>'}</div>` : '';
    return `<div class="card" style="padding:12px 16px;margin-top:12px"><label style="font-size:13px"><input type="checkbox" ${plan.optIn ? 'checked' : ''} onchange="coachPlan(this.checked)"/> 📅 <b>Send me a weekly plan on Mondays</b></label>${last}${ws}</div>`;
  }
  // A gentle note, never a wall: open by itself only when the free allowance has run out.
  function support() {
    if (st.tier === 'supporter') return `<div class="card" style="padding:12px 16px;margin-top:12px;font-size:13px">⭐ Thank you for supporting the club. You are helping keep the coach running for everyone.${st.checkout ? ` <button type="button" class="btn" style="font-size:12px;padding:3px 10px;margin-left:6px" onclick="coachPortal()">Manage my subscription</button>` : ''}</div>${cost()}`;
    const out = st.remaining === 0 || st.ridesLeft === 0, link = st.checkout ? `<button type="button" class="btn-cyan" style="width:auto;padding:8px 18px;font-size:13px;margin-top:8px" onclick="coachSupport()">⭐ Become a supporter${st.price ? ' · £' + E(st.price) + ' a month' : ''}</button>` : st.payUrl ? `<a href="${E(st.payUrl)}" target="_blank" rel="noopener" class="btn-cyan" style="display:inline-block;width:auto;padding:8px 18px;font-size:13px;text-decoration:none;margin-top:8px">⭐ Become a supporter${st.price ? ' · £' + E(st.price) + ' a month' : ''}</a>` : '';
    return `<details class="card" ${out ? 'open' : ''} style="padding:12px 16px;margin-top:12px"><summary style="cursor:pointer;font-size:13px">⭐ Keep the coach going</summary><div style="font-size:13px;color:#d1d5db;margin-top:8px">The racing tools, results and the club wall are free for everyone, and always will be. The coach is the one thing that costs the club money each time it is used, so it has a free allowance and a bigger one for supporters.</div>
      <ul style="margin:8px 0 0 18px;font-size:13px;color:#d1d5db"><li>Free: ${E(st.limit)} questions a week and one ride explained a month</li><li>Supporters: up to ${E(st.supporterDaily)} questions a day, any number of rides explained, and a ⭐ by their name</li></ul>${link || '<div style="font-size:12px;color:#8b95a5;margin-top:8px">Supporter membership opens soon.</div>'}</details>${cost()}`;
  }
  function cost() {
    const t = st.transparency; if (!t) return '';
    return `<div style="font-size:12px;color:#8b95a5;margin-top:8px">This month the coach has cost the club about £${E(t.cost)}. ${E(t.supporters)} supporter${t.supporters === 1 ? '' : 's'} give about £${E(t.monthly)} a month. Thank you.</div>`;
  }
  // The answer carries the rider's allowance too, so the counts on the page stay right.
  const merge = d => { const { reply, ride: _ride, ...rest } = d; return { ...st, ...rest }; };
  async function ask(text) {
    if (busy || !text.trim()) return;
    const history = chat.slice(-6); chat.push({ role: 'user', content: text }); busy = true; render();
    try { const d = mode === 'club' ? await api('/api/coach/club', { message: text }) : await api('/api/coach/chat', { message: text, history }); chat.push({ role: 'assistant', content: d.reply || '⚠️ The coach had no answer that time. Please ask again.' }); st = merge(d); }
    catch (e) { chat.push({ role: 'assistant', content: '⚠️ ' + e.message }); }
    busy = false; render();
  }
  // Stripe's own page for changing the card or cancelling; it brings the rider back here.
  window.coachPortal = async () => { try { const d = await api('/api/support/portal', {}); if (d.url) location.href = d.url; } catch (e) { alert(e.message); } };
  window.coachSupport = async () => { try { const d = await api('/api/support/checkout', {}); if (d.url) location.href = d.url; } catch (e) { alert(e.message); } };
  window.coachMode = v => { mode = v === 'club' ? 'club' : 'coach'; render(); };
  window.coachRideMode = v => { rideMode = v === 'debrief' ? 'debrief' : 'training'; };
  window.coachStory = async () => {
    if (busy) return; busy = true; render();
    try { const d = await api('/api/coach/story', {}); chat.push({ role: 'assistant', content: d.reply }); st = merge(d); } catch (e) { chat.push({ role: 'assistant', content: '⚠️ ' + e.message }); }
    busy = false; render();
  };
  window.coachIntervalsConnect = async () => { const msg = document.getElementById('icu-msg'); try { msg.textContent = 'Checking with Intervals.icu…'; adaptive = await api('/api/coach/intervals/connect', { athleteId: document.getElementById('icu-athlete').value, apiKey: document.getElementById('icu-key').value, consent: document.getElementById('icu-consent').checked, shareLoadBand: document.getElementById('icu-share').checked, calendarPush: document.getElementById('icu-calendar').checked }); render(); } catch (e) { msg.textContent = '⚠️ ' + e.message; } };
  window.coachIntervalsPref = async (k, v) => { try { adaptive = await api('/api/coach/intervals/prefs', { [k]: v }); render(); } catch (e) { alert(e.message); } };
  window.coachIntervalsDisconnect = async () => { try { adaptive = await api('/api/coach/intervals/disconnect', {}); render(); } catch (e) { alert(e.message); } };
  window.coachZwiftConnect = async () => { const msg = document.getElementById('zwift-msg'); try { msg.textContent = 'Taking you to Zwift…'; const d = await api('/api/coach/zwiftlink/connect', { consent: document.getElementById('zwift-consent').checked }); if (d.authorizeUrl) { location.href = d.authorizeUrl; return; } zwift = d; zwiftNote = '✓ Your coach can now use your Zwift aggregates.'; render(); } catch (e) { msg.textContent = '⚠️ ' + e.message; } };
  window.coachZwiftSync = async () => { try { zwift = await api('/api/coach/zwiftlink/sync', {}); render(); } catch (e) { alert(e.message); } };
  window.coachZwiftRevoke = async () => { try { zwift = await api('/api/coach/zwiftlink/revoke-coach', {}); zwiftNote = 'Coach use of Zwift is off. Zwift stays connected for racing; tick the consent again any time to switch it back on.'; render(); } catch (e) { alert(e.message); } };
  window.coachZwiftDisconnect = async () => { if (!confirm('Disconnect Zwift entirely? Access is revoked at Zwift and your tokens and Zwift numbers are deleted.')) return; try { zwift = await api('/api/coach/zwiftlink/disconnect', {}); zwiftNote = 'Zwift disconnected. Access was revoked and stored tokens and numbers were deleted.'; render(); } catch (e) { alert(e.message); } };
  window.coachOuraConnect = async () => { const msg = document.getElementById('oura-msg'); try { msg.textContent = 'Taking you to Oura…'; const d = await api('/api/coach/oura/connect', { consent: document.getElementById('oura-consent').checked, version: oura && oura.consentVersion }); if (!d.authorizeUrl) throw new Error('Oura is not configured yet.'); location.href = d.authorizeUrl; } catch (e) { msg.textContent = '⚠️ ' + e.message; } };
  window.coachOuraDisconnect = async () => { try { oura = await api('/api/coach/oura/disconnect', {}); ouraNote = 'Oura disconnected. Stored tokens were deleted.'; render(); } catch (e) { alert(e.message); } };
  window.coachGarminConnect = async () => { const msg = document.getElementById('garmin-msg'); try { msg.textContent = 'Taking you to Garmin…'; const d = await api('/api/coach/garmin/connect', { consent: document.getElementById('garmin-consent').checked }); if (!d.authorizeUrl) throw new Error('Garmin is not configured yet.'); location.href = d.authorizeUrl; } catch (e) { msg.textContent = '⚠️ ' + e.message; } };
  window.coachGarminDisconnect = async () => { try { garmin = await api('/api/coach/garmin/disconnect', {}); garminNote = 'Garmin disconnected. Stored tokens and aggregates were deleted.'; render(); } catch (e) { alert(e.message); } };
  window.coachProviderConnect = async prov => { const label = prov === 'whoop' ? 'Whoop' : prov === 'polar' ? 'Polar' : 'Huawei Health'; const msg = document.getElementById(prov + '-msg'); try { msg.textContent = 'Taking you to ' + label + '…'; const d = await api('/api/coach/' + prov + '/connect', { consent: document.getElementById(prov + '-consent').checked }); if (!d.authorizeUrl) throw new Error(label + ' is not configured yet.'); location.href = d.authorizeUrl; } catch (e) { msg.textContent = '⚠️ ' + e.message; } };
  window.coachProviderSync = async prov => { try { const d = await api('/api/coach/' + prov + '/sync', {}); if (prov === 'whoop') whoop = d; else if (prov === 'polar') polar = d; else huawei = d; render(); } catch (e) { alert(e.message); } };
  window.coachProviderDisconnect = async prov => { try { const d = await api('/api/coach/' + prov + '/disconnect', {}); if (prov === 'whoop') { whoop = d; whoopNote = 'Whoop disconnected. Stored tokens and aggregates were deleted.'; } else if (prov === 'polar') { polar = d; polarNote = 'Polar disconnected. Stored tokens and aggregates were deleted.'; } else { huawei = d; huaweiNote = 'Huawei Health disconnected. Stored tokens and aggregates were deleted here; you can also revoke in Huawei Health privacy settings.'; } render(); } catch (e) { alert(e.message); } };
  window.coachAppleConnect = async () => { const msg = document.getElementById('apple-msg'); try { const box = document.getElementById('apple-consent'); const d = await api('/api/coach/apple-health/connect', { consent: box ? box.checked : true }); appleToken = d.token || ''; appleSetup = d.setup || null; appleNote = d.note || ''; apple = await api('/api/coach/apple-health'); render(); } catch (e) { if (msg) msg.textContent = '⚠️ ' + e.message; else alert(e.message); } };
  window.coachAppleDisconnect = async () => { try { apple = await api('/api/coach/apple-health/disconnect', {}); appleToken = ''; appleSetup = null; appleNote = 'Apple Health disconnected. Your token and aggregates were deleted.'; render(); } catch (e) { alert(e.message); } };
  // Copy buttons read from page memory only — the token is never put in an
  // HTML attribute or sent anywhere except the intake test ping below.
  window.coachAppleCopy = async (kind, el) => { const cp = (appleSetup && appleSetup.copyPaste) || {}; const text = { token: appleToken, url: cp.intakeUrl || (apple && apple.intakeUrl) || '', auth: 'Authorization: ' + (cp.authorization || ''), json: cp.jsonBody || '' }[kind] || ''; try { await navigator.clipboard.writeText(text); if (el) el.textContent = 'Copied ✓'; } catch (e) { alert('Copy failed — select the text above and copy it manually.'); } };
  window.coachAppleDownload = () => { const text = appleSetup && appleSetup.downloadText; if (!text) { alert('Get a token first — the setup file is made from your one-time token and is never stored by the club.'); return; } const blob = new Blob([text], { type: 'text/plain' }), a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'cryogen-apple-health-setup.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
  // Test sync: with the one-time token still on this page, ping the intake
  // (stores nothing). Otherwise re-read status and report last received.
  window.coachAppleTest = async () => { const msg = document.getElementById('apple-msg'); try { if (msg) msg.textContent = 'Testing…'; if (appleToken) { const r = await fetch((apple && apple.intakeUrl) || '/api/apple-health/intake', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + appleToken }, body: JSON.stringify({ test: true }) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); appleNote = '✓ ' + (d.detail || 'Test sync OK.'); } apple = await api('/api/coach/apple-health'); if (!appleToken) appleNote = apple.lastSyncAt ? '✓ Last received from your Shortcut: ' + new Date(apple.lastSyncAt).toLocaleString() + '. Run it again any time; new sleep/steps will replace today\'s.' : 'Nothing received yet. Run your Shortcut once (▶ Run my Shortcut), allow Health access if asked, then tap Test sync again. If it still fails, get a new token and paste it into the Shortcut.'; render(); } catch (e) { if (msg) msg.textContent = '⚠️ ' + e.message; else alert(e.message); } };

  window.coachHcConnect = async () => { const msg = document.getElementById('health-connect-msg'); try { const box = document.getElementById('health-connect-consent'); const d = await api('/api/coach/health-connect/connect', { consent: box ? box.checked : true }); hcToken = d.token || ''; hcSetup = d.setup || null; hcNote = d.note || ''; healthConnect = await api('/api/coach/health-connect'); render(); } catch (e) { if (msg) msg.textContent = '⚠️ ' + e.message; else alert(e.message); } };
  window.coachHcDisconnect = async () => { try { healthConnect = await api('/api/coach/health-connect/disconnect', {}); hcToken = ''; hcSetup = null; hcNote = 'Health Connect disconnected. Your token and aggregates were deleted.'; render(); } catch (e) { alert(e.message); } };
  window.coachHcCopy = async (kind, el) => { const cp = (hcSetup && hcSetup.copyPaste) || {}; const text = { token: hcToken, url: cp.intakeUrl || (healthConnect && healthConnect.intakeUrl) || '', auth: 'Authorization: ' + (cp.authorization || ''), json: cp.jsonBody || '' }[kind] || ''; try { await navigator.clipboard.writeText(text); if (el) el.textContent = 'Copied ✓'; } catch (e) { alert('Copy failed — select the text above and copy it manually.'); } };
  window.coachHcDownload = () => { const text = hcSetup && hcSetup.downloadText; if (!text) { alert('Get a token first — the setup file is made from your one-time token and is never stored by the club.'); return; } const blob = new Blob([text], { type: 'text/plain' }), a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'cryogen-health-connect-setup.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
  window.coachHcTest = async () => { const msg = document.getElementById('health-connect-msg'); try { if (msg) msg.textContent = 'Testing…'; if (hcToken) { const r = await fetch((healthConnect && healthConnect.intakeUrl) || '/api/health-connect/intake', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + hcToken }, body: JSON.stringify({ test: true }) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); hcNote = '✓ ' + (d.detail || 'Test sync OK.'); } healthConnect = await api('/api/coach/health-connect'); if (!hcToken) hcNote = healthConnect.lastSyncAt ? '✓ Last received: ' + new Date(healthConnect.lastSyncAt).toLocaleString() + '. Run your automation again any time.' : 'Nothing received yet. Run your automation once, then tap Test sync again. If it still fails, get a new token and update your automation.'; render(); } catch (e) { if (msg) msg.textContent = '⚠️ ' + e.message; else alert(e.message); } };
  window.coachHcImport = async () => { const msg = document.getElementById('health-connect-msg'); try { if (!hcToken) throw new Error('Get a token first — manual import uses your one-time token on this page.'); const body = JSON.parse(document.getElementById('hc-manual').value); const r = await fetch((healthConnect && healthConnect.intakeUrl) || '/api/health-connect/intake', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + hcToken }, body: JSON.stringify(body) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || ('HTTP ' + r.status)); hcNote = '✓ Imported. Sleep/readiness aggregates saved; HRV was not stored.'; healthConnect = await api('/api/coach/health-connect'); render(); } catch (e) { if (msg) msg.textContent = '⚠️ ' + e.message; else alert(e.message); } };
  window.coachZwo = async i => { try { const r = await fetch('/api/plan/workout.zwo?index=' + i, { headers: tttHeaders() }); if (!r.ok) throw new Error('HTTP ' + r.status); const blob = await r.blob(), a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = (workouts.workouts[i].name || 'cryogen-workout').replace(/[^a-z0-9]+/gi, '-') + '.zwo'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); } catch (e) { alert(e.message); } };
  window.coachPushIntervals = async () => { try { const d = await api('/api/plan/push-intervals', {}); workouts = await api('/api/plan/workouts'); alert(d.ok ? 'Pushed to your Intervals calendar.' : 'Some workouts could not be pushed; the ones already there were not duplicated.'); render(); } catch (e) { alert(e.message); } };
  window.coachPlan = async on => { try { plan = { ...plan, ...(await api('/api/plan/optin', { on })) }; } catch (e) { alert(e.message); plan = await api('/api/plan').catch(() => plan); } render(); };
  window.coachOpen = open;
  window.coachSend = () => { const b = document.getElementById('coach-q'); if (b) { const v = b.value; b.value = ''; ask(v); } };
  window.coachAsk = q => ask(q);
  window.coachConsent = async on => { try { st = await api('/api/coach/consent', { on }); if (!on) chat = []; render(); } catch (e) { alert(e.message); } };
  window.coachRide = async input => {
    const f = input.files[0], msg = document.getElementById('coach-ride-msg'); if (!f) return;
    try {
      msg.textContent = 'Reading the file…'; const p = FitParse.parse(await f.arrayBuffer());
      if (p.samples.t.length < 120) throw new Error('That ride is too short to look at.');
      msg.textContent = 'The coach is looking at it…'; busy = true;
      const d = await api('/api/coach/ride', { samples: p.samples, question: '', mode: rideMode });
      ride = d.ride; chat.push({ role: 'assistant', content: d.reply }); st = merge(d);
    } catch (e) { chat.push({ role: 'assistant', content: '⚠️ ' + e.message }); }
    busy = false; render();
  };
})();
