'use strict';
// Race Ready path: the step between social riding and racing. Four stages, worked out from what the app already knows, never a gate:
//   1 Social rider -> 2 Training rider -> 3 Practice racer (checklist done, ready for a practice race) -> 4 Racer.
// A rider who simply signs up for a race (or has raced) is a Racer at once: the path is a help, not a wall.
// The checklist: 5 social rides and a rider category are counted by the app; kit, weight, ZwiftPower and race basics are ticked by the rider.
// Hash cg:racepath:ticks (zwid -> { key: iso time }).
const TICKS = 'cg:racepath:ticks', RIDES_NEEDED = 5, PRACTICE_NEEDED = 1;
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
module.exports = function createRacePath({ redis, HttpError, memberFromRequest, rideCount, raceFacts, practiceDone, now = () => Date.now() }) {
  const who = req => { const m = memberFromRequest(req); if (!m) throw new HttpError(401, 'Sign in with your cryogen.team account.'); return m; };
  async function view(m) {
    const [[raw], rides, facts, practice] = await Promise.all([redis([['HGET', TICKS, m.zwid]]), rideCount(m.name), raceFacts(m.zwid), practiceDone(m.zwid)]);
    const ticks = parse(raw);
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
  };
  return { routes, view, TICKS };
};
