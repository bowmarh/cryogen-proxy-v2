// @ts-check
// Pinned pages: the star pins the page you are on, Home lists it as a shortcut, and it is kept on reload.
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

test('pin a page with the star, find it on Home, unpin it', async ({ page, baseURL }) => {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(t => { if (location.origin.startsWith('http://127.0.0.1')) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'admin'); } }, tok);
  await page.goto(baseURL); await page.evaluate(() => launchApp('admin'));
  await page.locator('#main-nav .navbtn[onclick*="showTab(\'rides\'"]').first().click();
  const star = page.locator('#pin-btn'); await expect(star).toBeVisible(); await expect(star).toHaveText('☆');
  await star.click(); await expect(star).toHaveText('⭐');
  await page.locator('#main-nav .navbtn[onclick*="showTab(\'dashboard\'"]').first().click();
  await expect(star).toBeHidden();
  const chip = page.locator('#pins-card [data-pin="rides"]'); await expect(chip).toBeVisible();
  await page.reload(); await page.evaluate(() => launchApp('admin')); await page.locator('#main-nav .navbtn[onclick*="showTab(\'dashboard\'"]').first().click();
  await expect(page.locator('#pins-card [data-pin="rides"]')).toBeVisible();
  await page.locator('#pins-card [data-pin="rides"]').click();
  await expect(star).toHaveText('⭐'); await star.click(); await expect(star).toHaveText('☆');
  await page.locator('#main-nav .navbtn[onclick*="showTab(\'dashboard\'"]').first().click();
  await expect(page.locator('#pins-card')).toHaveCount(0);
});
