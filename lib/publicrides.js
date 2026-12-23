'use strict';
// The open list of upcoming social rides for the website (cryogen.team): title, date, start time (UTC) and how many are going. No names, no IDs.
const ridecap = require('./ridecap');
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// Pure: rides dated today or later, soonest first, at most `limit`.
function upcoming(state, today, limit = 10) {
  return (state.rides || [])
    .filter(r => r && /^\d{4}-\d{2}-\d{2}$/.test(String(r.date)) && r.date >= today && r.title)
    .sort((a, b) => String(a.date).localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || '')))
    .slice(0, limit)
    .map(r => ({
      id: clean(r.id, 40), title: clean(r.title, 80), date: r.date,
      time: /^\d{1,2}:\d{2}$/.test(r.time || '') ? String(r.time).padStart(5, '0') : '',
      route: clean(r.route, 80), pace: clean(r.pace, 40),
      going: ridecap.split((state.rsvps || {})[r.id], ridecap.maxOf(r)).going.length,
    }));
}
module.exports = { upcoming };
