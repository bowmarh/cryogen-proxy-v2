'use strict';
// Simple / Detailed view. Simple keeps the everyday pages (home, this week, my profile, the racing series, rides and events) and hides
// the rest of the menu, the page help strips and the extra home charts. Detailed is everything. Kept in this browser only.
(function () {
  const KEY = 'view', CORE = ['dashboard', 'week', 'upgrade', 'profile', 'mydetails', 'zrl', 'ttt', 'ladder', 'drs', 'events', 'rides'];
  const get = () => { try { return localStorage.getItem(KEY) === 'simple' ? 'simple' : 'detailed'; } catch (e) { return 'detailed'; } };
  function css() {
    if (document.getElementById('view-css')) return;
    const keep = CORE.map(id => `:not([onclick*="showTab('${id}'"])`).join('');
    const s = document.createElement('style'); s.id = 'view-css';
    s.textContent = `html[data-view="simple"] #main-nav .navbtn${keep}:not(#view-more){display:none!important}
html[data-view="simple"] #main-nav .navgroup{display:none!important}
html[data-view="simple"] .pagehelp,html[data-view="simple"] #page-help,html[data-view="simple"] [data-card="charts"],html[data-view="simple"] [data-card="leaders"]{display:none!important}
html[data-view="simple"] main{line-height:1.6}
html[data-view="simple"] .card{padding-top:18px;padding-bottom:18px}
#view-more{display:none}html[data-view="simple"] #view-more{display:block}`;
    document.head.appendChild(s);
  }
  function label() { const b = document.getElementById('view-btn'); if (b) { const simple = get() === 'simple'; b.textContent = simple ? '👁 Simple' : '👁 Detailed'; b.setAttribute('aria-pressed', String(simple)); b.title = simple ? 'Showing the simple view. Tap for everything.' : 'Showing everything. Tap for the simple view.'; } }
  function apply() { document.documentElement.dataset.view = get(); label(); }
  function set(v) { try { localStorage.setItem(KEY, v); } catch (e) { /* not saved */ } apply(); try { if (typeof showTab === 'function' && v === 'simple') { const a = document.querySelector('#main-nav .navbtn.active'); if (a && getComputedStyle(a).display === 'none') showTab('dashboard', document.querySelector('#main-nav .navbtn')); } } catch (e) { /* stays */ } }
  function mount() {
    css();
    const tools = document.getElementById('hdr-tools');
    if (tools && !document.getElementById('view-btn')) {
      const b = document.createElement('button'); b.id = 'view-btn'; b.type = 'button'; b.setAttribute('style', 'padding:5px 12px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:6px;color:#9ca3af;font-size:11px');
      b.onclick = () => set(get() === 'simple' ? 'detailed' : 'simple'); tools.insertBefore(b, tools.firstChild);
    }
    const nav = document.getElementById('main-nav');
    if (nav && !document.getElementById('view-more')) { const m = document.createElement('button'); m.id = 'view-more'; m.className = 'navbtn'; m.type = 'button'; m.textContent = '➕ Show all pages'; m.onclick = () => set('detailed'); nav.appendChild(m); }
    apply();
  }
  window.viewMode = { get, set };
  apply();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
