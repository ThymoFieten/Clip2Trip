import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSrc } from '../artifact/tools/load-src.mjs';
import { onlyOnScreen } from '../artifact/src/evidence.js';
import { openOn } from '../artifact/src/plan/hours.js';
import { DAY_CHECKS, realRides, setupTrip, type Backend, type Sample } from '../bench/plan.js';
import { TRIPS } from '../bench/trips.js';
import { geocode } from '../lib/local/geocode.js';
import { timetableDay, travelTime } from '../lib/local/plan.js';
import { memStore } from './helpers/mem-store.js';

// Three things the map took from the model's word: how long rides take, on which days places are shut, and names that are only in the video.

// ---------- Opening days ----------
test('opening hours: which days a place is shut, and "not known" for what the map cannot read', () => {
  // 3 to 9 May 2027 is a Monday to a Sunday. o: open, x: shut, ?: not known.
  const week = (h: string | null) => [3, 4, 5, 6, 7, 8, 9].map((d) => { const o = openOn(h, `2027-05-0${d}`); return o == null ? '?' : o ? 'o' : 'x'; }).join('');
  for (const [hours, days] of [
    ['Tu-Su 09:00-17:00', 'xoooooo'], ['Mo,Th,Sa-Su 09:00-18:00; Tu off; We,Fr 09:00-21:00; Jan 01,May 01,Dec 25 off', 'oxooooo'], ['Fr-Mo 10:00+', 'oxxxooo'],
    ['Mo-Fr 08:00-12:00,14:00-18:00, Sa 10:00-12:00', 'oooooox'], ['Apr-Oct: Tu-Su 09:00-18:30, Nov-Mar: Tu-Su 09:00-17:30', 'xoooooo'], ['Nov-Mar 10:00-16:00', 'xxxxxxx'],
    ['24/7', 'ooooooo'], ['09:00-17:00', 'ooooooo'], ['sunrise-sunset', 'ooooooo'], ['Mo-Su 09:00-17:00; PH off', 'ooooooo'], ['Tu-Su 10:00-17:00; PH Tu-Su 10:00-17:00', 'xoooooo'],
    ['Su[2] 10:00-12:00', 'xxxxxxo'], ['Su[1,-1] 10:00-12:00', 'xxxxxxx'], ['Mo-Sa 09:00-18:00; May 4 off', 'oxoooox'],
    ['Mo off', 'x??????'], ['PH off', '???????'], ['"by appointment"', '???????'], ['Mo-Fr 10:00-18:00 || "ask"', '???????'], ['week 1-20 Mo-Fr 10:00-12:00', '???????'], ['Mo-Sa 08:00-20:00; easter off', '??????x'], ['', '???????'], [null, '???????'],
  ] as const) assert.equal(week(hours), days, String(hours));
  assert.deepEqual([openOn('Oct-Mar 10:00-16:00', '2027-01-05'), openOn('Tu 10:00-16:00', 'nonsense')], [true, null], 'over the new year');
});

const open = async (id: string, sample: Sample | null = null, backend: Backend | null = null) => {
  const sc = TRIPS.find((t) => t.id === id)!, r = await setupTrip(sc, { sample, backend, verdicts: true, stops: sc.gold });
  return { ...r, sc, plan: r.page.curPlan() };
};
const lineOf = (prompt: string, head: string) => JSON.parse(prompt.split('\n').find((x) => x.startsWith(head))!.slice(head.length));
const jp = TRIPS.find((t) => t.id === 'jp')!;
/** OpenStreetMap with the trip's own places, and the opening hours given here. */
const osm = (hours: Record<string, string>, asked: string[] = []) => async (q: string) => {
  asked.push(q);
  const p = jp.places.find((x) => x.name === q);
  return p ? [{ name: q, names: [q], display: q, lat: p.lat, lng: p.lng, type: 'tourism/museum', cc: 'JP', src: 'nominatim', hours: hours[q] ?? null }] : [];
};
const noRides = async () => ({ legs: [] });

