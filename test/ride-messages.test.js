'use strict';
// Direct messages for social rides: the rider who moves up a waitlist, and the rider who gets a Ride On.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

h.setEnv();
let app, world, admin;
before(async () => { world = h.createWorld(); app = await h.startApp(world); admin = await app.login('admin'); });
after(() => { delete process.env.DISCORD_BOT_TOKEN; return app.close(); });
beforeEach(() => { app.world.db = {}; app.world.discord.length = 0; world.dms = []; world.dmFail = new Set(); process.env.DISCORD_BOT_TOKEN = 'bot'; });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const D = z => `7${z}`.padStart(18, '0');                    // a Discord user id for a Zwift id
const A = { get token() { return admin; } };
const link = async (...zwids) => { for (const z of zwids) await app.post('/api/comms/link', { zwid: z, discordId: D(z) }, A); };
let seq = 0;
async function ride(extra) {
  await sleep(2);
  await app.post('/api/rides', { title: `Msg ride ${++seq}`, date: h.ymd(1), time: '07:30', max: 1, ...extra }, A);
  return (await app.get('/api/state')).body.rides.find(r => r.title === `Msg ride ${seq}`);
}
const dmsTo = z => world.dms.filter(d => d.userId === D(z));

test('a rider who moves up the waitlist gets a direct message, once, and only with automatic messages on and their Discord linked', async () => {
  const [a, b] = [await app.memberSession('1002'), await app.memberSession('1003')];
  const r = await ride({});
  await app.post('/api/rsvps', { rideId: r.id }, { token: a }); await sleep(4); await app.post('/api/rsvps', { rideId: r.id }, { token: b });
  await link('1003');
  await app.post('/api/rsvps/cancel', { rideId: r.id }, { token: a });
  assert.equal(world.dms.length, 0, 'automatic messages are off by default');
  await app.post('/api/comms/auto', { nudge: true }, A);
  await app.post('/api/rsvps', { rideId: r.id }, { token: a });   // back in, now behind b? b is going, a waits
  await app.post('/api/rsvps/cancel', { rideId: r.id }, { token: b });   // b leaves: a moves up (a is not linked)
  assert.equal(dmsTo('1003').length, 0, 'nobody is told about someone else moving up');
  assert.equal(world.dms.length, 0, 'a rider whose Discord is not linked gets no message, and nothing fails');
  // now the linked rider: b rejoins behind a, a leaves
  await app.post('/api/rsvps', { rideId: r.id }, { token: b });
  await app.post('/api/rsvps/cancel', { rideId: r.id }, { token: a });
  const got = dmsTo('1003');
  assert.equal(got.length, 1);
  assert.match(got[0].body.content, /A place opened up on "Msg ride \d+"/);
  assert.match(got[0].body.content, /off the waitlist and riding/);
  assert.match(got[0].body.content, /at 07:30/);
  // the same rider moving up on the same ride again does not send a second message
  await app.post('/api/rsvps', { rideId: r.id }, { token: a });
  await app.post('/api/rsvps/cancel', { rideId: r.id }, { token: b });
  await app.post('/api/rsvps', { rideId: r.id }, { token: b });
  await app.post('/api/rsvps/cancel', { rideId: r.id }, { token: a });
  assert.equal(dmsTo('1003').length, 1, 'one message per rider per ride');
});

test('a guest who types a linked rider\'s Zwift ID cannot make that rider receive messages; the club channel still announces the move', async () => {
  const a = await app.memberSession('1002');
  await link('1003'); await app.post('/api/comms/auto', { nudge: true }, A);
  const r = await ride({});
  await app.post('/api/rsvps', { rideId: r.id }, { token: a }); await sleep(4);
  await app.post('/api/rsvps', { rideId: r.id, name: 'Guest Gus', zwid: '1003' });   // a guest claiming rider 1003
  app.world.discord.length = 0;
  await app.post('/api/rsvps/cancel', { rideId: r.id }, { token: a });
  assert.equal(world.dms.length, 0, 'the typed Zwift ID is ignored: only a signed-in member\'s own session links an RSVP to a rider');
  assert.ok(app.world.discord.some(p => /Guest Gus\*\* moves up from the waitlist/.test(p.body.content)), 'the channel post is unchanged');
});

