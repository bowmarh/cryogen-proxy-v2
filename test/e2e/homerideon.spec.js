'use strict';
// Home "Where you stand" card: tells a member how many Ride Ons clubmates gave them on social rides (like the 👏 on their last race).
const { test, expect } = require('@playwright/test');
const h = require('../helpers');

h.setEnv();

async function openHome(page, baseURL, received, streak) {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route('**/api/me/results', route => route.fulfill({ json: { results: [] } }));
  await page.route('**/api/rides/rideon', route => route.fulfill({ json: { received, rides: {}, ...(streak ? { streak } : {}) } }));
  await page.goto(`${baseURL}/api/auth/wp?t=${encodeURIComponent(h.ssoToken({ zwid: '1002', name: 'Rider Two' }))}`);
  await expect(page.locator('#app')).toBeVisible({ timeout: 15000 });
  await page.waitForFunction(() => typeof riders !== 'undefined' && riders.length >= 3, null, { timeout: 15000 });
  await page.evaluate(() => { memberRider = { id: 1002, name: 'Rider Two' }; riders = [{ id: 1001, name: 'Alex Hart', velo: 1900, active: true }, { id: 1002, name: 'Rider Two', velo: 1850, active: true }]; return MyPlace.load(); });
  return page.locator('#myplace-card');
}

test('Home shows how many Ride Ons you got, with the right plural', async ({ page, baseURL }) => {
  const card = await openHome(page, baseURL, 3);
  await expect(card).toContainText('Where you stand');
  await expect(card).toContainText('3 Ride Ons from clubmates on your social rides in the last 30 days');
});

test('a single Ride On reads as singular', async ({ page, baseURL }) => {
  const card = await openHome(page, baseURL, 1);
  await expect(card).toContainText('1 Ride On from clubmates');
  await expect(card).not.toContainText('Ride Ons from clubmates');
});

test('with no Ride Ons the card is unchanged', async ({ page, baseURL }) => {
  const card = await openHome(page, baseURL, 0);
  await expect(card).toContainText('Where you stand');
  await expect(card).not.toContainText('Ride On');
});

test('if the Ride On request fails, the rest of the card still shows', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route('**/api/me/results', route => route.fulfill({ json: { results: [] } }));
  await page.route('**/api/rides/rideon', route => route.fulfill({ status: 500, json: { error: 'down' } }));
  await page.goto(`${baseURL}/api/auth/wp?t=${encodeURIComponent(h.ssoToken({ zwid: '1002', name: 'Rider Two' }))}`);
  await expect(page.locator('#app')).toBeVisible({ timeout: 15000 });
  await page.waitForFunction(() => typeof riders !== 'undefined' && riders.length >= 3, null, { timeout: 15000 });
  await page.evaluate(() => { memberRider = { id: 1002, name: 'Rider Two' }; riders = [{ id: 1001, name: 'Alex Hart', velo: 1900, active: true }, { id: 1002, name: 'Rider Two', velo: 1850, active: true }]; return MyPlace.load(); });
  const card = page.locator('#myplace-card');
  await expect(card).toContainText('#2 of 2');
  await expect(card).not.toContainText('Ride On');
});

test('Home shows a live social ride streak of two weeks or more, and nudges when this week is still to ride', async ({ page, baseURL }) => {
  const card = await openHome(page, baseURL, 0, { current: 4, best: 6, thisWeek: true, total: 9 });
  await expect(card).toContainText('4-week social ride streak');
  await expect(card).not.toContainText('Join a ride this week');
});

test('a streak that still needs this week\'s ride says so', async ({ page, baseURL }) => {
  const card = await openHome(page, baseURL, 0, { current: 3, best: 3, thisWeek: false, total: 3 });
  await expect(card).toContainText('3-week social ride streak');
  await expect(card).toContainText('Join a ride this week to keep it going');
});

test('one week is not a streak yet', async ({ page, baseURL }) => {
  const card = await openHome(page, baseURL, 0, { current: 1, best: 1, thisWeek: true, total: 1 });
  await expect(card).toContainText('Where you stand');
  await expect(card).not.toContainText('social ride streak');
});
