'use strict';
// One-tap availability from an email: the link carries the rider's signed token (the same kind the unsubscribe link uses), the page shows the race and
// three buttons, and the answer is recorded only when a button is pressed (a POST), so mail scanners that open links cannot answer for anyone.
// The answer is written exactly where the ZRL page writes it (for all the rider's teams) and the captain sees it there.
module.exports = function createRsvp({ redis, zrl, readToken, siteUrl = '' }) {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><meta name="robots" content="noindex"/><title>${esc(title)}</title><style>*{box-sizing:border-box}body{font-family:system-ui,-apple-system,"Segoe UI",Arial,sans-serif;background:#0b1220;background:radial-gradient(900px 500px at 50% -10%,#12324a,#0b1220 60%) no-repeat,#0b1220;color:#e5e7eb;margin:0;min-height:100vh}main{max-width:480px;margin:0 auto;padding:28px 18px 40px}main:before{content:"";display:block;width:72px;height:72px;margin:0 auto 14px;background:url(/logo.png) center/contain no-repeat;filter:drop-shadow(0 6px 18px rgba(34,211,238,.35))}form,main>p,main>h1{background:none}h1{font-size:24px;margin:0 0 8px;text-align:center}p{line-height:1.55;color:#cbd5e1}button{display:block;width:100%;font-size:18px;font-weight:700;padding:16px 18px;margin:12px 0 0;border:0;border-radius:14px;cursor:pointer;color:#fff;box-shadow:0 8px 22px rgba(0,0,0,.3);transition:transform .12s,filter .12s}button:hover{filter:brightness(1.1);transform:translateY(-1px)}button:focus-visible{outline:3px solid #fff;outline-offset:2px}.y{background:linear-gradient(135deg,#16a34a,#22c55e)}.y:before{content:"\\2705  "}.m{background:linear-gradient(135deg,#ca8a04,#eab308);color:#1f1300}.m:before{content:"\\1F914  "}.n{background:linear-gradient(135deg,#dc2626,#ef4444)}.n:before{content:"\\1F44E  "}a{color:#67e8f9}@media(prefers-reduced-motion:reduce){*{transition:none!important}}</style></head><body><main>${body}</main></body></html>`;
  const weekDate = (round, i) => new Date(Date.parse(`${round.start}T00:00:00Z`) + 7 * i * 86400000).toISOString().slice(0, 10);
  async function context(token, w) {
    const t = readToken(token); if (!t) return { error: 'That link is not valid. Please use the link in your latest email.' };
    const data = await zrl.load(); if (!data.round) return { error: 'There is no ZRL round running right now.' };
    const rider = data.signups.find(x => x.in && x.zwid === t.zwid), teams = rider ? data.round.teams.filter(x => (data.assign[rider.key] || []).includes(x.id)) : [];
    if (!rider || !teams.length) return { error: 'We could not find you on a ZRL team yet. Ask your captain.' };
    const today = new Date().toISOString().slice(0, 10), asked = Number.isInteger(Number(w)) && w !== '' && w != null ? Number(w) : null;
    let week = asked !== null && asked >= 0 && asked < data.round.weeks ? asked : Array.from({ length: data.round.weeks }, (_, i) => i).find(i => weekDate(data.round, i) >= today);
    if (week === undefined) week = data.round.weeks - 1;
    return { zwid: t.zwid, name: rider.name, week, date: weekDate(data.round, week), teams: teams.map(x => x.name), round: data.round.name };
  }
  async function show(token, w) {
    const c = await context(token, w); if (c.error) return page('Availability', `<h1>Availability</h1><p>${esc(c.error)}</p>`);
    const btn = (v, label, cls) => `<button class="${cls}" name="a" value="${v}">${label}</button>`;
    return page('Availability', `<h1>Can you race?</h1><p>${esc(c.round)}, race ${c.week + 1} on <b>${esc(c.date)}</b> for ${esc(c.teams.join(' and '))}.</p><form method="post"><input type="hidden" name="t" value="${esc(token)}"/><input type="hidden" name="w" value="${c.week}"/>${btn('yes', 'Yes, I can race', 'y')}${btn('maybe', 'Maybe', 'm')}${btn('no', 'No, I cannot', 'n')}</form><p style="font-size:13px;color:#94a3b8;text-align:center">Your captain sees this straight away. You can change it later in the club app.</p>`);
  }
  async function answer(token, w, status) {
    if (!['yes', 'maybe', 'no'].includes(status)) return page('Availability', '<h1>Availability</h1><p>Please choose yes, maybe or no.</p>');
    const c = await context(token, w); if (c.error) return page('Availability', `<h1>Availability</h1><p>${esc(c.error)}</p>`);
    const data = await zrl.load(), teams = data.round.teams.filter(x => c.teams.includes(x.name));
    await redis([['HSET', zrl.KEYS.weekly, `a:${c.week}:${c.zwid}`, status], ...teams.map(x => ['HDEL', zrl.KEYS.weekly, `a:${c.week}:${c.zwid}:${x.id}`])]);
    return page('Thanks', `<h1>Thanks${c.name ? ', ' + esc(String(c.name).split(/\s+/)[0]) : ''}!</h1><p>Recorded: <b>${esc(status)}</b> for race ${c.week + 1} (${esc(c.date)}).</p><p><a href="${esc(siteUrl)}">Open the club app</a></p>`);
  }
  // Away mode (holiday, injury): race weeks that fall inside the away dates are marked "no" for a rider on a team, so the captain does not have to chase.
  // Only weeks with no answer yet are filled; an answer the rider already gave is never changed.
  async function markAway(zwid, until) {
    const data = await zrl.load(); if (!data.round) return 0;
    const today = new Date().toISOString().slice(0, 10), rider = data.signups.find(x => x.in && String(x.zwid) === String(zwid));
    if (!rider || !(data.assign[rider.key] || []).length) return 0;
    let n = 0;
    for (let i = 0; i < data.round.weeks; i++) {
      const d = weekDate(data.round, i); if (d < today || d > until) continue;
      const f = `a:${i}:${zwid}`, [cur] = await redis([['HGET', zrl.KEYS.weekly, f]]); if (cur) continue;
      const teamAns = await redis((data.assign[rider.key] || []).map(id => ['HGET', zrl.KEYS.weekly, `${f}:${id}`])); if (teamAns.some(Boolean)) continue;
      await redis([['HSET', zrl.KEYS.weekly, f, 'no']]); n++;
    }
    return n;
  }
  return { show, answer, context, markAway };
};
