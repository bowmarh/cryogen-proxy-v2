'use strict';
// 🌙 Quiet hours in My Profile (the Slack / WhatsApp idea): a window in the rider's own time zone when the club sends no automatic messages.
(function () {
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } };
  async function render(slot) {
    if (typeof role === 'undefined' || role !== 'member') return;
    let host = slot.nextElementSibling; if (!host || host.id !== 'quiet-card') { host = document.createElement('div'); host.id = 'quiet-card'; host.style.marginTop = '10px'; slot.after(host); }
    let q; try { const r = await fetch('/api/me/quiet', { headers: hdr() }); if (!r.ok) return; q = await r.json(); } catch (e) { return; }
    host.innerHTML = `<div class="card" style="padding:14px 16px"><div style="font-weight:800;margin-bottom:6px">🌙 Quiet hours</div>
      <label style="display:flex;gap:8px;align-items:center;font-size:13px;cursor:pointer"><input type="checkbox" id="qh-on" ${q.on ? 'checked' : ''}/> Don't send me automatic messages between</label>
      <div style="display:flex;gap:8px;align-items:center;margin:8px 0 0 24px;font-size:13px"><input type="time" id="qh-from" aria-label="Quiet hours start" class="inp" style="width:auto" value="${q.from}"/> and <input type="time" id="qh-to" aria-label="Quiet hours end" class="inp" style="width:auto" value="${q.to}"/> <span style="color:#8b95a5;font-size:11px">${q.zone && q.zone !== 'UTC' ? q.zone + ' time' : 'UTC, not your own time yet: set your time zone on the Home page first'}</span></div>
      <div style="font-size:11px;color:#8b95a5;margin:6px 0 0 24px">Messages that would arrive in these hours are skipped, not saved for later. Race-day alerts you ask for yourself are not affected.</div>
      <div style="margin-top:10px"><button type="button" id="qh-save" class="btn-cyan">Save</button> <span id="qh-msg" style="font-size:12px;color:#10B981"></span></div></div>`;
    let away = { until: '' }; try { const ar = await fetch('/api/me/away', { headers: hdr() }); if (ar.ok) away = await ar.json(); } catch (e) { /* skip */ }
    const ac = document.createElement('div'); ac.className = 'card'; ac.style.cssText = 'padding:14px 16px;margin-top:10px';
    ac.innerHTML = `<div style="font-weight:800;margin-bottom:6px">🏖️ Away mode</div><div style="font-size:13px">${away.until ? `You're away until <b>${away.until}</b>. No automatic messages until then.` : 'Going away or taking a break? Pick the date you are back and the club will send no automatic messages until then.'}</div>
      <div style="margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input type="date" id="aw-until" aria-label="Away until" class="inp" style="width:auto" value="${away.until}"/> <button type="button" id="aw-save" class="btn-cyan">${away.until ? 'Update' : 'Set away'}</button>${away.until ? ' <button type="button" id="aw-off" class="btn-cyan">I\'m back</button>' : ''} <span id="aw-msg" style="font-size:12px;color:#f87171"></span></div>`;
    host.appendChild(ac);
    const setAway = async v => { const r = await fetch('/api/me/away', { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify({ until: v }) }); const d = await r.json().catch(() => ({})); if (r.ok) render(slot); else ac.querySelector('#aw-msg').textContent = d.error || 'Could not save.'; };
    ac.querySelector('#aw-save').onclick = () => setAway(ac.querySelector('#aw-until').value);
    const off = ac.querySelector('#aw-off'); if (off) off.onclick = () => setAway('');
    host.querySelector('#qh-save').onclick = async () => {
      const m = host.querySelector('#qh-msg');
      const r = await fetch('/api/me/quiet', { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify({ on: host.querySelector('#qh-on').checked, from: host.querySelector('#qh-from').value, to: host.querySelector('#qh-to').value, zone: zone() }) });
      const d = await r.json().catch(() => ({})); m.style.color = r.ok ? '#10B981' : '#f87171'; m.textContent = r.ok ? '✓ Saved' : (d.error || 'Could not save.'); if (r.ok) setTimeout(() => render(slot), 800);
    };
  }
  function scan() { document.querySelectorAll('.discord-slot').forEach(s => { if (!s.dataset.qh) { s.dataset.qh = '1'; render(s); } }); }
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan); else scan();
})();