test('opening hours: a café inside the museum does not speak for the museum', async () => {
  const { page } = await open('jp');
  const p = { place_name: 'Ghibli Museum', country: 'JP', lat: 35.6962, lng: 139.5704, category: 'activity' };
  const row = (name: string, hours: string | null, more = {}) => ({ name, names: [name], lat: 35.6962, lng: 139.5704, type: 'tourism/museum', cc: 'JP', hours, ...more });
  assert.equal(page.hoursIn(p, [row('Ghibli Museum', 'We-Mo 10:00-18:00')]), 'We-Mo 10:00-18:00');
  assert.equal(page.hoursIn(p, [row('Ghibli Museum', null), row('Ghibli Museum Café', 'Mo 10:00-18:00', { type: 'amenity/cafe' })]), null);
  assert.equal(page.hoursIn(p, [row('Ghibli Museum', 'Mo off', { lat: 35.8 })]), null, 'a namesake elsewhere');
});

test('build days: the opening hours decide on which days a place is shut, not what the model remembers', async () => {
  const days = new Map<number, string>(), asked: string[] = [];
  let outline = '';
  const r: any = await open('jp', async (prompt) => {
    const plan = r.page.curPlan(), ref = r.page.placeRefs(plan), id = (name: string) => ref.short(ref.places.find((x: any) => x.p.place_name === name));
    // Day 2 is a Tuesday. The model puts the museum there, and has Shibuya Sky wrong: that is open every day.
    if (prompt.startsWith('You outline')) { outline = prompt; return { text: JSON.stringify({ days: [{ day_no: 2, places: [id('Ghibli Museum')] }], closed: [{ id: id('Shibuya Sky'), weekdays: ['Tuesday'] }] }) }; }
    const n = Number(/You plan day (\d+)/.exec(prompt)![1]); if (!days.has(n)) days.set(n, prompt);
    return { text: JSON.stringify({ items: [{ start_time: '11:00', minutes: 60, title: 'Coffee', kind: 'meal' }] }) };
  }, { geocode: osm({ 'Ghibli Museum': 'We-Mo 10:00-18:00', 'Shibuya Sky': 'Mo-Su 10:00-22:30' }, asked), travelTime: noRides });
  await r.page.buildDays();
  const row = (name: string) => lineOf(outline, 'Saved places: ').find((p: any) => p.name === name);
  assert.ok(row('Ghibli Museum').closed_days.includes(2) && !row('Ghibli Museum').closed_days.includes(1));
  assert.deepEqual([row('Shibuya Sky').closed_days, 'closed_days' in row('Sensō-ji')], [[], false], 'open every day is known too; no hours is not');
  const offered = (n: number) => lineOf(days.get(n)!, 'Saved places nearby: ').map((p: any) => p.name);
  assert.ok(!offered(2).includes('Ghibli Museum') && offered(1).includes('Ghibli Museum') && offered(2).includes('Shibuya Sky'));
  assert.equal(asked.filter((q) => q === 'Ghibli Museum').length, 1, 'looked up once for the whole trip');
});

