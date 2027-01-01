const { test, expect } = require('@playwright/test');
const h = require('../helpers'); h.setEnv();
test('a rider can pick a time zone and save it without an error', async ({ page, baseURL }) => {
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const tok = h.ssoToken({ zwid: '1002', name: 'Bob Baker' });
  const resp = await page.request.get(`/api/auth/wp?t=${tok}`, { maxRedirects: 0 }); const m = /#sso=(.+)$/.exec(resp.headers()['location'] || '');
  await page.addInitScript(t => { if (t) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'member'); } }, m ? m[1] : '');
  await page.goto(baseURL); await page.evaluate(() => launchApp('member')).catch(() => {});
  await page.waitForTimeout(1500);
  await page.evaluate(() => openTz());
  await page.locator('input[name="tz-mode"][value="pick"]').check();
  await page.fill('#tz-pick', 'America/New_York');
  await page.locator('#tzModal .btn-cyan').click();
  await page.waitForTimeout(1500);
  expect(errors).toEqual([]);
  await expect(page.locator('#tz-btn')).toContainText(/E[SD]T|GMT-/);
});

test('opening a page without a nav button does not throw', async ({ page, baseURL }) => {
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const tok = h.ssoToken({ zwid: '1002', name: 'Bob Baker' });
  const resp = await page.request.get(`/api/auth/wp?t=${tok}`, { maxRedirects: 0 }); const m = /#sso=(.+)$/.exec(resp.headers()['location'] || '');
  await page.addInitScript(t => { if (t) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'member'); } }, m ? m[1] : '');
  await page.goto(baseURL); await page.evaluate(() => launchApp('member')).catch(() => {});
  await page.waitForTimeout(1000);
  await page.evaluate(() => { showTab('profile'); showTab('profile', null); showTab('nope', undefined); });
  expect(errors).toEqual([]);
  await expect(page.locator('#page-profile')).toHaveClass(/active/);
});
