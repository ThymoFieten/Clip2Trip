import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveDay, saveStops, saveTrip } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { thinLine, routeLine } from '../lib/local/plan.js';
import { seededPage } from './helpers/map-page.js';

// Fixes from the integration test of 2026-12-11 (docs/planner-integration-todo.md, "Found"): travel days, no day lock,
// duration quick picks, legs that carry their points, Claude's route on the board, Build days, road shapes.
async function setup(days = true) {
  const s = await memStore();
  const sam = await s.addUser('Sam', 'sam', '1');
  const trip = await saveTrip(s, {
    name: 'VN', countries: ['VN'], members: ['Sam'], start_date: '2027-09-01', end_date: '2027-09-04', transport: 'public',
    start_place: { name: 'Hanoi', lat: 21.03, lng: 105.85, country: 'VN' }, end_place: { name: 'Hanoi', lat: 21.03, lng: 105.85, country: 'VN' },
    prefs: { pace: 'medium', wake: '07:30', travel_max_min: 300 },
  });
  const tripId = trip.id as string;
  await saveStops(s, tripId, [{ place_name: 'Sapa', lat: 22.33, lng: 103.84, nights: 2 }, { place_name: 'Hue', lat: 16.46, lng: 107.59, nights: 1 }]);
  if (days) await saveDay(s, { trip_id: tripId, day_no: 1, items: [{ start_time: '09:00', minutes: 60, title: 'Old Quarter walk' }] });
  const r = await seededPage(s, tripId);
  r.state.users = [{ id: sam.id, name: 'Sam' }];
  r.state.planUi = { view: 'days', day: null, branch: {} };
  const doc = async (n: number) => (await r.state.db.doc(r.page.dayPath(tripId, n)).get()).data();
  return { s, tripId, doc, ...r };
}

test('travel day: a long flight, night train or bus lifts the max-travel limit; driving limits stay; Claude can mark one', async () => {
  const { page } = await setup();
  const prefs = { travel_max_min: 300, drive_max_min: 240 };
  const bus = { items: [], travel: [{ mode: 'bus', minutes: 540, from: 'Hanoi', to: 'Hue' }] };
  assert.equal(page.travelDay(bus, prefs), true);
  assert.deepEqual(page.checkDay(bus.items, bus.travel, page.dayPrefs(bus, prefs)), [], 'no "over the max" warning on a travel day');
  assert.equal(page.checkDay(bus.items, bus.travel, prefs).length, 1, 'the plain rule still warns');
  const drive = { items: [], travel: [{ mode: 'drive', minutes: 360 }] };
  assert.equal(page.travelDay(drive, prefs), false, 'a long drive is no travel day');
  assert.equal(page.travelDay({ items: [], travel: [], travel_day: true }, prefs), true);
});

test('day brief: the route move of the day goes to Claude, flagged when it makes a travel day', async () => {
  const { page, state } = await setup();
  const plan = state.plan;
  plan.stops[1].leg = { mode: 'flight', minutes: 540, km: 1100, est: true, from_pt: { lat: 22.33, lng: 103.84 }, to_pt: { lat: 16.46, lng: 107.59 } };
  plan.stops[1].arrive_by = 'Bus to Hanoi, then fly to Hue';
  assert.deepEqual(page.routeLegOfDay(plan, 3), { mode: 'flight', minutes: 540, how: 'Bus to Hanoi, then fly to Hue', travel_day_likely: true });
  assert.equal(page.routeLegOfDay(plan, 2), null, 'a day in the same town has no move');
  assert.ok(page.draftPrompt(3, { inline: null, tools: true }).includes('set travel_day true'));
});

test('tips stay short; legs without points get the points of the places they name', async () => {
  const { page, state } = await setup();
  const raw = { items: [{ start_time: '08:30', minutes: 60, title: 'Hoan Kiem walk', place_name: 'Hoan Kiem Lake', lat: 21.0288, lng: 105.8522 }],
    travel: [{ from: 'Hoan Kiem Lake', to: 'Sapa', mode: 'bus', minutes: 285, depart: '11:45' }], tips: 'x'.repeat(900) };
  const r = page.checkProposal(state.plan, 1, raw, false, null);
  assert.ok(r.variant.tips.length <= 300);
  assert.deepEqual([r.variant.travel[0].from_pt, r.variant.travel[0].to_pt], [{ lat: 21.0288, lng: 105.8522 }, { lat: 22.33, lng: 103.84 }]);
  assert.ok(page.draftPrompt(1, { inline: null, tools: true }).includes('under 200 characters'));
});

test('duration: quick picks or free text like 1h30', async () => {
  const { page } = await setup();
  for (const [x, m] of [['90', 90], ['1h30', 90], ['1:30', 90], ['2.5 h', 150], ['45 min', 45], ['2 uur', 120], ['', null], ['soon', null]] as const) assert.equal(page.parseDuration(x), m, x);
});

