'use strict';
// Race Ready path: the step between social riding and racing. Four stages, worked out from what the app already knows, never a gate:
//   1 Social rider -> 2 Training rider -> 3 Practice racer (checklist done, ready for a practice race) -> 4 Racer.
// A rider who simply signs up for a race (or has raced) is a Racer at once: the path is a help, not a wall.
// The checklist: 5 social rides and a rider category are counted by the app; kit, weight, ZwiftPower and race basics are ticked by the rider.
// Hash cg:racepath:ticks (zwid -> { key: iso time }), cg:racepath:stage (zwid -> last stage seen), cg:racepath:promoted (zwid -> when they became a Racer through the path).
const TICKS = 'cg:racepath:ticks', STAGE = 'cg:racepath:stage', PROMOTED = 'cg:racepath:promoted', RIDES_NEEDED = 5, PRACTICE_NEEDED = 1;
const TICK_ITEMS = [
  { id: 'kit', label: 'I have a heart-rate monitor or a power source', hint: 'A smart trainer, power meter or heart-rate strap. Racing is judged on what you can show.' },
  { id: 'weight', label: 'My weight is set in Zwift', hint: 'Zwift uses it for power to weight and for fair categories. Update it in your Zwift profile.' },
  { id: 'zp', label: 'I am registered on ZwiftPower', hint: 'Race results are scored there. Sign in at zwiftpower.com with your Zwift account.' },
  { id: 'rules', label: 'I have read the race basics', hint: 'Warm up, be in the pen 10 minutes early, no drafting tricks, ride your own category. Ask your mentor anything.' },
];
const STAGES = [
  { n: 1, name: 'Social rider', icon: '🚴' }, { n: 2, name: 'Training rider', icon: '💪' },
  { n: 3, name: 'Practice racer', icon: '🎓' }, { n: 4, name: 'Racer', icon: '🏁' },
];
const parse = v => { try { return v ? JSON.parse(v) : {}; } catch (e) { return {}; } };
const DAY = 86400000, pairs = flat => { const o = []; for (let i = 0; i < (flat || []).length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };
module.exports = function createRacePath({ redis, HttpError, requireRole, memberFromRequest, rideCount, raceFacts, practiceDone, snapshot = null, members = async () => [], mentorFor = async () => null, notify = async () => false, discord = async () => false, discordEscape = x => String(x), siteUrl = '', now = () => Date.now() }) {
  const who = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  // The stage for one rider, from the rider's ticks and a source of facts (live for one rider, preloaded for everyone).
  async function compute(m, ticks, src) {
    const [rides, facts, practice] = await Promise.all([src.rideCount(m.name), src.raceFacts(m.zwid), src.practiceDone(m.zwid)]);
    const items = [
      { id: 'rides', label: `${RIDES_NEEDED} social rides`, auto: true, done: rides >= RIDES_NEEDED, progress: `${Math.min(rides, RIDES_NEEDED)} of ${RIDES_NEEDED}` },
      { id: 'category', label: 'A rider category on file', auto: true, done: !!facts.cat, hint: 'Do one scored race or a Zwift Racing Score ride and it appears.' },
      ...TICK_ITEMS.map(t => ({ ...t, auto: false, done: !!ticks[t.id] })),
    ];
    const ready = items.every(i => i.done), racing = !!(facts.raced || facts.onTeam), progress = rides > 0 || Object.keys(ticks).length > 0;
    const stage = racing ? 4 : ready ? 3 : progress ? 2 : 1;
    const skipped = racing && !(ready && practice >= PRACTICE_NEEDED);   // went straight to racing: perfectly fine
    const next = stage === 4 ? '' : stage === 3 ? (practice >= PRACTICE_NEEDED ? 'You are ready. Sign up for your first race when you like.' : 'Join a Practice race. It is friendly, with a mentor, and nothing counts.')
      : stage === 2 ? `Tick off the checklist (${items.filter(i => i.done).length} of ${items.length} done).` : 'Come on a social ride, then tick off the checklist.';
    return { stage, stages: STAGES, items, ready, practice: { done: practice, needed: PRACTICE_NEEDED }, skipped, next, raced: !!facts.raced };
  }
  async function view(m) {
    const [raw] = await redis([['HGET', TICKS, m.zwid]]);
    const v = await compute(m, parse(raw), { rideCount, raceFacts, practiceDone });
    if (v.stage === 2 && !m.assoc) v.mentor = await mentorFor(m.zwid).catch(() => null);   // a suggestion, one tap to ask
    return v;
  }
  // Everyone at once (one load of the shared data, not one per rider).
  async function scan() {
    const [list, src, [tk]] = await Promise.all([members(), snapshot(), redis([['HGETALL', TICKS]])]), ticks = Object.fromEntries(pairs(tk).map(([z, v]) => [z, parse(v)])), out = [];
    for (const m of list) { const v = await compute(m, ticks[m.zwid] || {}, src); out.push({ zwid: m.zwid, name: m.name, stage: v.stage, skipped: v.skipped }); }
    return out;
  }
  const routes = {
    'GET /api/racepath': async req => view(who(req)),
    'POST /api/racepath/tick': async (req, body) => {
      const m = who(req), id = String(body && body.id || '');
      if (!TICK_ITEMS.some(t => t.id === id)) throw new HttpError(400, 'That item cannot be ticked.');
      const [raw] = await redis([['HGET', TICKS, m.zwid]]), ticks = parse(raw);
      if (body.done === false) delete ticks[id]; else ticks[id] = new Date(now()).toISOString();
      await redis([['HSET', TICKS, m.zwid, JSON.stringify(ticks)]]);
      return view(m);
    },
    // Staff: how many riders sit at each stage, and who is ready for a practice race (the people a mentor should reach out to).
    'GET /api/racepath/staff': async req => {
      requireRole(req, ['admin', 'mod']);
      const all = await scan(), counts = [1, 2, 3, 4].map(n => ({ stage: n, name: STAGES[n - 1].name, icon: STAGES[n - 1].icon, count: all.filter(x => x.stage === n).length }));
      const names = n => all.filter(x => x.stage === n).map(x => x.name).sort().slice(0, 40);
      return { total: all.length, counts, skippedAhead: all.filter(x => x.stage === 4 && x.skipped).length, readyForPractice: names(3), training: names(2) };
    },
  };
  // Hourly: notice riders who have just become Racers (the first look at each rider is only the starting point, so nobody is announced for what they already were).
  // The rider is congratulated privately, staff are told in the staff channel, and the Studio drafts a post for riders who opted in (staff approve it).
  async function runSchedule(t = now()) {
    const [prevRaw, all] = await Promise.all([redis([['HGETALL', STAGE]]).then(r => r[0]), scan()]), prev = Object.fromEntries(pairs(prevRaw)), writes = [], fresh = [];
    for (const x of all) {
      if (String(x.stage) !== prev[x.zwid]) writes.push(['HSET', STAGE, x.zwid, String(x.stage)]);
      if (x.stage === 4 && prev[x.zwid] && Number(prev[x.zwid]) < 4) { fresh.push(x); writes.push(['HSET', PROMOTED, x.zwid, new Date(t).toISOString()]); }
    }
    if (writes.length) await redis(writes);
    for (const x of fresh.slice(0, 10)) await notify(x.zwid, `🏁 You are now a CRYO-GEN Racer! Thank you for taking the step from social riding to racing. If you ever want a hand, your mentor and the captains are just a message away. ${siteUrl}`, { kind: 'racepath', key: `racer:${x.zwid}` }).catch(() => false);
    if (fresh.length) await discord('admin', { content: `🏁 **New racers:** ${fresh.map(x => discordEscape(x.name) + (x.skipped ? ' (went straight to racing)' : '')).join(', ')}. A thank-you has been sent to each rider.` }).catch(() => false);
    return fresh.length ? [`race-path: ${fresh.length} new racer${fresh.length === 1 ? '' : 's'}`] : [];
  }
  const promoted = async () => new Map(pairs((await redis([['HGETALL', PROMOTED]]))[0]));
  return { routes, view, scan, runSchedule, promoted, TICKS };
};
