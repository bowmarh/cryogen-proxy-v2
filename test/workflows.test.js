'use strict';
// The scheduled workflow is what makes every timed job happen, so its shape is guarded: the call comes first, nothing in front of it can stop it,
// a missing secret or a failing app makes the run fail loudly, and an independent job watches for a gap.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const wf = f => fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', f), 'utf8');

test('the TTT schedule workflow makes the tick call as its first and only step, and fails loudly', () => {
  const y = wf('ttt-schedule.yml');
  assert.match(y, /cron: '0 7,19 \* \* \*'/);
  assert.equal((y.match(/^\s+- name:/gm) || []).length, 1, 'one step: nothing in front of the call can stop it');
  assert.ok(!/gemini/i.test(y.replace(/^#.*$/gm, '')), 'no Gemini steps in the workflow itself (only a note in the comments)');
  assert.match(y, /-X POST[\s\S]*api\/cron\/tick\?speed=auto/);
  assert.match(y, /CRON_SECRET repository secret is not set[\s\S]*exit 1/, 'a missing secret fails the run instead of skipping it');
  assert.match(y, /"\$code" != "202"[\s\S]*exit 1/, 'a tick that is not accepted fails the run');
  assert.match(y, /api\/ping/, 'the run polls the recorded result on /api/ping');
  assert.match(y, /cron\.last/, 'the run waits for the recorded tick time to advance');
  assert.match(y, /cron\.failed[\s\S]*-ge 3[\s\S]*exit 1/, 'three or more failed jobs fail the run');
});

test('an independent job in the uptime workflow fails only when no tick has been recorded for 18 hours', () => {
  const y = wf('uptime.yml');
  assert.match(y, /ticks:/); assert.match(y, /api\/ping/); assert.match(y, /cron\.last/); assert.match(y, /-gt 1080/);
  assert.ok(!/actions\/workflows/.test(y), 'the check reads the recorded tick, not the workflow run history');
});
