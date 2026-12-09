'use strict';
// ⚡ "Is this ride for me?": reads a pace such as "2.5–3.2 w/kg" and compares it with the rider's own steady power per kilo.
(function () {
  function parse(text) {
    const m = String(text || '').match(/(\d+(?:\.\d+)?)\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?)/i) || String(text || '').match(/(\d+(?:\.\d+)?)/); if (!m) return null;
    const a = Number(m[1]), b = m[2] !== undefined ? Number(m[2]) : a; if (!(a > 0 && a < 8 && b > 0 && b < 8)) return null; return { lo: Math.min(a, b), hi: Math.max(a, b) };
  }
  function match(text, wkg) {
    const r = parse(text); if (!r || !(wkg > 0)) return null;
    if (wkg > r.hi + 0.3) return { state: 'easy', label: 'Easier than your level' };
    if (wkg < r.lo - 0.3) return { state: 'hard', label: 'Harder than your level' };
    return { state: 'fit', label: 'Right for your level' };
  }
  window.paceMatch = { parse, match };
  let wkg = null, asked = false;
  async function me() { if (asked) return wkg; asked = true; try { if (typeof role === 'undefined' || role !== 'member') return null; const r = await fetch('/api/me/pace', { headers: typeof tttHeaders === 'function' ? tttHeaders() : {} }); if (r.ok) wkg = (await r.json()).wkg; } catch (e) { /* no badge */ } return wkg; }
  async function badge() {
    const w = await me(); if (!w) return;
    document.querySelectorAll('[data-pace]').forEach(el => { if (el.dataset.pm) return; const m = match(el.dataset.pace, w); el.dataset.pm = '1'; if (!m) return;
      const c = { fit: '#34d399', easy: '#fbbf24', hard: '#f87171' }[m.state]; el.insertAdjacentHTML('beforeend', ` <b style="color:${c}">· ${m.label}</b>`); });
  }
  new MutationObserver(() => badge()).observe(document.documentElement, { childList: true, subtree: true });
})();