test('a day: a place that is shut goes back to the model, and a day that keeps it says so', async () => {
  const prompts: string[] = [], hours = { 'Ghibli Museum': 'We-Mo 10:00-18:00' };
  const run = async (second: (id: (n: string) => string) => object) => {
    prompts.length = 0;
    const r: any = await open('jp', async (prompt) => {
      prompts.push(prompt);
      const ref = r.page.placeRefs(r.page.curPlan()), id = (name: string) => ref.short(ref.places.find((x: any) => x.p.place_name === name));
      return { text: JSON.stringify({ items: [prompts.length === 1 ? { start_time: '11:00', minutes: 60, title: 'Ghibli Museum', place_id: id('Ghibli Museum') } : second(id)] }) };
    }, { geocode: osm(hours), travelTime: noRides });
    return { r, out: await r.page.runDraft(r.plan, 2, { asks: ['the Ghibli Museum please'] }) };
  };
  const { out } = await run((id) => ({ start_time: '11:00', minutes: 60, title: 'Sensō-ji', place_id: id('Sensō-ji') }));
  assert.equal(lineOf(prompts[0]!, 'Saved places nearby: ').find((p: any) => p.name === 'Ghibli Museum').closed_today, true);
  assert.match(prompts[1]!, /problems the map found.*"Ghibli Museum" is closed on Tue/);
  assert.deepEqual([out.variant.items[0].title, out.warnings.length], ['Sensō-ji', 0]);
  const kept = await run((id) => ({ start_time: '12:00', minutes: 60, title: 'Ghibli Museum', place_id: id('Ghibli Museum') }));
  assert.ok(kept.out.warnings.some((w: string) => /Ghibli Museum" is closed on Tue/.test(w)));
  assert.ok(kept.r.page.dayWarnings(kept.r.plan, { ...kept.out.variant, day_no: 2 }).some((w: string) => /closed/.test(w)), 'also once it is saved');
  assert.deepEqual(kept.r.page.dayWarnings(kept.r.plan, { ...kept.out.variant, day_no: 3 }), [], 'moved to a day it is open');
});

test('geocode: the opening hours come along; an answer from before they were kept is asked again, once, and never lost', async () => {
  const s = await memStore();
  const row = (extratags?: object) => ({ name: 'Louvre', display_name: 'Louvre', lat: '48.86', lon: '2.33', category: 'tourism', type: 'museum', address: { country_code: 'fr' }, extratags });
  await s.execute(`insert into geocode_cache (q, cc, results) values ('louvre', 'fr', '[{"name":"Louvre","names":[],"lat":48.86,"lng":2.33,"type":"tourism/museum"}]')`);
  const urls: string[] = [], never = async () => { throw new Error('no network'); }, now = async (u: string) => (urls.push(u), Response.json([row({ opening_hours: 'We-Mo 09:00-18:00' })]));
  assert.equal((await geocode(s, 'Louvre', 'FR', never)).length, 1, 'nobody needs the hours: the cache is fine');
  assert.equal((await geocode(s, 'Louvre', 'FR', never, true)).length, 1, 'no internet: the place stays');
  assert.equal((await geocode(s, 'Louvre', 'FR', now, true))[0]!.hours, 'We-Mo 09:00-18:00');
  assert.equal((await geocode(s, 'Louvre', 'FR', never, true))[0]!.hours, 'We-Mo 09:00-18:00');
  assert.ok(urls.length === 1 && urls[0]!.includes('extratags=1'));
});

// ---------- Rides ----------
test('timetable: a date too far ahead becomes the same weekday soon', () => {
  const now = Date.parse('2026-12-27T14:00:00Z'), wd = (d: string) => new Date(d).getUTCDay();
  assert.equal(timetableDay('2027-01-20', now), '2027-01-20');
  const far = timetableDay('2027-08-03', now), past = timetableDay('2026-12-01', now);
  assert.deepEqual([wd(far), wd(past)], [wd('2027-08-03'), wd('2026-12-01')]);
  for (const d of [far, past]) assert.ok(d >= '2027-01-10' && d < '2027-01-17', d);
});

test('travel_time transit: a clock time without an offset is local there, whatever the longitude suggests', async () => {
  const s = await memStore(), urls: URL[] = [];
  const day = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  // Santiago de Compostela: by its longitude an hour behind London, by the clock an hour (or two) ahead of it.
  const fake = async (u: string) => {
    const url = new URL(u), at = Date.parse(url.searchParams.get('time')!); urls.push(url);
    return Response.json({ itineraries: [{ startTime: new Date(at).toISOString(), endTime: new Date(at + 3600000).toISOString(), duration: 3600, transfers: 0, legs: [{ mode: 'RAIL', duration: 3600, startTime: new Date(at).toISOString(), displayName: 'AVE', from: { name: 'A', tz: 'Europe/Madrid' }, to: { name: 'B', tz: 'Europe/Lisbon' } }] }] });
  };
  const pts = [{ lat: 42.88, lng: -8.54 }, { lat: 41.15, lng: -8.61 }];
  const r = await travelTime(s, pts, 'transit', `${day}T09:00`, fake);
  assert.equal(urls.length, 2, 'asked again with the time zone the timetable gave');
  assert.deepEqual([r.legs[0].options[0].depart, r.legs[0].options[0].arrive, r.legs[0].sample], [`${day} 09:00`, `${day} 09:00`, undefined], 'an hour later by the clock of Portugal, which is an hour behind');
  await travelTime(s, pts, 'transit', `${day}T11:00`, fake);
  assert.equal(urls.length, 3, 'the time zone is remembered');
  const far = await travelTime(s, pts, 'transit', '2035-06-05T09:00', fake);
  assert.equal(far.legs[0].sample, true);
  assert.equal(new Date(far.legs[0].date).getUTCDay(), new Date('2035-06-05').getUTCDay());
});

const A = { lat: 35.68, lng: 139.77 }, B = { lat: 34.99, lng: 135.76 };
const opt = (depart: string, arrive: string, minutes: number, mode = 'highspeed_rail', line = 'Nozomi 1', date = '2027-04-06') => ({ depart: `${date} ${depart}`, arrive: `${date} ${arrive}`, minutes, transfers: 0, legs: [{ mode, line, depart, minutes }] });
const leg = (o: object = {}) => ({ from: 'Tokyo', to: 'Kyoto', mode: 'train', minutes: 60, depart: '09:00', arrive: '10:00', line: null, est: true, booked: false, from_pt: A, to_pt: B, ...o }) as any;

test('a ride takes the times of the timetable; one that does not go is said, and so is what stays an estimate', async () => {
  const times: string[] = [];
  let answer: any = {};
  const { page, state } = await open('jp', null, { geocode: async () => [], travelTime: async (_p, mode, time) => (times.push(`${mode} ${time}`), { legs: [answer] }) });
  const ride = async (l: any, a: any, keep = false) => { state.rides = null; answer = a; const r = await page.lookUpRide(l, page.rideKind(l.mode), '2027-04-06'); return r ? page.applyRide(l, r, keep) : 'none'; };
  const l1 = leg();
  assert.equal(await ride(l1, { options: [opt('08:57', '11:10', 133), opt('09:03', '11:18', 135), opt('09:30', '11:45', 135)] }), null);
  assert.deepEqual([l1.depart, l1.arrive, l1.minutes, l1.line, l1.est, page.rideNote(l1)], ['09:03', '11:18', 135, 'Nozomi 1', false, 'by the timetable']);
  assert.equal(times[0], 'transit 2027-04-06T08:55');
  // The walk to the platform is no part of the train.
  const walk = leg(), w = opt('08:55', '11:18', 143); w.legs[0]!.depart = '09:03';
  await ride(walk, { options: [w] });
  assert.deepEqual([walk.depart, walk.minutes], ['09:03', 135]);
  // Two ferries a day, not at eleven: the day goes back to the model with the times there are.
  const l2 = leg({ mode: 'ferry', to: 'Naxos', depart: '11:00' }); times.length = 0;
  assert.equal(await ride(l2, { options: [opt('07:30', '12:40', 310, 'ferry'), opt('17:30', '22:40', 310, 'ferry')] }), "The ferry to Naxos doesn't leave around 11:00: the timetable has 07:30, 17:30");
  assert.deepEqual([times.length, l2.minutes, page.rideNote(l2)], [2, 60, 'not in the timetable: check the time']);
  // A bus where they wanted a train is not that train.
  const l3 = leg();
  assert.equal(await ride(l3, { options: [opt('09:00', '15:00', 360, 'bus')] }), 'none');
  assert.deepEqual([l3.minutes, page.rideNote(l3)], [60, 'estimate: check the timetable']);
  // Their date isn't out yet: how long it takes counts, when it leaves is not taken from another week.
  const l4 = leg();
  await ride(l4, { sample: true, date: '2027-01-12', options: [opt('09:20', '11:35', 135, undefined, undefined, '2027-01-12')] });
  assert.deepEqual([l4.depart, l4.arrive, l4.minutes, l4.line, page.rideNote(l4)], ['09:00', '11:15', 135, null, 'usual timetable: check your date']);
  // Without a time only the minutes are known. A booked one is theirs.
  const l5 = leg({ depart: null, arrive: null });
  await ride(l5, { options: [opt('09:03', '11:18', 135)] });
  assert.deepEqual([l5.depart, l5.minutes, page.rideNote({ ...l5, booked: true })], [null, 135, null]);
  assert.deepEqual(['train', 'Shinkansen', 'bus', 'ferry', 'transit', 'flight', 'walk', 'campervan', 'shuttle'].map(page.rideKind), ['train', 'train', 'bus', 'ferry', 'transit', 'flight', null, null, null]);
});

test('a flight cannot be faster than the way takes in the air', async () => {
  const { page } = await open('jp');
  const fly = (minutes: number) => { const l = leg({ mode: 'flight', minutes, from_pt: { lat: 38.77, lng: -9.13 }, to_pt: { lat: 41.3, lng: 2.08 }, depart: '10:00', arrive: '12:00' }), said = page.fixFlight(l); return [l.minutes, l.arrive, said]; };
  assert.deepEqual(fly(115), [115, '12:00', null]);
  assert.deepEqual(fly(45).slice(0, 2), [105, '13:00']);
  assert.match(String(fly(45)[2]), /about 105 min in the air, not 45/);
});

test('a drafted day: the train gets its real times, and a day that no longer fits with them goes back', async () => {
  const prompts: string[] = [];
  const r: any = await open('jp', async (prompt) => {
    prompts.push(prompt);
    return { text: JSON.stringify({ items: [{ start_time: prompts.length === 1 ? '10:30' : '12:00', minutes: 60, title: 'Walk in Gion', place_name: 'Gion', lat: 35.0037, lng: 135.7751 }],
      travel: [{ from: 'Tokyo Station', to: 'Kyoto Station', mode: 'train', minutes: 80, depart: '09:00', arrive: '10:20', from_pt: A, to_pt: B }] }) };
  }, { geocode: async () => [], travelTime: async (_p: any, mode: string, time?: string) => (mode === 'transit' ? { legs: [{ options: [opt('09:03', '11:18', 135, undefined, undefined, time!.slice(0, 10))] }] } : { legs: [] }) } as Backend);
  const day = r.plan.stops[0].nights + 1, out = await r.page.runDraft(r.plan, day, { asks: [] });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1]!, /overlaps "Walk in Gion"/);
  assert.deepEqual([out.variant.travel[0].minutes, out.variant.travel[0].depart, out.variant.travel[0].timetable, out.faults.filter((f: any) => f.hard)], [135, '09:03', 'exact', []]);
});

