const { test, expect } = require('@playwright/test');
test('when sign-in is required the name-finder is never offered, even while the page is still loading', async ({ page, baseURL }) => {
  let release; const gate = new Promise(r => { release = r; });
  await page.route('**/api/auth/status', async r => { await gate; r.fulfill({ json: { sso: true, url: 'https://cryogen.team/club-login', requireLogin: true } }); });
  await page.goto(baseURL);
  await expect(page.locator('#guest-btn')).toBeHidden();
  release();
  await expect(page.locator('#sso-btn')).toBeVisible();
  await expect(page.locator('#guest-btn')).toBeHidden();
});
test('when the club lets people in by name, the name-finder shows', async ({ page, baseURL }) => {
  await page.route('**/api/auth/status', r => r.fulfill({ json: { sso: false, requireLogin: false } }));
  await page.goto(baseURL);
  await expect(page.locator('#guest-btn')).toBeVisible();
});
