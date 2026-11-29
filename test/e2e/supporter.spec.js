// @ts-check
// Coming back from Stripe: a thank-you (or a "nothing taken") note appears once and the address is tidied.
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

async function open(page, baseURL, query) {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(([t]) => { if (location.origin.startsWith('http://127.0.0.1')) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'member'); localStorage.setItem('cg:whatsnew:seen', '9999-01-01'); } }, [tok]);
  await page.goto(baseURL + query); await page.evaluate(() => launchApp('member'));
}

test('?supporter=thanks shows a thank-you once and removes itself from the address', async ({ page, baseURL }) => {
  await open(page, baseURL, '/?supporter=thanks');
  const note = page.locator('[role=status]', { hasText: 'Thank you for supporting the club' });
  await expect(note).toBeVisible({ timeout: 15000 });
  expect(page.url()).not.toContain('supporter=');
  await note.getByRole('button', { name: 'OK' }).click(); await expect(note).toHaveCount(0);
  await page.reload(); await page.waitForTimeout(2500);
  await expect(page.locator('[role=status]', { hasText: 'Thank you for supporting the club' })).toHaveCount(0);
});

test('?supporter=cancelled says no payment was taken', async ({ page, baseURL }) => {
  await open(page, baseURL, '/?supporter=cancelled');
  await expect(page.locator('[role=status]', { hasText: 'No payment was taken' })).toBeVisible({ timeout: 15000 });
});
