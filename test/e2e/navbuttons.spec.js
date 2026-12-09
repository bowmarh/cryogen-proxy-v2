'use strict';
const { test, expect } = require('@playwright/test');
const fs = require('fs');
// The header's Back and Forward buttons follow the app's own page history; the captain picker lists roster riders by name.
test('Back and Forward buttons move through the pages visited', async ({ page }) => {
  await page.setContent('<div id="hdr-tools"></div><button id="a">a</button>');
  await page.evaluate(() => { window.__navMax = 0; });
  await page.addScriptTag({ content: fs.readFileSync(require('path').join(__dirname, '../../public/js/navbuttons.js'), 'utf8') });
  await expect(page.locator('#nav-back')).toBeDisabled(); await expect(page.locator('#nav-fwd')).toBeDisabled();
  await page.evaluate(() => { for (const n of [1, 2]) { window.__navMax = n; history.pushState({ tab: 't' + n, n }, ''); } });
  await expect(page.locator('#nav-back')).toBeEnabled(); await expect(page.locator('#nav-fwd')).toBeDisabled();
  await page.locator('#nav-back').click();
  await expect(page.locator('#nav-fwd')).toBeEnabled();
  expect(await page.evaluate(() => history.state && history.state.n)).toBe(1);
  await page.locator('#nav-fwd').click();
  expect(await page.evaluate(() => history.state && history.state.n)).toBe(2);
});

test('the captain picker lists roster riders by name, allows three, and saves their IDs', async ({ page }) => {
  await page.setContent('<div id="x"></div>');
  await page.addScriptTag({ content: fs.readFileSync(require('path').join(__dirname, '../../public/js/captainpick.js'), 'utf8') });
  await page.evaluate(() => { window.saved = null; captainPick({ title: 'Captains', riders: [1, 2, 3, 4].map(i => ({ zwid: String(100 + i), name: 'Rider ' + i })), current: ['101'], save: async z => { window.saved = z; return true; } }); });
  await expect(page.locator('#cp-list label')).toHaveCount(4);
  await page.locator('#cp-list input[value="102"]').check(); await page.locator('#cp-list input[value="103"]').check();
  page.once('dialog', d => d.accept());
  await page.locator('#cp-list input[value="104"]').click();
  await expect(page.locator('#cp-list input[value="104"]')).not.toBeChecked();
  await page.locator('#cp-save').click();
  expect(await page.evaluate(() => window.saved)).toEqual(['101', '102', '103']);
  await expect(page.locator('#captain-pick')).toHaveCount(0);
});

test('the Undo bar runs the undo once and goes away', async ({ page }) => {
  await page.setContent('<div></div>');
  await page.addScriptTag({ content: fs.readFileSync(require('path').join(__dirname, '../../public/js/undotoast.js'), 'utf8') });
  await page.evaluate(() => { window.undone = 0; undoToast('Off the ride.', async () => { window.undone++; }); });
  await expect(page.locator('#undo-toast')).toContainText('Off the ride.');
  await page.locator('#undo-toast button').click();
  expect(await page.evaluate(() => window.undone)).toBe(1);
  await expect(page.locator('#undo-toast')).toHaveCount(0);
});