test('a saved day keeps the departure they planned with, and asks for a look when the timetable has another', async () => {
  let asked = 0;
  const r: any = await open('jp', null, { geocode: async () => [], travelTime: async (_p: any, _m: string, time?: string) => (asked++, { legs: [{ options: [opt('09:40', '11:55', 135, undefined, undefined, time!.slice(0, 10))] }] }) } as Backend);
  const { page } = r, day = page.checkProposal(r.plan, 2, { items: [{ start_time: '13:00', minutes: 60, title: 'Lunch' }], travel: [leg()] }, false, null).variant;
  await page.writeDay(r.plan, 2, (c: any[]) => { c.push(day); });
  assert.equal(await page.checkEstLegs(page.curPlan()), 1);
  const v = page.curPlan().days.find((d: any) => d.day_no === 2);
  assert.deepEqual([v.travel[0].depart, v.travel[0].minutes, v.recheck], ['09:00', 135, 'The train to Kyoto leaves at 09:40 by the timetable, not at 09:00.']);
  const n = asked;
  await page.checkEstLegs(page.curPlan());
  assert.equal(asked, n, 'looked up once');
});

test('the route: a ride between two stops takes what the timetable says; a flight stays what the model wrote', async () => {
  const times: string[] = [];
  const { page, plan } = await open('jp', null, { geocode: async () => [], travelTime: async (_p: any, _m: string, time?: string) => (times.push(time!), { legs: [{ options: [opt('09:03', '11:18', 135, undefined, undefined, time!.slice(0, 10))] }] }) } as Backend);
  const stop = (id: string, nights: number) => ({ id, nights }), stops = [stop('a', 2), stop('b', 3), stop('c', 1)];
  const legs = stops.map((s, i) => ({ stop: s, by: [null, 'train, ~2 h', 'flight, ~4 h'][i], leg: { mode: 'transit', minutes: 50, est: true, from_pt: A, to_pt: B } }));
  await page.timeRouteRides(plan.trip, stops, legs);
  assert.deepEqual(legs.map((x: any) => [x.leg.minutes, x.leg.est]), [[135, false], [135, false], [50, true]]);
  const after = new Date(Date.parse(plan.trip.start_date) + 2 * 86400000).toISOString().slice(0, 10);
  assert.deepEqual(times, [`${plan.trip.start_date}T09:00`, `${after}T09:00`]);
});

