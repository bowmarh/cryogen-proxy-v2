'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const h = require('./helpers');
h.setEnv();
const load = () => { const w = {}; new Function('window', 'document', 'fetch', 'MutationObserver', fs.readFileSync(__dirname + '/../public/js/pacematch.js', 'utf8'))(w, {}, null, function () { this.observe = () => {}; }); return w.paceMatch; };
test('pace text is read and compared with the rider\'s own level', () => {
  const pm = load();
  assert.deepEqual(pm.parse('2.5–3.2 w/kg'), { lo: 2.5, hi: 3.2 }); assert.deepEqual(pm.parse('3.2 to 2.5'), { lo: 2.5, hi: 3.2 }); assert.deepEqual(pm.parse('3 w/kg'), { lo: 3, hi: 3 }); assert.equal(pm.parse('steady'), null); assert.equal(pm.parse('250 km'), null);
  assert.equal(pm.match('2.5–3.2 w/kg', 2.9).state, 'fit'); assert.equal(pm.match('2.5–3.2 w/kg', 4).state, 'easy'); assert.equal(pm.match('2.5–3.2 w/kg', 1.8).state, 'hard'); assert.equal(pm.match('steady', 3), null); assert.equal(pm.match('2.5-3', 0), null);
});
let app;
before(async () => { app = await h.startApp(h.createWorld()); });
after(() => app.close());
test('a rider gets only their own steady w/kg, and needs to be signed in', async () => {
  assert.equal((await app.get('/api/me/pace')).status, 401);
  const r = await app.get('/api/me/pace', { token: await app.memberSession('1002') }); assert.equal(r.status, 200); assert.ok('wkg' in r.body);
  assert.deepEqual(Object.keys(r.body), ['wkg']);
});
