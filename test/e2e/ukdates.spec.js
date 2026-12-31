// @ts-check
// Date boxes show and accept dd/mm/yyyy whatever the device's region, while the rest of the app still reads yyyy-mm-dd.
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

test('a plain date box becomes dd/mm/yyyy and still hands over an ISO date', async ({ page, baseURL }) => {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(t => { if (location.origin.startsWith('http://127.0.0.1')) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'admin'); } }, tok);
  await page.goto(baseURL); await page.evaluate(() => launchApp('admin'));
  await page.evaluate(() => { const i = document.createElement('input'); i.type = 'date'; i.id = 'uk-t'; i.value = '2026-12-20'; document.body.appendChild(i); });
  const box = page.locator('#uk-t');
  await expect(box).toHaveValue('20/12/2026');
  expect(await page.evaluate(() => document.getElementById('uk-t').value)).toBe('2026-12-20');
  await box.fill(''); await box.pressSequentially('25122026');
  await expect(box).toHaveAttribute('placeholder', 'dd/mm/yyyy');
  expect(await page.evaluate(() => document.getElementById('uk-t').value)).toBe('2026-12-25');
  await box.fill('31/02/2026');
  expect(await page.evaluate(() => document.getElementById('uk-t').value)).toBe('');
});
