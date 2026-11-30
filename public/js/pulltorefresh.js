'use strict';
// Pull down to refresh (the mobile-app habit), for the installed app only: a home-screen app has no browser bar and so no reload button, while in a normal
// browser tab the browser already does this itself. Drag down from the very top of the page and let go past the line to reload. It stays out of the way of a
// scrolling list, an open dialog, a text box and a sideways swipe.
(function () {
  const standalone = () => { try { return !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true; } catch (e) { return false; } };
  const LINE = 90;
  let y0 = null, x0 = 0, pull = 0, bar = null;
  const scrolled = el => { for (let n = el; n && n !== document.body; n = n.parentElement) if (n.scrollTop > 0) return true; return false; };
  const blocked = t => !!(t.closest && t.closest('input,textarea,select,[role=dialog],#qf,#kbd-help,.modal'));
  const draw = () => {
    if (!bar) { bar = document.createElement('div'); bar.setAttribute('aria-hidden', 'true'); bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9995;height:0;display:flex;align-items:flex-end;justify-content:center;pointer-events:none;overflow:hidden;color:#fff;font-size:12px;background:rgba(15,23,42,.92)'; document.body.appendChild(bar); }
    bar.style.height = Math.min(pull, LINE + 20) + 'px'; bar.textContent = pull >= LINE ? '↻ Let go to refresh' : '↓ Pull to refresh';
  };
  const clear = () => { pull = 0; if (bar) { bar.remove(); bar = null; } };
  function start() {
    if (!standalone()) return;
    document.addEventListener('touchstart', e => { y0 = null; if (e.touches.length !== 1 || window.scrollY > 0 || blocked(e.target) || scrolled(e.target)) return; y0 = e.touches[0].clientY; x0 = e.touches[0].clientX; }, { passive: true });
    document.addEventListener('touchmove', e => {
      if (y0 === null) return; const dy = e.touches[0].clientY - y0, dx = Math.abs(e.touches[0].clientX - x0);
      if (dy <= 0 || dx > dy || window.scrollY > 0) { y0 = null; clear(); return; }
      pull = dy * 0.5; draw();
    }, { passive: true });
    document.addEventListener('touchend', () => { const go = y0 !== null && pull >= LINE; y0 = null; clear(); if (go) location.reload(); }, { passive: true });
    document.addEventListener('touchcancel', () => { y0 = null; clear(); }, { passive: true });
  }
  window.PullToRefresh = { start, standalone, LINE };
  window.addEventListener('load', () => setTimeout(start, 500));
})();
