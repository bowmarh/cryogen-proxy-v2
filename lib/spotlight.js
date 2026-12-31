'use strict';
// Member of the month (the "employee of the month" / Strava "athlete of the month" idea, kept friendly). The app suggests a short list from the month's social rides,
// Ride Ons received, the weekly streak and ride-cover duties; a staff member picks one (or someone else); the pick gets a card on everyone's Home and one Discord post.
// Nothing is automatic and no ranking is shown to riders: only the pick. Hash cg:spotlight (month "YYYY-MM" -> { name, why, by, at, posted }).
const KEY = 'cg:spotlight';
const parse = v => { try { return v ? JSON.parse(v) : null; } catch (e) { return null; } };
const norm = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
const clean = (v, max) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const monthOf = ms => new Date(ms).toISOString().slice(0, 7);
const prevMonth = ym => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const label = ym => `${MONTHS[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`;
module.exports = function createSpotlight({ redis, HttpError, requireRole, memberFromRequest, monthFacts, dutiesIn, discord = async () => false, discordEscape = s => String(s), siteUrl = '', now = () => Date.now() }) {
  const reasonOf = c => [c.rides && `${c.rides} social ride${c.rides === 1 ? '' : 's'}`, c.led && `led ${c.led}`, c.swept && `swept ${c.swept}`, c.kudos && `${c.kudos} Ride On${c.kudos === 1 ? '' : 's'}`, c.streak >= 2 && `${c.streak}-week streak`].filter(Boolean).join(', ');
  async function candidates(ym) {
    const [facts, duty] = await Promise.all([monthFacts(ym, now()), dutiesIn(ym, now())]), all = new Map();
    for (const [k, f] of facts) all.set(k, { name: f.name, rides: f.rides, kudos: f.kudos, streak: f.streak, led: 0, swept: 0 });
    for (const [k, d] of duty) { const c = all.get(k) || { name: d.name, rides: 0, kudos: 0, streak: 0, led: 0, swept: 0 }; c.led = d.led; c.swept = d.swept; all.set(k, c); }
    const list = [...all.values()].map(c => ({ ...c, score: c.rides + c.kudos + 3 * (c.led + c.swept) + (c.streak >= 4 ? 2 : 0) })).filter(c => c.score > 0);
    return list.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, 6).map(c => ({ name: c.name, why: reasonOf(c) }));
  }
  const all = async () => { const [raw] = await redis([['HGETALL', KEY]]), out = {}; for (let i = 0; i + 1 < (raw || []).length; i += 2) { const v = parse(raw[i + 1]); if (v) out[raw[i]] = v; } return out; };
  // The pick on show: this month's, else last month's (so it is there from the 1st until a new one is chosen).
  async function shown() {
    const picks = await all(), cur = monthOf(now()), p = picks[cur] ? [cur, picks[cur]] : picks[prevMonth(cur)] ? [prevMonth(cur), picks[prevMonth(cur)]] : null;
    return p ? { month: p[0], title: label(p[0]), name: p[1].name, why: p[1].why } : null;
  }
  const routes = {
    'GET /api/spotlight': async (req) => {
      const out = { pick: await shown() };
      let staff = true; try { requireRole(req, ['admin', 'mod']); } catch (e) { staff = false; }
      if (!staff) { if (!memberFromRequest(req)) throw new HttpError(401, 'Sign in first.'); return out; }
      const cur = monthOf(now()), last = prevMonth(cur), picks = await all();
      out.staff = { months: [last, cur].map(m => ({ month: m, title: label(m), picked: picks[m] || null })), suggestions: { [last]: await candidates(last), [cur]: await candidates(cur) } };
      return out;
    },
    'POST /api/spotlight/pick': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      const cur = monthOf(now()), month = String(body.month || ''); if (![cur, prevMonth(cur)].includes(month)) throw new HttpError(400, 'Pick for this month or last month.');
      const name = clean(body.name, 60); if (name.length < 2) throw new HttpError(400, 'Choose a rider.');
      const why = clean(body.why, 160), picks = await all(), had = picks[month];
      const rec = { name, why, by: clean(body.by, 40), at: new Date(now()).toISOString(), posted: !!(had && had.posted && norm(had.name) === norm(name)) };
      if (!rec.posted) {
        const ok = await discord('public', { content: `⭐ **Rider of the month, ${label(month)}: ${discordEscape(name)}**\n${why ? discordEscape(why) + '\n' : ''}Thank you for everything you do for the club. ${siteUrl}` }).catch(() => false);
        rec.posted = ok !== false;
      }
      await redis([['HSET', KEY, month, JSON.stringify(rec)]]);
      return { pick: await shown() };
    },
    'POST /api/spotlight/clear': async (req, body) => {
      requireRole(req, ['admin', 'mod']);
      await redis([['HDEL', KEY, String(body.month || '')]]); return { pick: await shown() };
    },
  };
  return { routes, candidates, shown };
};
