// @ts-check
// Simple / Detailed view: simple hides the extra menu pages and home charts; detailed shows everything; the choice is remembered.
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

test('the toggle switches between simple and detailed and remembers the choice', async ({ page, baseURL }) => {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(t => { if (location.origin.startsWith('http://127.0.0.1')) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'admin'); } }, tok);
  await page.goto(baseURL); await page.evaluate(() => launchApp('admin'));
  const btn = page.locator('#view-btn'), staffNav = page.locator('#main-nav .navbtn[onclick*="showTab(\'mail\'"]');
  await expect(btn).toContainText('Detailed'); await expect(staffNav).toBeVisible();
  await btn.click();
  await expect(btn).toContainText('Simple'); await expect(staffNav).toBeHidden();
  await expect(page.locator('#main-nav .navbtn[onclick*="showTab(\'dashboard\'"]')).toBeVisible();
  await expect(page.locator('#view-more')).toBeVisible();
  await page.reload(); await page.evaluate(() => launchApp('admin'));
  await expect(page.locator('html')).toHaveAttribute('data-view', 'simple');
  await page.locator('#view-more').click();
  await expect(page.locator('html')).toHaveAttribute('data-view', 'detailed'); await expect(staffNav).toBeVisible();
});
