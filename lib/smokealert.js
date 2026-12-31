'use strict';
// Post-deploy smoke alert de-duplication. The smoke workflow retries the check three times and every
// deploy runs it again, so without this one known failure (for example a paused email send turning the
// Systems check red) pushes a phone alert per retry per deploy. Alert once per window for the same set
// of failing check names; a different set, or the window passing, alerts again.
const WINDOW_MS = 60 * 60 * 1000;

function signature(checks){
  return (checks || []).filter(c => c && !c.ok).map(c => String(c.name)).sort().join('|');
}

function shouldAlert(last, checks, now){
  const sig = signature(checks);
  if (!sig) return false;
  if (!last || last.sig !== sig || !Number.isFinite(last.at)) return true;
  return now - last.at >= WINDOW_MS;
}

// A mailbox that has hit its daily send limit stays visible in the control room, but it is not a
// broken deploy. Anything else that is red, including an email pause for a different reason, still fails the check.
function blocksDeploy(row){
  if (!row || row.level !== 'bad') return false;
  if (row.name === 'Email service' && /sending limit reached|\(HTTP 429\)/i.test(String(row.detail || ''))) return false;
  return true;
}

module.exports = { WINDOW_MS, signature, shouldAlert, blocksDeploy };
