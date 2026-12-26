'use strict';
// "You're in <team>": the personal push message for each rider when TTT line-ups are published. Pure, so it can be tested; sending is done by the caller
// (only riders who turned push on have a device, everyone else is skipped by the push sender).
// Lives outside api/ on purpose (every file in api/ becomes a public function).
function lineupPushes(week, signups, assign) {
  const teams = Object.fromEntries(((week && week.teams) || []).map(t => [t.id, t]));
  const captains = (week && week.captains) || {};
  const out = [];
  for (const s of signups || []) {
    if (!s || !s.zwid || s.available === false) continue;
    const ids = (assign && assign[String(s.name || '').toLowerCase()]) || [];
    const mine = ids.map(id => teams[id]).filter(Boolean);
    if (!mine.length) continue;
    const cap = mine.some(t => String(captains[t.id] || '').toLowerCase() === String(s.name).toLowerCase());
    out.push({ zwid: String(s.zwid), title: `You're in ${mine.map(t => t.name).join(' and ')}`, body: `${(week && week.title) || 'This week\u2019s TTT'}: line-ups are out${cap ? '. You are captain.' : '.'}` });
  }
  return out;
}
module.exports = { lineupPushes };
