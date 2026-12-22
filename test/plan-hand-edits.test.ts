import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPlace, saveDay, saveStops, saveTrip } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage } from './helpers/map-page.js';

// What a change by hand does to the rest of a plan: new trip dates move every day's date, and a day's travel follows
// its stops. Four places on a line north of Rotorua, about 20 km apart.
const P = { hahei: { lat: -36.84, lng: 175.8 }, rotorua: { lat: -38.14, lng: 176.25 }, A: { lat: -37.2, lng: 175.9 }, B: { lat: -37.5, lng: 176.0 }, C: { lat: -37.8, lng: 176.1 } };
const item = (title: 'A' | 'B' | 'C', start_time: string | null, minutes = 60) => ({ title: `Place ${title}`, place_name: `Place ${title}`, start_time, minutes, ...P[title] });
const leg = (from: string, to: string, a: any, b: any, more = {}) => ({ from, to, mode: 'drive', minutes: 33, km: 30, est: false, from_pt: a, to_pt: b, ...more });

async function setup(day: any = null, trip: any = {}) {
  const s = await memStore();
  const sam = await s.addUser('Sam', 'sam', '1');
  const pin = await addPlace(s, sam.id, 'Place B', P.B.lat, P.B.lng);
  const t = await saveTrip(s, { name: 'NZ', countries: ['NZ'], members: ['Sam'], start_date: '2026-11-01', end_date: '2026-11-05', transport: 'campervan',
    start_place: { name: 'Hahei', ...P.hahei, country: 'NZ' }, prefs: { pace: 'packed' }, ...trip });
  const st = await saveStops(s, t.id, [{ place_name: 'Rotorua', ...P.rotorua, nights: 4 }]);
  if (day) await saveDay(s, { trip_id: t.id, day_no: 1, stop_id: st.stops[0].id, ...day });
  const r = await seededPage(s, t.id);
  r.state.pins = [pin];
  const d1 = () => r.page.curPlan().days.find((d: any) => d.day_no === 1);
  const legs = (v = d1()) => v.travel.map((l: any) => `${l.from} > ${l.to}`);
  const stored = async () => (await r.state.db.doc(r.page.dayPath(t.id, 1)).get()).data().variants[0];
  return { ...r, d1, legs, stored };
}
const abc = () => ({
  items: [item('A', '09:00'), item('B', '11:00'), item('C', '13:00')],
  travel: [leg('Hahei', 'Place A', P.hahei, P.A), leg('Place A', 'Place B', P.A, P.B), leg('Place B', 'Place C', P.B, P.C), leg('Place C', 'Rotorua', P.C, P.rotorua)],
});

test('new trip dates: every day shows its new date, and planned days ask for a look', async () => {
  const { page, stored, d1 } = await setup(abc());
  await page.saveFrame(page.curPlan(), { start_date: '2026-12-01', end_date: '2026-12-05', start: 'Hahei', transport: 'campervan' });
  assert.equal(page.planDays(page.curPlan())[0].date, '2026-12-01');
  assert.match((await stored()).recheck, /another date/);
  assert.deepEqual(d1().items.map((i: any) => i.title), ['Place A', 'Place B', 'Place C'], 'the plan itself stays');
  await page.loadPlan();
  assert.equal(page.planDays(page.curPlan())[0].date, '2026-12-01', 'also after loading again');
});

test('a day saved before this fix, with an old date in storage, shows the right one', async () => {
  const { page } = await setup({ ...abc(), date: '2025-01-01' });
  assert.equal(page.planDays(page.curPlan())[0].date, '2026-11-01');
});

test('only the last day changes: no day moves, none asks for a look', async () => {
  const { page, stored } = await setup(abc());
  await page.saveFrame(page.curPlan(), { start_date: '2026-11-01', end_date: '2026-11-08', start: 'Hahei', transport: 'campervan' });
  assert.equal((await stored()).recheck ?? null, null);
});

test('two stops swapped: legs between stops that still follow each other stay, the others are estimated again', async () => {
  const { page, d1, legs } = await setup(abc());
  await page.moveItem(d1(), 1, 1);
  assert.deepEqual(legs(), ['Hahei > Place A', 'Place A > Place C', 'Place C > Place B', 'Place B > Rotorua']);
  assert.deepEqual(d1().travel.map((l: any) => l.est), [false, true, true, true]);
  assert.equal(d1().travel[0].minutes, 33, 'the timed leg is kept');
  await page.loadPlan();
  assert.deepEqual(legs(), ['Hahei > Place A', 'Place A > Place C', 'Place C > Place B', 'Place B > Rotorua'], 'saved');
});

test('a drag over two places gives the same travel as two single moves', async () => {
  const one = await setup(abc()), two = await setup(abc());
  await one.page.moveItemTo(one.d1(), 0, 2);
  await two.page.moveItem(two.d1(), 0, 1);
  await two.page.moveItem(two.d1(), 1, 1);
  assert.deepEqual(one.legs(), ['Hahei > Place B', 'Place B > Place C', 'Place C > Place A', 'Place A > Rotorua']);
  assert.deepEqual(two.legs(), one.legs());
});

