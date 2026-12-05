'use strict';
// 📸 Ride photos on the Social Rides page: a member who rode picks a photo (shrunk here to about 1000px), adds a line, and everyone signed in sees the recent ones.
(function () {
  const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hdr = () => (typeof tttHeaders === 'function' ? tttHeaders() : {});
  let busy = false;
  function box() {
    const page = document.getElementById('page-rides'); if (!page) return null;
    let b = document.getElementById('ridephotos'); if (!b) { b = document.createElement('div'); b.id = 'ridephotos'; b.className = 'card'; b.style.marginTop = '16px'; page.appendChild(b); } return b;
  }
  function shrink(file) {
    return new Promise((ok, no) => {
      const url = URL.createObjectURL(file), im = new Image();
      im.onload = () => { const k = Math.min(1, 1000 / Math.max(im.width, im.height)), c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url); let q = 0.8, d = c.toDataURL('image/jpeg', q); while (d.length > 200000 && q > 0.3) { q -= 0.1; d = c.toDataURL('image/jpeg', q); } ok(d); };
      im.onerror = () => no(new Error('That file is not a photo.')); im.src = url;
    });
  }
  async function load() {
    const b = box(); if (!b || typeof role === 'undefined' || role !== 'member' || busy) { if (b && role !== 'member') b.style.display = 'none'; return; }
    busy = true;
    try {
      const r = await fetch('/api/rides/photos', { headers: hdr() }); if (!r.ok) { b.style.display = 'none'; return; } const d = await r.json(); b.style.display = '';
      const form = d.canAdd.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0"><select id="rp-ride" aria-label="Which ride">${d.canAdd.map(x => `<option value="${E(x.id)}">${E(x.title)} (${E(x.date)})</option>`).join('')}</select><input id="rp-cap" maxlength="140" placeholder="A line about the ride (optional)" style="flex:1;min-width:160px"><label class="chip" style="cursor:pointer">📷 Choose photo<input id="rp-file" type="file" accept="image/*" style="display:none"></label></div><div id="rp-msg" role="status" class="sub"></div>` : '<p class="sub">Photos can be added by riders who were on a ride in the last 30 days.</p>';
      b.innerHTML = `<h3 style="margin:0 0 4px">📸 Ride photos</h3>${form}<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px">${d.photos.map(p => `<figure style="margin:0"><img src="${E(p.img)}" alt="${E(p.caption || 'Ride photo')}" loading="lazy" style="width:100%;border-radius:8px"><figcaption class="sub" style="font-size:12px">${E(p.name)} · ${E(p.title)}${p.caption ? '<br>' + E(p.caption) : ''}${p.mine || role === 'admin' ? ` <a href="#" data-rm="${E(p.id)}">remove</a>` : ''}</figcaption></figure>`).join('') || '<p class="sub">No photos yet. Be the first!</p>'}</div>`;
      const f = document.getElementById('rp-file');
      if (f) f.onchange = async () => { const m = document.getElementById('rp-msg'); try { m.textContent = 'Sending…'; const img = await shrink(f.files[0]); const x = await fetch('/api/rides/photos', { method: 'POST', headers: { 'Content-Type': 'application/json', ...hdr() }, body: JSON.stringify({ rideId: document.getElementById('rp-ride').value, caption: document.getElementById('rp-cap').value, img }) }); const j = await x.json(); if (!x.ok) throw new Error(j.error || 'Could not add it.'); busy = false; load(); } catch (e) { m.textContent = e.message; } };
      b.querySelectorAll('[data-rm]').forEach(a => a.onclick = async ev => { ev.preventDefault(); await fetch('/api/rides/photos/remove', { method: 'POST', headers: { 'Content-Type': 'application/json', ...hdr() }, body: JSON.stringify({ id: a.dataset.rm }) }); busy = false; load(); });
    } catch (e) { /* the page stays as it was */ } finally { busy = false; }
  }
  const page = () => document.getElementById('page-rides');
  function start() { const p = page(); if (!p) return; new MutationObserver(() => { if (p.classList.contains('active')) load(); }).observe(p, { attributes: true, attributeFilter: ['class'] }); if (p.classList.contains('active')) load(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
