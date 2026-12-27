'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const qr = require('../lib/qr');
test('join poster embeds the current QR code for the join form', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/poster.html'), 'utf8');
  const code = qr.svg('https://cryogen.team/user-registration/', { size: 340, dark: '#08263A', light: '#ffffff' });
  assert.ok(html.includes(code), 'poster QR matches the join URL');
  assert.match(html, /JOIN TEAM CRYO-GEN/);
});