test('a Ride On sends the rider one anonymous message per ride, however many clubmates cheer them', async () => {
  const [a, b, c] = [await app.memberSession('1002'), await app.memberSession('1003'), await app.memberSession('1004', { name: 'Cy Rider' })];
  await link('1003'); await app.post('/api/comms/auto', { nudge: true }, A);
  const r = await ride({ date: h.ymd(0), max: 10 });
  for (const t of [a, b, c]) { await app.post('/api/rsvps', { rideId: r.id }, { token: t }); await sleep(4); }
  const names = (await app.get('/api/state')).body.rsvps[r.id].map(x => x.name);
  const bName = names[1], cName = names[2];
  assert.equal((await app.post('/api/rides/rideon', { rideId: r.id, name: bName }, { token: a })).status, 200);
  assert.equal(dmsTo('1003').length, 1);
  assert.match(dmsTo('1003')[0].body.content, /A clubmate gave you a Ride On after "Msg ride \d+"/);
  assert.doesNotMatch(dmsTo('1003')[0].body.content, new RegExp(names[0]), 'it never says who');
  await app.post('/api/rides/rideon', { rideId: r.id, name: bName }, { token: c });                // a second clubmate cheers
  await app.post('/api/rides/rideon', { rideId: r.id, name: bName }, { token: a });                // a takes theirs back
  await app.post('/api/rides/rideon', { rideId: r.id, name: bName }, { token: a });                // and gives it again
  assert.equal(dmsTo('1003').length, 1, 'one message per rider per ride');
  const toC = await app.post('/api/rides/rideon', { rideId: r.id, name: cName }, { token: a });   // c has no linked Discord
  assert.equal(toC.status, 200); assert.equal(world.dms.length, 1, 'cheering a rider with no linked Discord works and sends nothing');
});

test('nothing private leaks: the public state carries no Zwift IDs, and removing or cancelling clears the link', async () => {
  const a = await app.memberSession('1002');
  const r = await ride({ max: 5 });
  await app.post('/api/rsvps', { rideId: r.id }, { token: a });
  const state = (await app.get('/api/state')).body;
  assert.deepEqual(Object.keys(state).sort(), ['locks', 'rides', 'rsvps', 'signups']);
  assert.deepEqual(Object.keys(state.rsvps[r.id][0]).sort(), ['name', 'ts'], 'an RSVP is only a name and a time');
  const links = () => Object.keys((app.world.db['cg:rsvp:zwid']) || {}).filter(f => f.startsWith(`${r.id}|`));
  assert.equal(links().length, 1, 'the private link exists');
  await app.post('/api/rsvps/cancel', { rideId: r.id }, { token: a });
  assert.equal(links().length, 0, 'cancelling removes it');
  await app.post('/api/rsvps', { rideId: r.id }, { token: a });
  assert.equal(links().length, 1);
  await app.post('/api/rides/remove', { id: r.id }, A);
  assert.equal(links().length, 0, 'removing the ride removes it');
});

test('the day-before ride message goes to each going rider with a linked Discord, with a one-tap link that frees the place', async () => {
  const [a, b] = [await app.memberSession('1002'), await app.memberSession('1003')];
  const r = await ride({ max: 5 });
  await app.post('/api/rsvps', { rideId: r.id }, { token: a }); await sleep(4); await app.post('/api/rsvps', { rideId: r.id }, { token: b });
  await link('1002'); await app.post('/api/comms/auto', { nudge: true }, A);
  await app.call('GET', '/api/cron/tick', { headers: { Authorization: 'Bearer cron-secret' } });
  assert.equal(dmsTo('1003').length, 0, 'not linked, no message');
  const got = dmsTo('1002'); assert.equal(got.length, 1);
  const t = /skip\.html\?t=([\w.-]+)/.exec(got[0].body.content)[1];
  assert.equal((await app.post('/api/public/ride/skip', { t: 'bad' })).status, 400);
  assert.equal((await app.post('/api/public/ride/skip', { t })).status, 200);
  const state = (await app.get('/api/state')).body;
  assert.deepEqual((state.rsvps[r.id] || []).map(x => x.name).length, 1, 'one rider left on the ride');
});

