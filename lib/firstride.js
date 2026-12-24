'use strict';
// First social ride (the "get them to the first win" idea): the day-3 and day-10 welcome messages are about racing. A newer member who has not signed up
// for or ridden any social ride, about a week in, gets one friendly message naming the next social ride. Once per member, kind "rides" so they can
// switch it off, and only to people we can already message (comms.notify decides that).
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const FROM = 6, TO = 20;
// Pure: who is due, and which ride to point them at. `members` come from the onboarding scan ({ zwid, name, days }); `ridden` is a Set of normalised names who have ever ridden.
function due(members, state, ridden, today) {
  const rides = (state.rides || []).filter(r => r && /^\d{4}-\d{2}-\d{2}$/.test(String(r.date)) && r.date >= today && r.title).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.time || '').localeCompare(String(b.time || '')));
  if (!rides.length) return [];
  const signed = new Set();
  for (const list of Object.values(state.rsvps || {})) for (const e of Array.isArray(list) ? list : []) { if (e && e.zwid) signed.add(String(e.zwid)); if (e && e.name) signed.add(norm(e.name)); }
  return (members || []).filter(m => m && m.days >= FROM && m.days <= TO && !signed.has(String(m.zwid)) && !signed.has(norm(m.name)) && !ridden.has(norm(m.name)))
    .map(m => ({ zwid: m.zwid, name: m.name, ride: rides[0] }));
}
const when = (r) => `${r.date}${/^\d{1,2}:\d{2}$/.test(r.time || '') ? ' at ' + String(r.time).padStart(5, '0') + ' UTC' : ''}`;
module.exports = function createFirstRide({ scan, loadState, rodeEver, notify, siteUrl = '', now = () => Date.now() }) {
  async function runSchedule(t = now()) {
    let members, state, ridden = new Set();
    try { members = await scan(t); state = await loadState(); } catch (e) { return []; }
    try { for (const n of await rodeEver()) ridden.add(norm(n)); } catch (e) { return []; }   // unknown history: say nothing rather than nag a rider
    const done = [];
    for (const d of due(members, state, ridden, new Date(t).toISOString().slice(0, 10))) {
      const sent = await notify(d.zwid, `Hi ${String(d.name).split(/\s+/)[0]}, have you had your first CRYO-GEN ride yet? The next social ride is ${d.ride.title} on ${when(d.ride)}. Social rides are friendly and nobody is dropped. Tap Going in the club app: ${siteUrl}`, { kind: 'rides', key: `firstride:${d.zwid}` });
      if (sent) done.push(`firstride-${d.zwid}`);
    }
    return done;
  }
  return { runSchedule };
};
module.exports.due = due;