test("route: Claude's options sit on the board and edit like your own; an edit made while saving stays for the next save", async () => {
  const { page, state } = await setup();
  const plan = state.plan;
  state.planUi.routeDraft = { status: 'ready', pick: 0, result: { options: [
    { label: 'A', stops: [{ id: 'a1', place_name: 'Sapa', lat: 22.33, lng: 103.84, nights: 3, leg: null }], endLeg: null, warnings: [] },
    { label: 'B', stops: [{ id: 'b1', place_name: 'Hue', lat: 16.46, lng: 107.59, nights: 3, leg: null }], endLeg: null, warnings: [] }], problems: [] } };
  page.pickRouteOption(plan, 1);
  page.stepNights(plan, 0, -1);
  assert.equal(state.planUi.routeDraft.result.options[1].stops[0].nights, 2);
  page.pickRouteOption(plan, 0);
  assert.deepEqual(page.boardStops(plan).map((x: any) => x.place_name), ['Sapa']);
  page.pickRouteOption(plan, 1);
  assert.equal(page.boardStops(plan)[0].nights, 2, 'edits stay with their option');
  // Own route: a save that runs while the planner edits again keeps the newer edit.
  state.planUi.routeDraft = null; state.planUi.route = null;
  page.stepNights(plan, 0, 1);
  const saving = page.saveRoute(plan);
  page.stepNights(plan, 1, 1);
  await saving;
  assert.ok(state.planUi.route, 'the newer edit is still on the board');
  await page.saveRoute(page.curPlan());
  assert.deepEqual(page.curPlan().stops.map((x: any) => x.nights), [3, 2]);
});

test('autosave: the latest change wins, one save at a time; a failed save can be tried again', async () => {
  const { page } = await setup();
  const ran: number[] = [];
  page.queueSave('x', async () => { ran.push(1); }, 10);
  page.queueSave('x', async () => { ran.push(2); }, 10);
  await page.flushSave('x');
  assert.deepEqual(ran, [2]);
  page.queueSave('x', async () => { throw { code: 'plain', message: 'no' }; }, 10);
  await page.flushSave('x');
  assert.equal(page.saves.x.state, 'error');
});

test('build days: once the route places every night, Claude plans each open day in order and each is saved; planned days stay', async () => {
  const { page, state, doc } = await setup();
  const asked: number[] = [];
  let outlined = 0;
  state.sample = async (prompt: string) => {
    if (prompt.startsWith('You outline')) { outlined++; return { text: JSON.stringify({ days: [] }) }; }
    const n = Number(/You plan day (\d+)/.exec(prompt)![1]); asked.push(n); return { text: JSON.stringify({ items: [{ start_time: '09:00', minutes: 60, title: 'Day ' + n }], travel: [], tips: '' }) }; };
  assert.deepEqual(page.openDays(state.plan), [2, 3, 4]);
  await page.buildDays();
  assert.deepEqual(asked, [2, 3, 4]);
  assert.ok(outlined <= 1, 'one outline question for the whole trip, before the days');
  assert.equal(state.planUi.build.status, 'done');
  assert.deepEqual((await doc(1)).variants[0].items.map((i: any) => i.title), ['Old Quarter walk'], 'planned days stay');
  assert.deepEqual((await doc(3)).variants[0].items.map((i: any) => i.title), ['Day 3']);
  // The usage limit stops it; what was built stays.
  const r = await setup(false);
  let n = 0;
  r.state.sample = async (prompt: string) => { if (prompt.startsWith('You outline')) return { text: '{"days": []}' }; if (++n > 1) throw { code: 'rate_limited', message: 'limit' }; return { text: JSON.stringify({ items: [{ title: 'One' }], travel: [] }) }; };
  await r.page.buildDays();
  assert.deepEqual([r.state.planUi.build.status, r.state.planUi.build.done], ['limit', 1]);
});

test('route_line: OSRM road shape per leg, thinned and rounded; a leg it cannot route is null', async () => {
  assert.deepEqual(thinLine([[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]], 3), [[0, 0], [2, 2], [4, 4]]);
  const coords = Array.from({ length: 500 }, (_, i) => [105 + i / 1000, 21 + i / 1000]);
  let calls = 0;
  const fetchImpl = async (url: string) => {
    calls++;
    assert.match(url, /overview=simplified&geometries=geojson/);
    return new Response(JSON.stringify(calls === 1 ? { code: 'Ok', routes: [{ geometry: { coordinates: coords } }] } : { code: 'NoRoute' }));
  };
  const r = await routeLine([{ lat: 21, lng: 105 }, { lat: 21.5, lng: 105.5 }, { lat: 10, lng: 160 }], fetchImpl);
  assert.equal(r.lines[0].length, 120);
  assert.deepEqual(r.lines[0][0], [105, 21]);
  assert.equal(r.lines[1], null);
});
