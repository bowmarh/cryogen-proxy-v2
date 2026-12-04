// @ts-check
// The public event link: a visitor gives a name and an email and taps once; staff see the guest. Phone-wide, and a regular series has a link too.
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

test('a guest answers an event link with a name and an email; staff see them', async ({ page, baseURL }) => {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'owner', password: h.BASE_ENV.OWNER_PASSWORD } })).json()).token, A = { Authorization: 'Bearer ' + tok };
  const ev = (await (await page.request.post('/api/cevents/save', { headers: A, data: { title: 'Tour de Boudicca', summary: 'Women entry', status: 'open', start: '2099-01-08', end: '2099-01-10' } })).json()).event;
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(baseURL + '/e.html?e=' + ev.id);
  await expect(page.locator('h1')).toHaveText('Tour de Boudicca');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  await page.fill('#name', 'Zed Guest'); await page.fill('#email', 'zed@example.com'); await page.check('#consent');
  await page.click('[data-s="in"]');
  await expect(page.getByText("You're in!")).toBeVisible();
  const who = await (await page.request.get('/api/cevents/who?id=' + ev.id, { headers: A })).json();
  expect(who.signups.map(s => s.name)).toEqual(['Zed Guest']);
  await page.goto(baseURL + '/e.html?e=zrl'); await expect(page.locator('h1')).toContainText('ZRL');
  await page.goto(baseURL + '/e.html?e=nope'); await expect(page.locator('h1')).toHaveText('Event not found');
});
