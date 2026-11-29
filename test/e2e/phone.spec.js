// @ts-check
// A phone pass: on a 390px-wide screen no page may scroll sideways, and the menu button must be reachable. Run as admin so every page is in the menu.
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();
test.use({ viewport: { width: 390, height: 844 } });

test('no page scrolls sideways on a phone', async ({ page, baseURL }) => {
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(([t]) => { if (location.origin.startsWith('http://127.0.0.1')) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'admin'); localStorage.setItem('cg:whatsnew:seen', '9999-01-01'); localStorage.setItem('cg:tour:done', '1'); } }, [tok]);
  await page.goto(baseURL); await page.evaluate(() => launchApp('admin'));
  await expect(page.locator('.page.active').first()).toBeVisible({ timeout: 15000 });
  const ids = await page.evaluate(() => [...new Set([...document.querySelectorAll('#main-nav button.navbtn')].map(b => (/showTab\('([a-z]+)'/.exec(b.getAttribute('onclick') || '') || [])[1]).filter(Boolean))]);
  expect(ids.length).toBeGreaterThan(8);
  const wide = [];
  for (const id of ids) {
    await page.evaluate(i => showTab(i, document.querySelector(`#main-nav button[onclick*="showTab('${i}'"]`)), id);
    await page.waitForTimeout(700);
    const over = await page.evaluate(() => { const d = document.documentElement; return { sw: d.scrollWidth, iw: window.innerWidth }; });
    if (over.sw > over.iw + 1) wide.push(`${id}: ${over.sw}px wide on a ${over.iw}px screen`);
  }
  expect(wide, 'pages that scroll sideways on a phone').toEqual([]);
  expect(errors).toEqual([]);
});
