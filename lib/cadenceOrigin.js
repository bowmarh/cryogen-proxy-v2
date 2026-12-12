'use strict';
// Slice A5 — controlled CORS for the Cadence front end (cadenceclub.coach).
//
// The Cadence site is a separate origin from the club app, so its browser
// calls (sign-up checkout, customer history/coach, Intervals connect) are
// cross-origin. Exactly one extra origin is allowed, and only on Cadence
// paths: CADENCE_ORIGIN (default https://cadenceclub.coach). Every other
// cross-origin write keeps the existing behaviour (403 in api/server.js),
// and no other path ever gets the Cadence origin in
// Access-Control-Allow-Origin. There is no wildcard and no reflection of
// arbitrary origins: the answer is the configured origin or nothing.

const DEFAULT_CADENCE_ORIGIN = 'https://cadenceclub.coach';

function isCadencePath(pathname) {
  const p = String(pathname || '');
  return p === '/api/support/cadence-checkout'
    || p === '/api/cadence' || p.startsWith('/api/cadence/')
    || p === '/api/intervals' || p.startsWith('/api/intervals/');
}

// The configured Cadence origin, normalised (scheme + host + port, no path).
// A malformed CADENCE_ORIGIN falls back to the default rather than opening
// CORS to something unintended.
function cadenceOrigin(env = process.env) {
  const raw = String((env && env.CADENCE_ORIGIN) || DEFAULT_CADENCE_ORIGIN).trim();
  try { return new URL(raw).origin; } catch (e) { return DEFAULT_CADENCE_ORIGIN; }
}

// The origin to allow for this request, or null. Non-null only when the
// request Origin is exactly the configured Cadence origin AND the path is
// a Cadence path.
function allowedOrigin(origin, pathname, env = process.env) {
  if (!origin || !isCadencePath(pathname)) return null;
  let seen;
  try { seen = new URL(String(origin)).origin; } catch (e) { return null; }
  const want = cadenceOrigin(env);
  return seen === want ? want : null;
}

module.exports = { isCadencePath, cadenceOrigin, allowedOrigin, DEFAULT_CADENCE_ORIGIN };
