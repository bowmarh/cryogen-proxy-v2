// @ts-check
// Staff search people in Quick find and see a hover card with their details.
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

test('staff find a person in Quick find and see their hover card', async ({ page, baseURL }) => {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(t => { if (location.origin.startsWith('http://127.0.0.1')) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'admin'); } }, tok);
  await page.goto(baseURL); await page.evaluate(() => launchApp('admin'));
  await page.keyboard.press('/');
  await page.locator('#qf-q').fill('rider');
  const row = page.locator('#qf-people [data-zwid="1002"]');
  await expect(row).toBeVisible({ timeout: 15000 });
  await row.hover();
  await expect(page.locator('#person-card')).toContainText('Rider Two', { timeout: 5000 });
  await expect(page.locator('#person-card')).toContainText('1002');
  await page.keyboard.press('Escape');
  await expect(page.locator('#person-card')).toHaveCount(0);
});
