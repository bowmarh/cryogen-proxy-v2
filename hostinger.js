'use strict';
// Entry file for Hostinger Node.js hosting. Hostinger loads the entry file through its own runner, so api/server.js's
// "if (require.main === module)" never fires there and the app never listens. This file always listens. Vercel ignores it.
const http = require('http');
const handler = require('./api/server');

const PORT = process.env.PORT || 3000;
const server = http.createServer(handler);
// Slow or stalled connections are dropped instead of piling up, and one bad request can never take the whole app down.
server.requestTimeout = 60000; server.headersTimeout = 30000; server.keepAliveTimeout = 5000; server.maxRequestsPerSocket = 1000;
process.on('unhandledRejection', e => console.error('Unhandled rejection:', e && e.stack || e));
process.on('uncaughtException', e => console.error('Uncaught exception:', e && e.stack || e));
const stop = () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 8000).unref(); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
server.listen(PORT, () => {
  console.log(`cryogen-proxy listening on port ${PORT}`);
  // Own scheduler (see lib/selftick.js): off with SELF_TICK=off, needs CRON_SECRET.
  if (process.env.SELF_TICK === 'off' || !process.env.CRON_SECRET) return;
  // Hostinger fronts the app through its own proxy, so 127.0.0.1:PORT can refuse connections (seen live: ECONNREFUSED).
  // Call the public address first and fall back to the local port.
  const site = new URL(process.env.SITE_URL || 'https://club.cryogen.team');
  const post = (mod, o) => new Promise((resolve, reject) => {
    const r = mod.request({ ...o, path: '/api/cron/tick?speed=auto', method: 'POST', headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` }, timeout: 120000 }, res => { res.resume(); res.on('end', () => (res.statusCode === 202 || res.statusCode === 200 ? resolve() : reject(new Error(`tick answered HTTP ${res.statusCode}`)))); });
    r.on('timeout', () => r.destroy(new Error('tick timed out'))); r.on('error', reject); r.end();
  });
  const tick = require('./lib/selftick')({ run: () => post(site.protocol === 'http:' ? http : require('https'), { host: site.hostname, port: site.port || (site.protocol === 'http:' ? 80 : 443) })
    .catch(e => post(http, { host: '127.0.0.1', port: PORT }).catch(() => { throw e; })) });
  // Hostinger stops the app after 300 s without a request ("lsnode: no request in 300 seconds, exit"), which would also stop the scheduler.
  // A request to our own public address every 2 minutes keeps it running. Failures are ignored.
  const keep = () => { try { require(site.protocol === 'http:' ? 'http' : 'https').get({ host: site.hostname, port: site.port || (site.protocol === 'http:' ? 80 : 443), path: '/', timeout: 20000 }, r => r.resume()).on('error', () => {}).on('timeout', function () { this.destroy(); }); } catch (e) { /* ignore */ } };
  setInterval(keep, 2 * 60000).unref();
  setTimeout(() => tick.check(), 60000).unref();
  setInterval(() => tick.check(), 5 * 60000).unref();
});
