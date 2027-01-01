const { test, expect } = require('@playwright/test');
const h = require('../helpers'); h.setEnv();
test('Home shows the racing path, the checklist can be ticked, and a racer sees the skip message', async ({ page, baseURL }) => {
  const tok = h.ssoToken({ zwid: '1002', name: 'Bob Baker' });
  const resp = await page.request.get(`/api/auth/wp?t=${tok}`, { maxRedirects: 0 }); const m = /#sso=(.+)$/.exec(resp.headers()['location'] || '');
  const stages = [{ n: 1, name: 'Social rider', icon: '🚴' }, { n: 2, name: 'Training rider', icon: '💪' }, { n: 3, name: 'Practice racer', icon: '🎓' }, { n: 4, name: 'Racer', icon: '🏁' }];
  const items = [{ id: 'rides', label: '5 social rides', auto: true, done: false, progress: '1 of 5' }, { id: 'kit', label: 'I have a heart-rate monitor or a power source', auto: false, done: false }];
  let ticked = null;
  await page.route('**/api/racepath/tick', r => { ticked = JSON.parse(r.request().postData()); r.fulfill({ json: { stage: 2, stages, items: [items[0], { ...items[1], done: true }], practice: { done: 0, needed: 1 }, skipped: false, next: 'Tick off the checklist.' } }); });
  await page.route('**/api/racepath', r => r.fulfill({ json: { stage: 2, stages, items, practice: { done: 0, needed: 1 }, skipped: false, next: 'Tick off the checklist.' } }));
  await page.addInitScript(t => { if (t) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'member'); } }, m ? m[1] : '');
  await page.goto(baseURL); await page.evaluate(() => launchApp('member')).catch(() => {});
  const card = page.locator('#racepath-card');
  await expect(card).toContainText('Training rider', { timeout: 8000 });
  await expect(card).toContainText('Skip ahead');
  await card.getByText('Race Ready checklist').click();
  await card.locator('[data-rp="kit"]').check();
  await expect.poll(() => ticked).toEqual({ id: 'kit', done: true });
});
