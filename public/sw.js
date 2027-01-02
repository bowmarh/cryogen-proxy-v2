// The club dashboard as an installable app. It keeps the page and its scripts so the app opens when the network is down, and still fetches them
// fresh first whenever the network is up, so a new deploy shows straight away. Nothing from /api/ is ever kept: a rider's data is not stored by the worker.
//
// WARNING — bump SHELL_VERSION on EVERY change to the page or any shell script, and update the matching ?v=<version> on every <script src>
// in public/index.html and public/cadence-coach.html to the same number (test/pwa.test.js enforces that they match). The Hostinger CDN serves
// .js files with Cache-Control: public, max-age=604800 whatever the app sends, so an unversioned script URL can stay stale on a device for
// seven days; a new ?v= is a new URL, which no cache has seen. Forgetting the bump is how a wearable card once stayed stale after its deploy.
const SHELL_VERSION = '119';
const CACHE = 'cryogen-shell-v' + SHELL_VERSION;
const SHELL = ['/', '/manifest.json', '/icon-192.png', '/icon-512.png', '/logo.png', '/js/app.js', '/js/staff.js', '/js/errors.js', '/js/ui.js', '/js/viewmode.js',
  '/js/navbuttons.js', '/js/undotoast.js', '/js/polls.js', '/js/pacematch.js', '/js/rideideas.js', '/js/slots.js', '/js/mentoring.js', '/js/partners.js', '/js/ridegoal.js', '/js/ridecheckin.js',
  '/js/notices.js', '/js/quiethours.js', '/js/pins.js', '/js/interest.js', '/js/clubcal.js', '/js/captainpick.js', '/js/ridephotos.js', '/js/fit.js', '/js/coach.js', '/js/support.js', '/js/aistaff.js',
  '/js/studio.js', '/js/mailui.js', '/js/aidesk.js', '/js/control.js', '/js/captain.js', '/js/mydetails.js', '/js/planui.js', '/js/referral.js', '/js/feedback.js',
  '/js/investigate.js', '/js/whatsnew.js', '/js/tabbar.js', '/js/pagehelp.js', '/js/tour.js', '/js/zrllinks.js', '/js/bell.js', '/js/streamsui.js', '/js/myplace.js',
  '/js/milestones.js', '/js/today.js', '/js/shortcuts.js', '/js/pulltorefresh.js', '/js/pairfit.js', '/js/pairui.js', '/js/caselogui.js', '/js/privacyui.js', '/js/membercards.js',
  '/js/clubstatsui.js', '/js/calendar-settings.js', '/js/authui.js', '/js/staysignedin.js', '/js/tablefilter.js', '/js/quickfind.js', '/js/people.js', '/js/zrlpast.js',
  '/js/myseason.js', '/js/teamchange.js', '/js/cevents.js', '/js/welcome.js', '/js/navhelp.js', '/js/simplehome.js', '/js/needsyou.js', '/js/spotlight.js', '/js/racepath.js', '/js/ukdates.js', '/js/challenges.js', '/js/records.js', '/js/discordrolesui.js', '/js/community.js'].map(u => u.endsWith('.js') ? u + '?v=' + SHELL_VERSION : u);

// Network first must mean the real network, not the browser's 7-day HTTP cache: 'reload' bypasses that cache (and refreshes it) for the page
// and scripts. Pictures and the manifest only revalidate ('no-cache'), so they are not re-downloaded whole on every visit.
const fresh = url => {
  const pathname = new URL(url, self.location.origin).pathname;
  const bypass = pathname === '/' || /\.(?:js|html)$/.test(pathname);
  return fetch(url, { cache: bypass ? 'reload' : 'no-cache', credentials: 'same-origin' });
};

self.addEventListener('install', e => {
  // One missing file must not stop the worker installing, so each is fetched on its own, past the HTTP cache, and saved under its plain
  // pathname (no ?v=) so the offline copy answers any version of the URL.
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u => fresh(u)
    .then(res => { if (res.ok) return c.put(new URL(u, self.location.origin).pathname, res); }).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

// A message from the club: shown as a notification; tapping it opens the dashboard.
self.addEventListener('push', e => {
  let d = {}; try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data ? e.data.text() : '' }; }
  const acts = Array.isArray(d.actions) && d.reply ? d.actions.slice(0, 2).map(a => ({ action: String(a.action), title: String(a.title) })) : [];
  e.waitUntil(self.registration.showNotification(String(d.title || 'CRYO-GEN').slice(0, 80), { body: String(d.body || '').slice(0, 300), icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/', reply: acts.length ? d.reply : '' }, actions: acts }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  // A button on the notification (Yes / Can't): send the answer straight from here, then say it was saved. Tapping the body just opens the app.
  if ((e.action === 'yes' || e.action === 'no') && e.notification.data && e.notification.data.reply) {
    e.waitUntil(fetch('/api/push/reply', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: e.notification.data.reply, status: e.action }) })
      .then(r => r.json().catch(() => ({})).then(d => self.registration.showNotification('CRYO-GEN', { body: r.ok ? (e.action === 'yes' ? '✅ Saved: you are racing.' : "✅ Saved: you can't make it.") : (d.error || 'Could not save that. Open the app to answer.'), icon: '/icon-192.png', tag: 'cg-reply' })))
      .catch(() => self.registration.showNotification('CRYO-GEN', { body: 'No connection. Open the app to answer.', icon: '/icon-192.png', tag: 'cg-reply' })));
    return;
  }
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => { const w = list.find(c => c.url.startsWith(self.location.origin)); return w ? w.focus() : self.clients.openWindow(url); }))
});

// Pages and the app's own files: network first (fresh, past the HTTP cache), the saved copy only when the network fails. Pages are always
// saved under "/", scripts under their plain pathname, so ?v=71, ?v=72 and no version at all share one offline entry — the newest one fetched.
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== self.location.origin || u.pathname.startsWith('/api/')) return;
  const own = (r.mode === 'navigate' && (u.pathname === '/' || u.pathname === '/index.html')) || /^\/(js\/[\w.-]+\.js|manifest\.json|icon-\d+\.png|logo\.png|apple-touch-icon\.png)$/.test(u.pathname);
  if (!own) return;
  const key = r.mode === 'navigate' ? '/' : u.pathname;
  e.respondWith(fresh(r.url).then(res => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(key, copy)); } return res; })
    .catch(() => caches.match(key).then(hit => hit || (r.mode === 'navigate' ? caches.match('/') : Response.error()))));
});
