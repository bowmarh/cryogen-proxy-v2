// @ts-check
// Club polls on the Home page: staff post a question, and it shows with its answers and totals.
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

test('staff post a poll from Home and see its answers with totals', async ({ page, baseURL }) => {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(t => { if (location.origin.startsWith('http://127.0.0.1')) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'admin'); } }, tok);
  await page.goto(baseURL); await page.evaluate(() => launchApp('admin')); await page.locator('#main-nav .navbtn[onclick*="showTab(\'dashboard\'"]').first().click();
  await expect(page.locator('#club-polls summary')).toBeVisible({ timeout: 15000 });
  await page.locator('#club-polls summary').click();
  await page.fill('#pl-q', 'Which evening for the social ride?'); await page.fill('#pl-o', 'Tuesday\nThursday');
  await page.locator('#pl-go').click();
  await expect(page.locator('#club-polls')).toContainText('Which evening for the social ride?');
  await expect(page.locator('#club-polls [data-poll]')).toHaveCount(2);
  await expect(page.locator('#club-polls')).toContainText('0 voted');
});