test('a stop taken out closes the gap; undo brings its travel back', async () => {
  const { page, d1, legs } = await setup(abc());
  const before = await page.removeItem(page.curPlan(), d1(), 1);
  assert.deepEqual(legs(), ['Hahei > Place A', 'Place A > Place C', 'Place C > Rotorua']);
  await page.restoreDay(page.curPlan(), 1, before);
  assert.deepEqual(legs(), ['Hahei > Place A', 'Place A > Place B', 'Place B > Place C', 'Place C > Rotorua']);
});

test('a day built by hand gets its travel, and says when there is no time for it', async () => {
  const { page, d1, legs } = await setup({ items: [item('A', '09:00')] });
  await page.addItemByHand(page.curPlan(), 1, { title: 'Place B', time: '10:00', minutes: 60 });
  assert.deepEqual(legs(), ['Hahei > Place A', 'Place A > Place B', 'Place B > Rotorua']);
  assert.ok(page.checkDay(d1().items, d1().travel, {}).some((w: string) => /0 min between "Place A" and "Place B"/.test(w)));
  await page.addItemByHand(page.curPlan(), 1, { title: 'Coffee', time: '08:30', minutes: 15 });
  assert.equal(legs().length, 3, 'something without a place changes no travel');
});

test('a new day starts with the way there and on to the night', async () => {
  const { page, legs } = await setup();
  await page.addItemByHand(page.curPlan(), 1, { title: 'Place B', time: '10:00', minutes: 60 });
  assert.deepEqual(legs(), ['Hahei > Place B', 'Place B > Rotorua']);
});

test('something without a place on an empty day invents no travel', async () => {
  const { page, legs } = await setup();
  await page.addItemByHand(page.curPlan(), 1, { title: 'Ferry to town', time: '', minutes: '' });
  assert.deepEqual(legs(), []);
  await page.addItemByHand(page.curPlan(), 1, { title: 'Place B', time: '10:00', minutes: 60 });
  assert.deepEqual(legs(), ['Hahei > Place B', 'Place B > Rotorua']);
});

test('a booked or timetabled ride is never replaced: the day asks for a look instead', async () => {
  for (const more of [{ booked: true }, { mode: 'transit', line: 'InterCity 6431', depart: '10:10' }, { mode: 'ferry' }, { mode: 'bus' }, { mode: 'train' }]) {
    const day = abc();
    day.travel[1] = leg('Place A', 'Place B', P.A, P.B, more);
    const { page, d1, stored } = await setup(day);
    const was = JSON.stringify(d1().travel);
    await page.moveItem(d1(), 0, 1);
    assert.equal(JSON.stringify(d1().travel), was);
    assert.match((await stored()).recheck, /left as it was/);
  }
  // The same ride elsewhere in the day is no reason to stop.
  const day = abc();
  day.travel[0] = leg('Hahei', 'Place A', P.hahei, P.A, { booked: true });
  const { page, d1, legs } = await setup(day);
  await page.moveItem(d1(), 1, 1);
  assert.deepEqual(legs(), ['Hahei > Place A', 'Place A > Place C', 'Place C > Place B', 'Place B > Rotorua']);
  assert.equal(d1().travel[0].booked, true);
});

test('travel modes: a short way is walked, a public transport trip estimates public transport', async () => {
  const near = { lat: P.A.lat + 0.005, lng: P.A.lng };
  const { page, d1 } = await setup({ items: [item('A', '09:00')] }, { transport: 'public' });
  d1().items.push({ ...item('A', '10:30'), id: 'x', title: 'Garden', place_name: 'Garden', ...near });
  await page.addItemByHand(page.curPlan(), 1, { title: 'Place B', time: '13:00', minutes: 60 });
  const [, walk, bus] = d1().travel;
  assert.deepEqual([walk.mode, walk.km, walk.minutes], ['walk', 0.7, 9]);
  assert.equal(bus.mode, 'transit');
});

test('at the computer the new legs are timed; a day changed meanwhile gets no time on the wrong leg', async () => {
  const { page, state, d1, legs } = await setup(abc());
  await page.moveItem(d1(), 1, 1);
  let first = true;
  state.mcp = { callTool: async (_s: string, _t: string, a: any) => {
    if (first) { first = false; await page.moveItem(d1(), 0, 1); }
    const km = Math.round(page.distanceKm(a.points[0], a.points[1]));
    return { legs: [{ minutes: km, km }] };
  } };
  await page.checkEstLegs(page.curPlan());
  await page.checkEstLegs(page.curPlan());
  assert.deepEqual(legs(), ['Hahei > Place C', 'Place C > Place A', 'Place A > Place B', 'Place B > Rotorua']);
  for (const l of d1().travel) assert.deepEqual([l.est, l.minutes], [false, Math.round(page.distanceKm(l.from_pt, l.to_pt))], `${l.from} > ${l.to}`);
});
