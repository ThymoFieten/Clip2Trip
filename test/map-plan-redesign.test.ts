import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveDay, saveStops, saveTrip } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage } from './helpers/map-page.js';

// The Plan tab redesign: the itinerary groups days under their stop, Claude's day
// streams in as rows, and a drag moves an item or a stop in one go.
async function setup(stops: any[], days: any[] = [], end = '2026-11-06') {
  const s = await memStore();
  await s.addUser('Sam', 'sam', '1');
  const trip = await saveTrip(s, { name: 'NZ', countries: ['NZ'], members: ['Sam'], start_date: '2026-11-01', end_date: end, transport: 'car',
    start_place: { name: 'Auckland', lat: -36.85, lng: 174.76, country: 'NZ' } });
  const tripId = trip.id as string;
  if (stops.length) await saveStops(s, tripId, stops);
  for (const d of days) await saveDay(s, { trip_id: tripId, ...d });
  const r = await seededPage(s, tripId);
  r.state.planUi = { view: 'days', day: null, branch: {} };
  return { s, tripId, ...r };
}
const flat = (gs: any[]) => gs.flatMap((g) => g.days);

test('itinerary: every day shows once, under the stop where it sleeps; days past the route and stops without days still show', async () => {
  const { page } = await setup([
    { place_name: 'Hahei', lat: -36.84, lng: 175.8, nights: 2 },
    { place_name: 'Waitomo', lat: -38.26, lng: 175.1, nights: 0 },
    { place_name: 'Taupo', lat: -38.68, lng: 176.07, nights: 2 },
  ]);
  const plan = page.curPlan(), gs = page.itineraryGroups(plan);
  assert.deepEqual(flat(gs), [1, 2, 3, 4, 5, 6], '5 nights = 6 days, each once');
  assert.deepEqual(gs.map((g: any) => [g.stop ? g.stop.place_name : null, g.days]),
    [['Hahei', [1, 2]], ['Waitomo', []], ['Taupo', [3, 4]], [null, [5, 6]]]);
});

test('itinerary: a trip without stops still lists every day, planned ones included', async () => {
  const b = await setup([], [{ day_no: 3, items: [{ start_time: '10:00', minutes: 60, title: 'Walk' }] }], '2026-11-03');
  assert.deepEqual(b.page.itineraryGroups(b.page.curPlan()).map((g: any) => [g.stop, g.days]), [[null, [1, 2, 3]]]);
});

test("drafting: Claude's day streams in as rows, complete items only, the travel list ignored", async () => {
  const { page } = await setup([]);
  assert.deepEqual(page.partialItems('{"summary":"x","ite'), []);
  const part = '{"summary":"Coast","items":[{"start_time":"08:30","minutes":210,"title":"Whale Watch","place_id":null,"lat":-42.4,"lng":173.7},' +
    '{"start_time":"15:00","minutes":90,"title":"Botanic Gardens"},{"start_time":"18:3';
  assert.deepEqual(page.partialItems(part), [{ start_time: '08:30', minutes: 210, title: 'Whale Watch' }, { start_time: '15:00', minutes: 90, title: 'Botanic Gardens' }]);
  const whole = part.slice(0, part.lastIndexOf(',{')) + '],"travel":[{"mode":"drive","from":"A","to":"B","minutes":150,"title":"not an item"}]}';
  assert.equal(page.partialItems(whole).length, 2);
});

test('drag: an item moved two places down lands like two single moves (each pair keeps its time slot), in one write', async () => {
  const items = [{ start_time: '09:00', minutes: 60, title: 'A' }, { start_time: '10:30', minutes: 30, title: 'B' }, { start_time: '12:00', minutes: 60, title: 'C' }];
  const one = await setup([], [{ day_no: 1, items }]), two = await setup([], [{ day_no: 1, items }]);
  const v = (r: any) => r.page.curPlan().days.find((d: any) => d.day_no === 1);
  await one.page.moveItemTo(v(one), 0, 2);
  await two.page.moveItem(v(two), 0, 1);
  await two.page.moveItem(v(two), 1, 1);
  const show = (r: any) => v(r).items.map((i: any) => `${i.start_time} ${i.title}`);
  assert.deepEqual(show(one), show(two));
  assert.deepEqual(show(one).map((x: string) => x.slice(-1)), ['B', 'C', 'A']);
  const back = await setup([], [{ day_no: 1, items }]);
  await back.page.moveItemTo(v(back), 2, 0);
  assert.deepEqual(v(back).items.map((i: any) => i.title), ['C', 'A', 'B']);
});

test('drag: a stop moved to another place in the route, on the working copy', async () => {
  const { page } = await setup([{ place_name: 'A', lat: -36, lng: 175, nights: 1 }, { place_name: 'B', lat: -37, lng: 175, nights: 1 }, { place_name: 'C', lat: -38, lng: 175, nights: 3 }]);
  const plan = page.curPlan();
  page.moveStopTo(plan, 2, 0);
  assert.deepEqual(page.boardStops(plan).map((s: any) => s.place_name), ['C', 'A', 'B']);
  assert.deepEqual(plan.stops.map((s: any) => s.place_name), ['A', 'B', 'C'], 'saved route untouched until the board saves');
});
