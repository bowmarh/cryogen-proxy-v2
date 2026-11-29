// @ts-check
// "Join a team" is at the top of the page for a rider who is on no team: ZRL (the change-team panel moves up and opens), TTT and Ladder (a prompt).
const { test, expect } = require('@playwright/test');
const h = require('../helpers');
h.setEnv();

async function open(page, baseURL) {
  const tok = (await (await page.request.post('/api/login', { data: { role: 'admin', password: h.BASE_ENV.ADMIN_PASSWORD } })).json()).token;
  await page.addInitScript(([t]) => { if (location.origin.startsWith('http://127.0.0.1')) { sessionStorage.setItem('token', t); sessionStorage.setItem('role', 'member'); localStorage.setItem('cg:whatsnew:seen', '9999-01-01'); localStorage.setItem('cg:tour:done', '1'); } }, [tok]);
  await page.goto(baseURL); await page.evaluate(() => launchApp('member'));
  await expect(page.locator('.page.active').first()).toBeVisible({ timeout: 15000 });
}
const mineBody = current => ({ round: 'Round 2', signedUp: true, current, teams: [{ id: 'a', name: 'Hawks' }, { id: 'b', name: 'Owls' }], requests: [] });

async function zrlWith(page, baseURL, body) {
  await page.route('**/api/me/team-change', r => r.fulfill({ json: body }));
  await page.route('**/api/team-changes', r => r.fulfill({ status: 403, json: { error: 'Only captains and staff see these.' } }));
  await open(page, baseURL);
  await page.evaluate(() => showTab('zrl', document.querySelector('#main-nav button[onclick*="showTab(\'zrl\'"]')));
  await expect(page.locator('#teamchange')).toBeAttached({ timeout: 15000 });
  await page.waitForTimeout(1500);   // the panel has asked the server who the rider is on by now
}
const beforeRoot = page => page.evaluate(() => !!(document.getElementById('teamchange').compareDocumentPosition(document.getElementById('zrl-root')) & Node.DOCUMENT_POSITION_FOLLOWING));

test('ZRL: a rider on no team sees "Join a team" above the page, already open', async ({ page, baseURL }) => {
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await zrlWith(page, baseURL, mineBody([]));
  await expect(page.locator('#teamchange')).toHaveJSProperty('open', true);
  await expect(page.locator('#teamchange summary')).toContainText('Join a team');
  expect(await beforeRoot(page)).toBe(true);
  expect(errors).toEqual([]);
});

test('ZRL: a rider who is on a team finds "Ask to change team" below the page, closed', async ({ page, baseURL }) => {
  await zrlWith(page, baseURL, mineBody([{ id: 'a', name: 'Hawks' }]));
  await expect(page.locator('#teamchange')).toHaveJSProperty('open', false);
  await expect(page.locator('#teamchange summary')).toContainText('Ask to change team');
  expect(await beforeRoot(page)).toBe(false);
});

test('TTT and Ladder show a "join" prompt only to a member who is on no team', async ({ page, baseURL }) => {
  await open(page, baseURL);
  const r = await page.evaluate(() => {
    memberRider = { id: '9', name: 'Pat Rider' };
    const week = { published: true, teams: [{ id: 't1', name: 'Team A' }] };
    const none = tttMyStatus({ week, signups: [], assign: {}, waitlist: [], captains: {} });
    const placed = tttMyStatus({ week, signups: [{ name: 'Pat Rider' }], assign: { [tttKey('Pat Rider')]: ['t1'] }, waitlist: [], captains: {} });
    ladder = { teams: [{ id: 'a' }], roster: [{ zwid: '5' }] };
    const ladderOut = ladderJoinPrompt();
    ladder = { teams: [{ id: 'a' }], roster: [{ zwid: '9' }] };
    const ladderIn = ladderJoinPrompt();
    ladder = { teams: [{ id: 'a' }, { id: 'b' }], roster: [{ zwid: '5' }] };
    const ladderMany = ladderJoinPrompt();
    return { none, placed, ladderOut, ladderIn, ladderMany };
  });
  expect(r.none).toContain('not on a TTT team yet'); expect(r.placed).not.toContain('not on a TTT team yet'); expect(r.placed).toContain("You're riding for");
  expect(r.ladderOut).toContain('not on the Ladder squad'); expect(r.ladderIn).toBe(''); expect(r.ladderMany).toBe('');
});

test('DIRT scoring plan: "Auto-pick the strongest" ticks the riders the app suggests', async ({ page, baseURL }) => {
  await open(page, baseURL);
  const picked = await page.evaluate(() => {
    renderDrs = () => {};   // only the choice is under test, not the page redraw
    drs = { stages: [{ id: 's1', suggestedScorers: ['11', '22', '33', '44'] }], squad: [], season: { scorers: 4 } };
    drsRoles = { stage: 's1', picked: new Set(['99']) };
    drsRoleSuggest('s1');
    return [...drsRoles.picked].join(',');
  });
  expect(picked).toBe('11,22,33,44');
});
