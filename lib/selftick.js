'use strict';
// The app's own scheduler: GitHub's runners cannot always reach the site, so the app calls its own /api/cron/tick at 07:00 and 19:00 UTC
// (the same twice-daily times as the GitHub workflow, which stays as a spare; a second run in the same slot is harmless).
// Checked every few minutes, so a restart or a late wake-up still catches the slot it missed.
module.exports = function createSelfTick({ run, now = () => Date.now(), hours = [7, 19], log = console }) {
  let lastSlot = '';
  const slotOf = ms => { const d = new Date(ms), h = [...hours].reverse().find(x => d.getUTCHours() >= x); return h === undefined ? '' : `${d.toISOString().slice(0, 10)}:${h}`; };
  async function check() {
    const slot = slotOf(now());
    if (!slot || slot === lastSlot) return false;
    lastSlot = slot;   // claimed first, so a slow or failing run is not repeated every few minutes
    try { await run(); } catch (e) { log.error('Self tick:', e && e.message || e); }
    return true;
  }
  return { check, slotOf };
};
