// @ts-check
// Club notices on Home: staff post one, it shows at the top with its count of "got it".
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

test('staff post a notice from Home and see it at the top', async ({ page, baseURL }) => {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(t => { if (location.origin.startsWith('http://127.0.0.1')) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'admin'); } }, tok);
  await page.goto(baseURL); await page.evaluate(() => launchApp('admin'));
  await page.locator('#main-nav .navbtn[onclick*="showTab(\'dashboard\'"]').first().click();
  await expect(page.locator('#club-notices summary')).toBeVisible({ timeout: 15000 });
  await page.locator('#club-notices summary').click();
  await page.fill('#nt-t', 'Club ride moved to Thursday'); await page.locator('#nt-u').check(); await page.locator('#nt-go').click();
  await expect(page.locator('#club-notices')).toContainText('Club ride moved to Thursday');
  await expect(page.locator('#club-notices')).toContainText('0 got it');
  const first = await page.evaluate(() => document.getElementById('page-dashboard').firstChild.id); expect(first).toBe('club-notices');
});