test('ride photos: only a rider who was going adds one, bad or big pictures are refused, members see it, owner or staff remove it', async () => {
  const [a, b] = [await app.memberSession('1002'), await app.memberSession('1003')];
  const r = await ride({ date: h.ymd(0), max: 5 });
  await app.post('/api/rsvps', { rideId: r.id }, { token: a });
  const img = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
  assert.equal((await app.post('/api/rides/photos', { rideId: r.id, img }, { token: b })).status, 403, 'not on the ride');
  assert.equal((await app.post('/api/rides/photos', { rideId: r.id, img: 'http://evil/x.jpg' }, { token: a })).status, 400);
  assert.equal((await app.post('/api/rides/photos', { rideId: r.id, img: 'data:image/jpeg;base64,' + 'A'.repeat(230000) }, { token: a })).status, 413);
  assert.equal((await app.post('/api/rides/photos', { rideId: r.id, img, caption: 'Great <b>ride</b>' }, { token: a })).status, 200);
  const seen = (await app.get('/api/rides/photos', { token: b })).body;
  assert.equal(seen.photos.length, 1); assert.equal(seen.photos[0].mine, false); assert.equal(seen.canAdd.length, 0);
  assert.equal((await app.post('/api/rides/photos/remove', { id: seen.photos[0].id }, { token: b })).status, 401);   // someone else's: staff only
  assert.equal((await app.post('/api/rides/photos/remove', { id: seen.photos[0].id }, { token: admin })).status, 200);
  assert.equal((await app.get('/api/rides/photos', { token: a })).body.photos.length, 0);
});

test('staff signing a rider up by name and Zwift ID links the rider; a guest-typed Zwift ID does not', async () => {
  const r = await ride({ max: 5 });
  assert.equal((await app.post('/api/rsvps', { rideId: r.id, name: 'Staffed Rider', zwid: '1010' }, A)).status, 200);
  assert.equal((await app.post('/api/rsvps', { rideId: r.id, name: 'Guest Rider', zwid: '1011' })).status, 200);
  const links = app.world.db['cg:rsvp:zwid'] || {};
  assert.equal(links[`${r.id}|staffed rider`], '1010');
  assert.equal(links[`${r.id}|guest rider`], undefined);
});

