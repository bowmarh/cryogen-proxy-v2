'use strict';
// The app's own scheduler: GitHub's runners cannot always reach the site, so the app calls its own /api/cron/tick at 07:00 and 19:00 UTC
// (the same twice-daily times as the GitHub workflow, which stays as a spare; a second run in the same slot is harmless).
// Checked every few minutes, so a restart or a late wake-up still catches the slot it missed.
// A slot is only marked done when its run succeeds: a failed run is retried within the same slot (after retryMs, at most
// maxAttempts tries) instead of being silently dropped until the next slot, which is what the first version did.
module.exports = function createSelfTick({ run, now = () => Date.now(), hours = [7, 19], log = console, retryMs = 5 * 60000, maxAttempts = 3 }) {
  let doneSlot = '', pending = null, inFlight = false;   // pending: { slot, attempts, nextTry }
  const slotOf = ms => { const d = new Date(ms), h = [...hours].reverse().find(x => d.getUTCHours() >= x); return h === undefined ? '' : `${d.toISOString().slice(0, 10)}:${h}`; };
  async function check() {
    if (inFlight) return false;
    const slot = slotOf(now());
    if (!slot || slot === doneSlot) return false;
    if (!pending || pending.slot !== slot) pending = { slot, attempts: 0, nextTry: 0 };
    if (now() < pending.nextTry) return false;
    inFlight = true;
    try {
      await run();
      doneSlot = slot; pending = null;
      return true;
    } catch (e) {
      pending.attempts++;
      log.error('Self tick:', e && e.message || e);
      if (pending.attempts >= maxAttempts) {
        log.error(`Self tick: giving up on slot ${slot} after ${pending.attempts} attempts; the GitHub workflow remains as a spare.`);
        doneSlot = slot; pending = null;
      } else {
        pending.nextTry = now() + retryMs;
      }
      return false;
    } finally { inFlight = false; }
  }
  return { check, slotOf };
};
