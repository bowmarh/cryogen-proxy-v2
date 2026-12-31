const { test, expect } = require('@playwright/test');
const h = require('../helpers'); h.setEnv();
test('Strava and Zwift cards: names and profile links are clickable', async ({ page, baseURL }) => {
  const tok = h.ssoToken({ zwid: '1002', name: 'Bob Baker' });
  const resp = await page.request.get(`/api/auth/wp?t=${tok}`, { maxRedirects: 0 }); const m = /#sso=(.+)$/.exec(resp.headers()['location'] || '');
  await page.setViewportSize({ width: 1400, height: 1100 });
  const J = (re, json) => page.route(re, r => r.fulfill({ json }));
  await J('**/api/me/zwiftlink', { configured: true, connected: true });
  await J('**/api/me/zwiftlink/profile', { profile: { zwid: '1002', racingScore: 393, zftp: 231, zmap: 277, vo2max: 48.2, category: 'C', kg: 72.5 } });
  await J('**/api/me/rides', { hasData: false, week: {}, month: {}, recent: [], streaks: {} });
  await J('**/api/me/strava', { configured: true, connected: true, inClub: true, clubUrl: 'https://www.strava.com/clubs/1', consentVersion: 'v', rides: [{ id: 111, name: 'Morning spin', km: 40, minutes: 90, when: '2026-12-30' }, { id: 222, name: 'Hills', km: 20, minutes: 50, when: '2026-12-28' }], segments: [{ id: 333, name: 'Box Hill', km: 2.1, prSeconds: 400 }], segmentAccess: true, activityAccess: true });
  await page.addInitScript(t => { if (t) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'member'); } }, m ? m[1] : '');
  await page.goto(baseURL); await page.evaluate(() => launchApp('member')).catch(() => {}); await page.waitForTimeout(4000);
  const links = await page.evaluate(() => [...document.querySelectorAll('#riding-wrap a')].map(a => a.href));
  for (const u of ['https://www.strava.com/activities/111', 'https://www.strava.com/segments/333', 'https://www.zwiftracing.app/riders/1002', 'https://zwiftpower.com/profile.php?z=1002']) expect(links).toContain(u);
});