test('eval: a ride shorter than the timetable or the distance allows is caught, a real one passes', async () => {
  const check = DAY_CHECKS.find((c) => c.id === 'timetable')!;
  const backend = { geocode: async () => [], travelTime: async () => ({ legs: [{ options: [opt('09:03', '11:18', 135)] }] }) } as Backend;
  const of = async (...travel: any[]) => { const c: any = { days: [{ travel }], state: {}, date: () => ({ ymd: '2027-04-06', wd: 2 }) }; c.state.realRides = await realRides(c, backend); return check.test(c); };
  assert.equal((await of(leg({ minutes: 130 }))).score, 1);
  assert.deepEqual(await of(leg({ minutes: 60 }), leg({ minutes: 140 })), { score: 0.5, detail: 'train Tokyo → Kyoto (day 1): 60 min, really 135' });
  assert.equal((await of(leg({ mode: 'flight', minutes: 15 }))).score, 0);
  assert.equal((await of(leg({ mode: 'bus', minutes: 15 }), leg({ mode: 'walk', minutes: 5 }))).score, null, 'no timetable for it: no opinion');
});

// ---------- Names only in the video ----------
test('a name only read from the video is one to check, until something else says so too', () => {
  const pin = (o: object = {}) => ({ id: 'a', evidence: 'on_screen', geo_source: 'osm', manual: false, ...o });
  assert.equal(onlyOnScreen([pin()]), true);
  assert.equal(onlyOnScreen([pin({ evidence: 'caption' })]), false);
  assert.equal(onlyOnScreen([pin({ manual: true })]), false, 'they said it looks right');
  assert.equal(onlyOnScreen([pin({ geo_source: 'manual' })]), false, 'the same spot as a pin placed by hand');
  assert.equal(onlyOnScreen([pin(), pin({ id: 'b' })]), false, 'two reels name it');
  assert.equal(onlyOnScreen([]), false);
});

test('"Looks right" keeps the pin where it is and settles it', async () => {
  const writes: any[] = [], pin: any = { id: 'a', reel_id: 'r', lat: -36.82751, lng: 175.78943, country: 'NZ', evidence: 'on_screen', geo_source: 'osm', manual: false };
  const { opConfirmPin } = loadSrc(['store/pin-changes.js'], { state: { pins: [pin] }, write: async (c: any[]) => void writes.push(...c), countryAt: () => 'NZ', reelById: () => null });
  await opConfirmPin(pin);
  assert.deepEqual(writes, [{ type: 'move_pins', pin_ids: ['a'], lat: -36.82751, lng: 175.78943, country: 'NZ' }]);
  assert.equal(onlyOnScreen([pin]), false);
});
