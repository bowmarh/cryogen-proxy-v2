'use strict';
// A small Google Sheets client for a service account: sign in with a signed token, find or add a tab, and replace a tab's contents. It uses only the
// sheets the account has been shared on (as an editor), and only what is written here: the app writes its own mirror tabs, never the club's own tabs.
// The key comes from GOOGLE_SERVICE_ACCOUNT_JSON (the JSON key file as one line) or GOOGLE_SERVICE_ACCOUNT_JSON_B64 (the same, base64) and is never sent anywhere
// except to Google to sign in.
const crypto = require('crypto');

module.exports = function createGSheets({ fetchImpl = (...a) => fetch(...a), env = process.env } = {}) {
  const TOKEN_URL = 'https://oauth2.googleapis.com/token', API = 'https://sheets.googleapis.com/v4/spreadsheets';
  const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
  const MAX_CELLS = 400000, CALL_MS = Math.max(8000, parseInt(env.SHEETS_CALL_TIMEOUT_MS, 10) || 50000);   // a big workbook (the TTT one is ~9 MB) answers slowly
  let cached = null;   // { token, exp }

  // The key as pasted into Vercel is often slightly off: wrapped in quotes, base64, or with real line breaks inside the private key. Each is tried.
  // Real line breaks inside a quoted value (the private key) are not valid JSON: turn those into \n, and leave the breaks between values alone.
  function escapeBreaks(t) { let out = '', inStr = false, esc = false; for (const ch of t) { if (inStr && !esc && (ch === '\n' || ch === '\r')) { if (ch === '\n') out += '\\n'; continue; } out += ch; if (esc) esc = false; else if (ch === '\\') esc = inStr; else if (ch === '"') inStr = !inStr; } return out; }
  function parseKey(raw) {
    const text = String(raw).trim(), tries = [text, text.replace(/^(['"`])([\s\S]*)\1$/, '$2'), escapeBreaks(text)];
    if (!text.startsWith('{')) { try { tries.push(Buffer.from(text, 'base64').toString('utf8').trim()); } catch (e) { /* not base64 */ } }
    for (const t of tries) { try { const j = JSON.parse(t); if (j && typeof j === 'object') return j; } catch (e) { /* next way */ } }
    throw new Error('not JSON');
  }
  function credentials() {
    const rawJson = env.GOOGLE_SERVICE_ACCOUNT_JSON || '';
    let raw = rawJson, viaB64 = false;
    const fromB64 = () => { try { return Buffer.from(env.GOOGLE_SERVICE_ACCOUNT_JSON_B64 || '', 'base64').toString('utf8'); } catch (e) { return ''; } };
    if (!raw && env.GOOGLE_SERVICE_ACCOUNT_JSON_B64) { raw = fromB64(); viaB64 = true; }
    if (!raw) return null;
    try {
      let j;
      try { j = parseKey(raw); }
      catch (e) { if (!viaB64 && env.GOOGLE_SERVICE_ACCOUNT_JSON_B64) j = parseKey(fromB64()); else throw e; }   // a damaged JSON value no longer hides a good base64 one
      const key = String(j.private_key || '').replace(/\\n/g, '\n');
      return j.client_email && key.includes('PRIVATE KEY') ? { email: String(j.client_email), key } : { error: 'The Google service account key is missing its client_email or private_key.' };
    } catch (e) { const t = String(raw).trim(); return { error: `GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON (it is ${t.length} characters, starts with "${t.slice(0, 1)}" and ends with "${t.slice(-1)}"; a complete key file starts with { and ends with }).` }; }
  }
  const status = () => { const c = credentials(); return c && !c.error ? { configured: true, email: c.email } : { configured: false, error: c && c.error || '' }; };
  const b64 = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

  async function accessToken() {
    const c = credentials();
    const fp = c && !c.error ? crypto.createHash('sha1').update(c.email + c.key).digest('hex') : '';
    if (cached && cached.fp === fp && cached.exp > Date.now() + 60000) return cached.token;
    if (!c || c.error) throw Object.assign(new Error(c && c.error || 'Google Sheets is not set up: add GOOGLE_SERVICE_ACCOUNT_JSON.'), { status: 409 });
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: c.email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
    let jwt;
    try { jwt = `${unsigned}.${crypto.createSign('RSA-SHA256').update(unsigned).sign(c.key).toString('base64url')}`; }
    catch (e) { throw Object.assign(new Error('The Google service account key could not be used to sign in (is the private_key complete?).'), { status: 409 }); }
    const r = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${jwt}`, signal: AbortSignal.timeout(5000) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.access_token) throw Object.assign(new Error(`Google would not sign the service account in${d.error_description ? ': ' + d.error_description : ''}.`), { status: 502 });
    cached = { fp, token: d.access_token, exp: Date.now() + (Number(d.expires_in) || 3600) * 1000 };
    return cached.token;
  }

  async function call(method, url, body, sheetId) {
    const token = await accessToken();
    let r;
    try { r = await fetchImpl(url, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(CALL_MS) }); }
    catch (e) { throw Object.assign(new Error(e && e.name === 'TimeoutError' ? 'Google Sheets took too long to answer (a large sheet). Try again in a minute.' : 'Google Sheets could not be reached.'), { status: 504 }); }
    if (r.ok) return r.json().catch(() => ({}));
    const d = await r.json().catch(() => ({}));
    const msg = d.error && d.error.message ? d.error.message : '';
    const who = (credentials() || {}).email || 'the service account';
    if (r.status === 403) throw Object.assign(new Error(`Google refused access to that sheet. Share it with ${who} as an Editor.`), { status: 409 });
    if (r.status === 404) throw Object.assign(new Error('Google could not find that sheet. Check the sheet ID.'), { status: 409 });
    throw Object.assign(new Error(`Google Sheets answered ${r.status}${msg ? ': ' + msg : ''}`), { status: 502 });
  }

  const quote = t => `'${String(t).replace(/'/g, "''")}'`;
  async function ensureTab(sheetId, title) {
    const meta = await call('GET', `${API}/${encodeURIComponent(sheetId)}?fields=sheets.properties`, undefined, sheetId);
    if ((meta.sheets || []).some(s => s.properties && s.properties.title === title)) return false;
    await call('POST', `${API}/${encodeURIComponent(sheetId)}:batchUpdate`, { requests: [{ addSheet: { properties: { title, gridProperties: { frozenRowCount: 2 } } } }] }, sheetId);
    return true;
  }
  // Replaces everything in the tab with `rows` (arrays of text and numbers). The tab is created when it does not exist.
  async function writeTab(sheetId, title, rows) {
    if (rows.reduce((n, r) => n + r.length, 0) > MAX_CELLS) throw Object.assign(new Error('That is too much to write to a sheet in one go.'), { status: 400 });
    const created = await ensureTab(sheetId, title);
    await call('POST', `${API}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(quote(title) + '!A:AZ')}:clear`, {}, sheetId);
    const out = await call('PUT', `${API}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(quote(title) + '!A1')}?valueInputOption=RAW`, { range: `${quote(title)}!A1`, majorDimension: 'ROWS', values: rows }, sheetId);
    return { created, cells: out.updatedCells || 0, rows: rows.length };
  }
  // The tab names of a workbook, in order (needs the key and the sheet shared with it).
  async function listTabs(sheetId) {
    const meta = await call('GET', `${API}/${encodeURIComponent(sheetId)}?fields=sheets.properties.title`, undefined, sheetId);
    return (meta.sheets || []).map(s => s.properties && s.properties.title).filter(Boolean);
  }
  // Everything in the tab as rows of text (the tab is created, empty, when it does not exist).
  async function readTab(sheetId, title) {
    await ensureTab(sheetId, title);
    const out = await call('GET', `${API}/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(quote(title) + '!A:AZ')}?majorDimension=ROWS`, undefined, sheetId);
    return (out.values || []).map(r => r.map(c => (c == null ? '' : String(c))));
  }
  return { status, accessToken, writeTab, ensureTab, listTabs, readTab };
};
