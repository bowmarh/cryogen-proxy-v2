'use strict';
// 🧭 Mentoring on Home: experienced members volunteer, a newer rider asks (or picks a mentor), the mentor accepts or passes.
// An accepted match becomes a buddy pair on the community desk. Staff see open requests with suggested mentors and can match them.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  const staff = () => typeof role !== 'undefined' && (role === 'admin' || role === 'mod');
  const post = (path, body) => fetch(path, { method: 'POST', headers: { ...hdr(), 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) { alert(d.error || 'That did not work. Please try again.'); return null; } return d; });
  let busy = false, open = false;
  const chips = (topics, name, on = []) => topics.map((t, i) => `<label style="display:inline-flex;gap:4px;align-items:center;font-size:12px;margin:2px 8px 2px 0"><input type="checkbox" name="${name}" value="${E(t)}" ${on.includes(t) ? 'checked' : ''}/>${E(t)}</label>`).join('');
  const picked = (b, name) => [...b.querySelectorAll(`input[name="${name}"]:checked`)].map(x => x.value);
  const tags = t => (t || []).map(x => `<span style="font-size:10px;border:1px solid rgba(255,255,255,0.15);border-radius:8px;padding:1px 6px;margin-right:4px">${E(x)}</span>`).join('');
  function box() { const page = document.getElementById('page-dashboard'); if (!page) return null; let b = document.getElementById('mentoring'); if (!b) { b = document.createElement('div'); b.id = 'mentoring'; b.className = 'card'; b.style.margin = '12px 0'; page.appendChild(b); } return b; }
  async function load() {
    const b = box(); if (!b || busy || typeof role === 'undefined' || !(role === 'member' || staff())) return; busy = true;
    try {
      const r = await fetch('/api/mentoring', { headers: hdr() }); if (!r.ok) { b.style.display = 'none'; return; } const d = await r.json(); b.style.display = '';
      const me = d.me || {}; let h = '<h3 style="margin:0">🧭 Mentoring</h3>';
      // Thanks go through the club's shout-outs (the Strava kudos idea), so they show on the shout-out wall.
      if (me.buddy) h += `<div style="font-size:13px;margin:8px 0">🤝 Your mentor is <b>${E(me.buddy.name)}</b>. Say hello in Discord and plan your first ride together. <a href="#" data-thank="${E(me.buddy.zwid)}|${E(me.buddy.name)}" style="color:var(--accent)">🙏 Say thanks</a></div>`;
      (me.mentees || []).forEach(x => h += `<div style="font-size:13px;margin:8px 0">🤝 You are mentoring <b>${E(x.name)}</b>. <a href="#" data-thank="${E(x.zwid)}|${E(x.name)}" style="color:var(--accent)">👏 Cheer them on</a></div>`);
      if (me.helped) h += `<div style="font-size:13px;margin:8px 0">🏅 You have helped <b>${me.helped}</b> rider${me.helped === 1 ? '' : 's'} through their first rides. Thank you!</div>`;
      (me.incoming || []).forEach(x => h += `<div style="margin:8px 0;padding:8px;border:1px solid var(--accent);border-radius:8px;font-size:13px"><b>${E(x.name)}</b> asked you to be their mentor${x.wants ? `: “${E(x.wants)}”` : ''}<div>${tags(x.topics)}</div><div style="margin-top:6px"><button type="button" class="btn" data-acc="${E(x.zwid)}">Accept</button> <button type="button" class="btn" data-dec="${E(x.zwid)}">Not now</button></div></div>`);
      if (role === 'member' && !me.buddy) {
        if (me.request) h += `<div style="font-size:13px;margin:8px 0">⏳ Your request is in${me.request.to ? ` with <b>${E(me.request.to)}</b>` : ': staff will match you with a mentor'}. <a href="#" data-cancel style="color:var(--accent)">Cancel it</a></div>`;
        else h += `<details style="margin:8px 0"><summary style="cursor:pointer;font-size:13px">Ask for a mentor</summary><div style="margin-top:6px"><input id="mn-w" class="inp" maxlength="200" aria-label="What would you like help with?" placeholder="What would you like help with?" style="width:100%"/><div style="margin:6px 0">${chips(d.topics, 'mn-rt')}</div>${d.mentors.length ? `<select id="mn-to" class="inp" aria-label="Choose a mentor" style="margin-right:6px"><option value="">Let staff match me</option>${d.mentors.map(m => `<option value="${E(m.zwid)}">${E(m.name)} · ${E(m.topics.join(', '))}</option>`).join('')}</select>` : ''}<button type="button" class="btn" id="mn-ask">Send request</button></div></details>`;
      }
      if (role === 'member') {
        const mm = me.mentor;
        h += `<details style="margin:8px 0" ${open ? 'open' : ''}><summary style="cursor:pointer;font-size:13px">${mm ? (mm.paused ? 'Your mentor profile (paused)' : 'Your mentor profile') : 'Volunteer as a mentor'}</summary><div style="margin-top:6px"><input id="mn-a" class="inp" maxlength="200" aria-label="About you" placeholder="A line about you and how you can help" value="${E(mm ? mm.about : '')}" style="width:100%"/><div style="margin:6px 0">${chips(d.topics, 'mn-vt', mm ? mm.topics : [])}</div>Riders at once: <select id="mn-m" class="inp" aria-label="How many riders at once" style="width:auto">${[1, 2, 3].map(n => `<option ${mm && mm.max === n ? 'selected' : ''}>${n}</option>`).join('')}</select> <label style="font-size:12px"><input type="checkbox" id="mn-p" ${mm && mm.paused ? 'checked' : ''}/> Pause</label> <button type="button" class="btn" id="mn-vol">Save</button>${mm ? ' <a href="#" data-wd style="font-size:11px;color:#f87171">Stop mentoring</a>' : ''}</div></details>`;
        if (!me.buddy && !me.request && !d.mentors.length) h += '<div style="font-size:12px;color:#8b95a5">No mentors are free right now. Ask anyway and staff will find you one.</div>';
      }
      if (d.staff) {
        h += `<details style="margin:8px 0"><summary style="cursor:pointer;font-size:13px">Staff: ${d.staff.open.length} open request${d.staff.open.length === 1 ? '' : 's'} · ${d.staff.mentors.length} mentor${d.staff.mentors.length === 1 ? '' : 's'}</summary>${d.staff.open.map(x => `<div style="margin:6px 0;font-size:13px"><b>${E(x.name)}</b>${x.to ? ' (asked a mentor)' : ''}: ${E(x.wants)} ${tags(x.topics)}<div>${x.suggest.map(s => `<button type="button" class="btn" data-match="${E(x.zwid)}|${E(s.zwid)}">Match with ${E(s.name)}${s.shared ? ` (${s.shared} shared)` : ''}</button> `).join('') || '<span style="font-size:11px;color:#8b95a5">no free mentor</span>'}</div></div>`).join('')}${d.staff.mentors.map(m => `<div style="font-size:12px;color:#9ca3af">${E(m.name)} · ${m.load}/${m.max}${m.paused ? ' · paused' : ''}</div>`).join('')}</details>`;
      }
      b.innerHTML = h;
      const run = async (p, body) => { if (await post(p, body)) { busy = false; load(); } };
      b.querySelectorAll('[data-thank]').forEach(a => a.onclick = async ev => { ev.preventDefault(); const [to, name] = a.dataset.thank.split('|'), msg = prompt('A few words for ' + name + ':', ''); if (msg && await post('/api/me/shoutouts', { to, msg })) alert('Sent! ' + name + ' will see it on the shout-out wall.'); });
      b.querySelectorAll('[data-acc]').forEach(x => x.onclick = () => run('/api/mentoring/accept', { mentee: x.dataset.acc }));
      b.querySelectorAll('[data-dec]').forEach(x => x.onclick = () => run('/api/mentoring/decline', { mentee: x.dataset.dec }));
      b.querySelectorAll('[data-match]').forEach(x => x.onclick = () => { const [mentee, mentor] = x.dataset.match.split('|'); run('/api/mentoring/accept', { mentee, mentor }); });
      const c = b.querySelector('[data-cancel]'); if (c) c.onclick = ev => { ev.preventDefault(); run('/api/mentoring/request/cancel'); };
      const w = b.querySelector('[data-wd]'); if (w) w.onclick = ev => { ev.preventDefault(); if (confirm('Stop mentoring? Riders you already look after stay paired.')) run('/api/mentoring/withdraw'); };
      const ask = document.getElementById('mn-ask'); if (ask) ask.onclick = () => run('/api/mentoring/request', { wants: document.getElementById('mn-w').value, topics: picked(b, 'mn-rt'), to: (document.getElementById('mn-to') || {}).value || '' });
      const vol = document.getElementById('mn-vol'); if (vol) vol.onclick = () => run('/api/mentoring/volunteer', { about: document.getElementById('mn-a').value, topics: picked(b, 'mn-vt'), max: document.getElementById('mn-m').value, paused: document.getElementById('mn-p').checked });
    } catch (e) { /* page stays as it was */ } finally { busy = false; }
  }
  function start() { const p = document.getElementById('page-dashboard'); if (!p) return; new MutationObserver(() => { if (p.classList.contains('active')) load(); }).observe(p, { attributes: true, attributeFilter: ['class'] }); setTimeout(load, 2600); setTimeout(load, 6400); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
