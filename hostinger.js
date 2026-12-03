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
server.listen(PORT, () => console.log(`cryogen-proxy listening on port ${PORT}`));
