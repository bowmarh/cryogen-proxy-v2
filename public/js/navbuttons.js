'use strict';
// Back and Forward buttons in the header, so moving between pages never needs the browser's own buttons (handy in an installed app on a phone or iPad).
// navhelp.js stamps each page visit with a number (history.state.n); here that number tells whether there is a page before or after this one.
(function () {
  const cur = () => (history.state && history.state.n) || 0;
  function enable(b, on) { b.disabled = !on; b.style.opacity = on ? '1' : '0.35'; b.style.cursor = on ? 'pointer' : 'default'; }
  function paint() {
    const back = document.getElementById('nav-back'), fwd = document.getElementById('nav-fwd'); if (!back || !fwd) return;
    enable(back, cur() > 0); enable(fwd, cur() < (window.__navMax || 0));
  }
  function mount() {
    const tools = document.getElementById('hdr-tools'); if (!tools || document.getElementById('nav-back')) return;
    const mk = (id, text, label, fn) => { const b = document.createElement('button'); b.id = id; b.type = 'button'; b.textContent = text; b.title = label; b.setAttribute('aria-label', label); b.onclick = fn; b.setAttribute('style', 'padding:5px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:6px;color:#e5e7eb;font-size:13px;font-weight:700'); return b; };
    const wrap = document.createElement('span'); wrap.id = 'nav-btns'; wrap.setAttribute('style', 'display:inline-flex;gap:4px');
    wrap.appendChild(mk('nav-back', '◀ Back', 'Go back to the page before', () => history.back()));
    wrap.appendChild(mk('nav-fwd', 'Forward ▶', 'Go forward again', () => history.forward()));
    tools.insertBefore(wrap, tools.firstChild); paint();
  }
  window.addEventListener('popstate', () => setTimeout(paint, 0));
  const orig = history.pushState; history.pushState = function () { const r = orig.apply(this, arguments); setTimeout(paint, 0); return r; };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  setTimeout(mount, 1500);
})();
