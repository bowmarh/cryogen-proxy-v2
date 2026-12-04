'use strict';
// Social-ride capacity and the waitlist. RSVPs are stored oldest-first, and a ride has a `max` (default 25).
// The first `max` RSVPs are going; everyone after them is on the waitlist, in sign-up order. Nothing extra is stored:
// when a going rider cancels, the first waitlisted rider simply becomes the last going one.
// Pure functions only (no Redis, no clock), so every counter in the app can share the same rule.

const DEFAULT_MAX = 25;

// A ride's capacity, read the same way the browser does (`parseInt(ride.max) || 25`).
const maxOf = ride => parseInt(ride && ride.max, 10) || DEFAULT_MAX;

const lc = s => String(s == null ? '' : s).toLowerCase();

// RSVPs (oldest first) split into who is going and who is waiting.
function split(list, max) {
  const l = Array.isArray(list) ? list : [];
  const m = Math.max(0, parseInt(max, 10) || DEFAULT_MAX);
  return { going: l.slice(0, m), waitlist: l.slice(m) };
}

// 1-based place on the waitlist for `name`, or 0 when they are going (or not signed up at all).
function waitlistPlace(list, name, max) {
  const i = split(list, max).waitlist.findIndex(x => lc(x.name) === lc(name));
  return i < 0 ? 0 : i + 1;
}

// Who moves into a place when `name` cancels? Null when nobody does: the cancelling rider was not going,
// or nobody is waiting.
function promotedOnCancel(list, name, max) {
  const { going, waitlist } = split(list, max);
  if (!waitlist.length) return null;
  return going.some(x => lc(x.name) === lc(name)) ? waitlist[0] : null;
}

// Group raw RSVP hash fields ("<ride id>|<lowercase name>" -> JSON) by ride, oldest first.
function groupByRide(rsvpPairs) {
  const by = new Map();
  for (const [field, value] of rsvpPairs || []) {
    let entry; try { entry = JSON.parse(value); } catch (e) { continue; }
    if (!entry) continue;
    const id = String(field).slice(0, String(field).indexOf('|'));
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(entry);
  }
  for (const list of by.values()) list.sort((a, b) => String(a.ts || '').localeCompare(String(b.ts || '')));
  return by;
}

// Every RSVP that counts as a ride joined: [{ rideId, name }]. Waitlisted riders are left out. A ride that no longer
// exists cannot have a waitlist, so its RSVPs all count (the default capacity never applies to a missing ride).
// `ridesById` is a Map of ride id -> ride object.
function goingEntries(rsvpPairs, ridesById) {
  const out = [];
  for (const [rideId, list] of groupByRide(rsvpPairs)) {
    const ride = ridesById && ridesById.get(rideId);
    const kept = ride ? split(list, maxOf(ride)).going : list;
    for (const e of kept) out.push({ rideId, name: lc(e.name) });
  }
  return out;
}

// ── Social ride streak ──
// Weeks run Monday to Sunday (UTC, like the rest of the app). weekOrdinal gives consecutive integers for consecutive weeks.
const WEEK = 7 * 864e5;
function weekOrdinal(date) {
  const t = Date.parse(`${date}T00:00:00Z`), back = (new Date(t).getUTCDay() + 6) % 7;   // days since Monday
  return Math.floor((t - back * 864e5) / WEEK);
}

// A rider's streak of weeks with at least one social ride. `dates` are the days they rode (Y-m-d, duplicates and future days are ignored).
// The streak is live while it reaches this week or last week, so a rider is not punished on a Monday before the week's ride.
// Streak freeze (the Duolingo idea): ONE missed week does not break the streak, and it comes back every FREEZE_GAP weeks. The skipped week
// itself is not counted as a ride week. A second miss inside that window ends the streak. A freeze can also carry a streak through the week
// that has just ended (so a rider who missed last week still has this week to ride).
// Returns { current, best, thisWeek, total, frozen } where frozen = the live streak is being held by a freeze (and the freeze is now spent).
const FREEZE_GAP = 12;
function weeklyStreak(dates, today) {
  const ridden = (dates || []).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today);
  const weeks = [...new Set(ridden.map(weekOrdinal))].sort((a, b) => a - b);
  const canFreeze = (missed, last) => last === null || missed - last >= FREEZE_GAP;
  let best = 0, run = 0, prev = null, last = null, frozen = false;
  for (const w of weeks) {
    if (prev !== null && w === prev + 1) run++;
    else if (prev !== null && w === prev + 2 && canFreeze(prev + 1, last)) { run++; last = prev + 1; frozen = true; }
    else { run = 1; frozen = false; }
    best = Math.max(best, run); prev = w;
  }
  const nowWeek = weekOrdinal(today), thisWeek = prev === nowWeek;
  let live = prev !== null && prev >= nowWeek - 1;
  if (!live && prev === nowWeek - 2 && canFreeze(nowWeek - 1, last)) { live = true; frozen = true; }   // last week was skipped: a freeze holds it until the week is over
  return { current: live ? run : 0, best, thisWeek, total: ridden.length, frozen: live && frozen };
}

module.exports = { FREEZE_GAP, DEFAULT_MAX, maxOf, split, waitlistPlace, promotedOnCancel, groupByRide, goingEntries, weekOrdinal, weeklyStreak };
