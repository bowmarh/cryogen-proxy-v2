// @ts-check
// Pull down to refresh: only in the installed (standalone) app, only from the top of the page, and only past the line.
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

async function open(page, baseURL, standalone) {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(([t, st]) => {
    if (!location.origin.startsWith('http://127.0.0.1')) return;
    sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'admin'); localStorage.setItem('cg:whatsnew:seen', '9999-01-01'); localStorage.setItem('cg:tour:done', '1');
    if (st) Object.defineProperty(navigator, 'standalone', { get: () => true });
  }, [tok, standalone]);
  await page.goto(baseURL); await page.evaluate(() => launchApp('admin'));
  await expect(page.locator('.page.active').first()).toBeVisible({ timeout: 15000 });
  await page.waitForTimeout(900);   // the handlers are attached shortly after load
}
const drag = (page, dy) => page.evaluate(async dy => {
  const t = (y) => new Touch({ identifier: 1, target: document.body, clientX: 100, clientY: y });
  const fire = (type, y) => document.body.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [t(y)], changedTouches: [t(y)] }));
  fire('touchstart', 100); fire('touchmove', 100 + dy / 2); fire('touchmove', 100 + dy); fire('touchend', 100 + dy);
}, dy);

test('in the installed app a long pull from the top reloads the page, a short one does not', async ({ page, baseURL }) => {
  await open(page, baseURL, true);
  await page.evaluate(() => { window.__marker = 1; });
  await drag(page, 100);   // half of 100 is 50: short of the line
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.__marker)).toBe(1);
  const reloaded = page.waitForEvent('load');
  await drag(page, 260);
  await reloaded;
  expect(await page.evaluate(() => window.__marker)).toBeUndefined();
});

test('in an ordinary browser tab the page does nothing of its own', async ({ page, baseURL }) => {
  await open(page, baseURL, false);
  await page.evaluate(() => { window.__marker = 1; });
  await drag(page, 400); await page.waitForTimeout(800);
  expect(await page.evaluate(() => window.__marker)).toBe(1);
});
