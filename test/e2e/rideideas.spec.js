// @ts-check
// The ride ideas board on Home shows its heading for staff.
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

test('ride ideas card appears on Home for staff', async ({ page, baseURL }) => {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(t => { if (location.origin.startsWith('http://127.0.0.1')) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'admin'); } }, tok);
  await page.goto(baseURL); await page.evaluate(() => launchApp('admin')); await page.locator('#main-nav .navbtn[onclick*="showTab(\'dashboard\'"]').first().click();
  await expect(page.locator('#ride-ideas')).toContainText('Ride ideas', { timeout: 15000 });
});