test('a going member can bring one friend, who takes a place and leaves with the member', async () => {
  const m = await app.memberSession('1020');
  const r = await ride({ max: 5 });
  assert.equal((await app.post('/api/rsvps/guest', { rideId: r.id, guest: 'Pal' }, { token: m })).status, 400);   // not going yet
  await app.post('/api/rsvps', { rideId: r.id }, { token: m });
  assert.equal((await app.post('/api/rsvps/guest', { rideId: r.id, guest: 'Pal' }, { token: m })).status, 200);
  assert.equal((await app.post('/api/rsvps/guest', { rideId: r.id, guest: 'Other' }, { token: m })).status, 409);   // one +1 each
  let rs = (await app.get('/api/state')).body.rsvps[r.id];
  assert.equal(rs.length, 2); assert.ok(rs.some(x => /^Pal \(\+1 /.test(x.name))); assert.ok(rs.every(x => x.guestOf === undefined));
  await app.post('/api/rsvps/cancel', { rideId: r.id }, { token: m });
  rs = (await app.get('/api/state')).body.rsvps[r.id] || [];
  assert.equal(rs.length, 0);
});

test('the personal reminder shows the ride time in the rider\'s own time zone', async () => {
  const [z] = ['1021'];
  const m = await app.memberSession(z);
  await app.post('/api/me/tz', { zone: 'America/New_York' }, { token: m });
  await link(z); await app.post('/api/comms/auto', { nudge: true }, A);
  const r = await ride({ date: h.ymd(0), time: '12:00', max: 5 });
  await app.post('/api/rsvps', { rideId: r.id }, { token: m });
  await app.call('GET', '/api/cron/tick', { headers: { Authorization: 'Bearer cron-secret' } });
  await sleep(50);
  const dm = dmsTo(z).map(d => d.content || d.text || JSON.stringify(d)).join(' ');
  assert.match(dm, /12:00 UTC/); assert.match(dm, /New York for you/);
});

test('a social ride downloads as a calendar file, timed in UTC, with no sign-in', async () => {
  const r = await ride({ date: '2026-12-20', time: '07:30', route: 'Hilly', max: 5 });
  const res = await app.call('GET', `/api/public/ride/ics?id=${r.id}`);
  assert.equal(res.status, 200); const body = typeof res.body === 'string' ? res.body : String(res.text || res.body);
  assert.match(body, /BEGIN:VEVENT/); assert.match(body, /DTSTART:20261220T073000Z/); assert.match(body, /DTEND:20261220T090000Z/); assert.match(body, /Route: Hilly/);
  assert.equal((await app.call('GET', '/api/public/ride/ics?id=nope')).status, 404);
});

test('quiet hours: a rider\'s own window stops automatic messages, including windows that run over midnight', async () => {
  const m = await app.memberSession('1030');
  assert.deepEqual((await app.get('/api/me/quiet', { token: m })).body.on, false);
  assert.equal((await app.post('/api/me/quiet', { on: true, from: '25:00', to: '07:00', zone: 'UTC' }, { token: m })).status, 400);
  assert.equal((await app.post('/api/me/quiet', { on: true, from: '00:00', to: '23:59', zone: 'Mars/Base' }, { token: m })).status, 400);
  await link('1030'); await app.post('/api/comms/auto', { nudge: true }, A);
  // a window covering the whole day: nothing is sent
  assert.equal((await app.post('/api/me/quiet', { on: true, from: '00:00', to: '23:59', zone: 'UTC' }, { token: m })).status, 200);
  const r = await ride({ date: h.ymd(0), time: '12:00', max: 5 });
  await app.post('/api/rsvps', { rideId: r.id }, { token: m });
  await app.call('GET', '/api/cron/tick', { headers: { Authorization: 'Bearer cron-secret' } }); await sleep(50);
  assert.equal(dmsTo('1030').length, 0);
});

test('quiet-hours windows: same-day and over-midnight, in the rider\'s own zone', () => {
  const c = require('../lib/comms')({ redis: async () => [], HttpError: Error, text: () => '', requireRole: () => {}, roleFromRequest: () => '', memberFromRequest: () => null, discord: async () => true, push: null, templates: () => ({}), nudges: () => [] });
  const at = iso => Date.parse(iso);
  const night = { on: true, from: '22:00', to: '07:00', zone: 'UTC' };
  assert.equal(c.inQuiet(night, at('2026-12-09T23:30:00Z')), true);
  assert.equal(c.inQuiet(night, at('2026-12-09T03:00:00Z')), true);
  assert.equal(c.inQuiet(night, at('2026-12-09T12:00:00Z')), false);
  assert.equal(c.inQuiet({ ...night, zone: 'America/New_York' }, at('2026-12-09T03:30:00Z')), true);    // 22:30 in New York
  assert.equal(c.inQuiet({ ...night, zone: 'America/New_York' }, at('2026-12-09T12:00:00Z')), false);   // 07:00 there: window over
  assert.equal(c.inQuiet({ on: true, from: '13:00', to: '14:00', zone: 'UTC' }, at('2026-12-09T13:30:00Z')), true);
  assert.equal(c.inQuiet({ ...night, on: false }, at('2026-12-09T23:30:00Z')), false);
});

test('away mode: a rider away until a date gets no automatic messages, and can come back early', async () => {
  const a = await app.memberSession('1002');
  assert.equal((await app.post('/api/me/away', { until: '2020-01-01' }, { token: a })).status, 400);
  assert.equal((await app.post('/api/me/away', { until: h.ymd(400) }, { token: a })).status, 400);
  assert.equal((await app.post('/api/me/away', { until: h.ymd(5) }, { token: a })).status, 200);
  assert.equal((await app.get('/api/me/away', { token: a })).body.until, h.ymd(5));
  assert.equal((await app.post('/api/me/away', { until: '' }, { token: a })).body.until, '');
  assert.equal((await app.get('/api/me/away', { token: a })).body.until, '');
});

test('away mode really holds back the automatic ride message', async () => {
  const m = await app.memberSession('1031');
  await link('1031'); await app.post('/api/comms/auto', { nudge: true }, A);
  assert.equal((await app.post('/api/me/away', { until: h.ymd(3) }, { token: m })).status, 200);
  const r = await ride({ date: h.ymd(0), time: '12:00', max: 5 });
  await app.post('/api/rsvps', { rideId: r.id }, { token: m });
  await app.call('GET', '/api/cron/tick', { headers: { Authorization: 'Bearer cron-secret' } }); await sleep(50);
  assert.equal(dmsTo('1031').length, 0);
});
