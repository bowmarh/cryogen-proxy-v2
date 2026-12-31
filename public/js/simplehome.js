// Simpler Home for riders (not staff): the next step first, the club's numbers tucked away, settings labelled as settings.
// It only rearranges and hides what is already on the page; nothing here loads or changes data.
(function () {
  const isMember = () => (window.role || sessionStorage.getItem('role')) === 'member';
  function tidy() {
    if (!isMember()) return;
    const page = document.getElementById('page-dashboard'); if (!page) return;
    // 1. Hide the extras above the sign-up card: the "member page" card (the menu covers it; the club's own welcome line stays).
    for (const id of ['site-card']) { const e = document.getElementById(id); if (e) e.style.display = 'none'; }
    // 2. The club's numbers, leaderboard and charts: hidden behind one button instead of a long scroll before anything else.
    //    They stay in place (so Customise can still order and hide them); a class on the page folds and unfolds them.
    if (!document.getElementById('club-stats-toggle')) {
      const h = [...page.children].find(e => e.tagName === 'H2' && /Team Overview/.test(e.textContent));
      if (h) {
        if (!document.getElementById('simple-css')) { const st = document.createElement('style'); st.id = 'simple-css'; st.textContent = '#page-dashboard.stats-folded [data-card], #page-dashboard.stats-folded .stat4, #page-dashboard.stats-folded .team-overview-head{display:none !important}'; document.head.appendChild(st); }
        const hp = h.nextElementSibling; h.classList.add('team-overview-head'); if (hp && hp.tagName === 'P') hp.classList.add('team-overview-head');
        const b = document.createElement('button'); b.type = 'button'; b.id = 'club-stats-toggle'; b.className = 'btn'; b.style.cssText = 'margin:6px 0 20px;font-weight:800;font-size:14px;padding:10px 16px';
        const set = folded => { page.classList.toggle('stats-folded', folded); b.textContent = folded ? '📊 Show the club in numbers' : '📊 Hide the club in numbers'; b.setAttribute('aria-expanded', String(!folded)); };
        b.onclick = () => set(!page.classList.contains('stats-folded'));
        h.before(b); set(true);
      }
    }
  }
  // 3. Settings on the account page get a plain label, so they are not mistaken for membership steps.
  function labelSettings() {
    if (!isMember()) return;
    for (const c of document.querySelectorAll('.page.active .card')) {
      if (/^\s*💬\s*Discord messages/.test(c.textContent) && !document.getElementById('settings-label')) {
        const l = document.createElement('h3'); l.id = 'settings-label'; l.style.cssText = 'margin:22px 0 8px;font-size:16px'; l.textContent = '⚙️ Your settings'; c.before(l);
      }
    }
  }
  const run = () => { try { tidy(); labelSettings(); } catch (e) { /* cosmetic only */ } };
  new MutationObserver(run).observe(document.body, { childList: true, subtree: true });
  document.addEventListener('DOMContentLoaded', run); run();
})();
