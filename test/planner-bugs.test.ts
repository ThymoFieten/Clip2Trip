import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { setupTrip, type Backend, type Sample } from '../lib/llm/plan-bench.js';
import { TRIPS } from '../scripts/try-trips.js';
import { memStore } from './helpers/mem-store.js';
import { addPlace, saveDay, saveStops, saveTrip } from './helpers/plan-fixture.js';
import { seededPage } from './helpers/map-page.js';

// Planner bugs found when the code was read before it went public; each test failed on the page as it was then.
const open = async (id: string, sample: Sample | null, backend: Backend | null = null) => {
  const sc = TRIPS.find((t) => t.id === id)!, r = await setupTrip(sc, { sample, backend, verdicts: true, stops: sc.gold });
  return { ...r, plan: r.page.curPlan() };
};

/** A trip round Hahei with day 1 planned: a booked kayak tour (10:00) and ferry (16:00), and an open lunch. */
async function booked(country = 'NZ', places: [string, number, number][] = []) {
  const s = await memStore();
  const sam = await s.addUser('Sam', 'sam', '1');
  const cove = await addPlace(s, sam.id, 'Cathedral Cove', -36.828, 175.79, { category: 'beach', country });
  const more = [];
  for (const [name, lat, lng] of places) more.push(await addPlace(s, sam.id, name, lat, lng, { category: 'activity', country }));
  const t = await saveTrip(s, { name: 'Trip', countries: [country], members: ['Sam'], start_date: '2026-11-01', end_date: '2026-11-04', transport: 'car',
    start_place: { name: 'Hahei', lat: -36.84, lng: 175.8, country }, end_place: { name: 'Hahei', lat: -36.84, lng: 175.8, country } });
  await saveStops(s, t.id, [{ place_name: 'Hahei', lat: -36.84, lng: 175.8, country, nights: 3 }]);
  await saveDay(s, { trip_id: t.id, day_no: 1, items: [
    { start_time: '10:00', minutes: 120, title: 'Kayak tour', pin_id: cove.id, book_ahead: true, book_note: 'Meet at the beach', booked: true },
    { start_time: '12:30', minutes: 60, title: 'Lunch', kind: 'meal' }],
    travel: [{ from: 'Hahei', to: 'Whitianga', mode: 'ferry', minutes: 20, depart: '16:00', arrive: '16:20', line: 'Ferry 7', book_ahead: true, booked: true, est: false }] });
  const r = await seededPage(s, t.id);
  r.state.pins = [cove, ...more];
  r.state.users = [{ id: sam.id, name: 'Sam' }];
  r.state.planUi = { view: 'days', day: 1, branch: {} };
  const day = async (n = 1) => (await r.state.db.doc(r.page.dayPath(t.id, n)).get()).data().variants[0];
  return { ...r, tripId: t.id as string, cove, more, day };
}
const answers = (state: any, items: any[], travel: any[] = []) => {
  const prompts: string[] = [];
  state.sample = async (p: string) => { prompts.push(p); return { text: JSON.stringify({ items, travel }) }; };
  return prompts;
};
const ferry = { from: 'Hahei', to: 'Whitianga', mode: 'ferry', minutes: 20, depart: '17:30', arrive: '17:50' };

test('P1: a redraft keeps what is booked, with its tick and its time, and the model hears what is booked', async () => {
  const { state, page, cove, day } = await booked();
  const prompts = answers(state, [
    { start_time: '09:00', minutes: 60, title: 'Coffee', kind: 'meal' },
    { start_time: '14:00', minutes: 90, title: 'Kayaking', kind: 'activity', place_id: cove.id.slice(0, 8) }], [ferry]);
  await page.draftDay(1, 'a coffee first', false);
  assert.match(prompts[0]!, /"title":"Kayak tour"[^}]*"booked":true/);
  assert.match(prompts[0]!, /"line":"Ferry 7"[^}]*"booked":true/);
  assert.match(prompts[0]!, /booked/i);
  assert.ok(state.planUi.draft.result.warnings.some((w: string) => /Kayak tour is booked/.test(w)), 'the planner sees why it did not move');
  await page.acceptDraft();
  const v = await day();
  assert.deepEqual(v.items.map((i: any) => [i.start_time, i.title, i.booked === true]), [['09:00', 'Coffee', false], ['10:00', 'Kayak tour', true]]);
  assert.equal(v.items[1].book_note, 'Meet at the beach');
  assert.deepEqual(v.travel.map((l: any) => [l.line, l.depart, l.booked]), [['Ferry 7', '16:00', true]]);
});

test('P1: a booked thing the model leaves out stays on the day; one ticked or unticked while drafting counts too', async () => {
  const { state, page, day } = await booked();
  answers(state, [{ start_time: '13:00', minutes: 60, title: 'Lunch', kind: 'meal' }]);
  await page.draftDay(1, null, false);
  assert.deepEqual(state.planUi.draft.result.variant.items.map((i: any) => i.title), ['Kayak tour', 'Lunch']);
  const rows = page.bookingRows(page.curPlan());
  await page.setBooked(page.curPlan(), rows.find((r: any) => r.kind === 'leg'), false);
  await page.acceptDraft();
  const v = await day();
  assert.deepEqual(v.items.map((i: any) => [i.start_time, i.title, i.booked === true]), [['10:00', 'Kayak tour', true], ['13:00', 'Lunch', false]]);
  assert.deepEqual(v.travel.map((l: any) => l.booked === true), [false], 'unticked meanwhile');
});

test('P2: names in another script are different places; the same name is still the same place', async () => {
  const { page, more, day } = await booked('JP', [['清水寺', 34.9949, 135.785], ['浅草寺', 35.7148, 139.7967], ['경복궁', 37.5796, 126.977]]);
  const add = (title: string) => page.addItemByHand(page.curPlan(), 2, { title });
  assert.equal((await add('浅草寺')).pin_id, more[1].id);
  assert.equal((await add('경복궁')).pin_id, more[2].id);
  assert.equal((await add('金閣寺')).pin_id, null, 'not a saved place');
  assert.equal((await add('🍜')).pin_id, null);
  assert.deepEqual((await day(2)).items.map((i: any) => i.title), ['浅草寺', '경복궁', '金閣寺', '🍜']);
});

test('P2: two route stops with Japanese names each get their own spot', async () => {
  const spots: Record<string, [number, number]> = { 東京: [35.6769, 139.7639], 京都: [35.0116, 135.7681] };
  const backend = { geocode: async (q: string) => (spots[q] ? [{ name: q, display: q, lat: spots[q]![0], lng: spots[q]![1], cc: 'JP', type: 'place/city' }] : []), travelTime: async () => ({ legs: [] }) } as unknown as Backend;
  const stop = (place_name: string, lat: number, lng: number) => ({ place_name, lat, lng, country: 'JP', nights: 2, leg_minutes: 60, leg_km: 10, leg_mode: 'transit' });
  const { page, plan } = await open('jp', async () => ({ text: JSON.stringify({ options: [{ label: 'A', stops: [stop('東京', 35.6, 139.7), stop('京都', 35.1, 135.7)] }] }) }), backend);
  plan.stops = [];
  const r = await page.runRoute(plan, { asks: [] });
  assert.deepEqual(r.options[0].stops.map((s: any) => [s.lat, s.lng]), [spots['東京'], spots['京都']]);
});

test('P3: "Today" is the date where the trip is, not the date in Greenwich', async () => {
  const { page, state } = await booked();
  const today = (iso: string) => {
    mock.timers.enable({ apis: ['Date'], now: Date.parse(iso) });
    try { return page.friendChips(state.plan)[0]; } finally { mock.timers.reset(); }
  };
  assert.equal(today('2026-11-02T20:00:00Z'), 'Today: day 3 · Hahei'); // 09:00 on 3 November in New Zealand
  assert.equal(today('2026-11-02T10:30:00Z'), 'Today: day 2 · Hahei'); // 23:30 there
  assert.equal(today('2026-10-31T12:00:00Z'), 'Today: day 1 · Hahei');
  Object.assign(state.plan.stops[0], { lat: 21.3, lng: -157.86, country: 'US' }); // Honolulu, ten hours behind
  assert.equal(today('2026-11-03T05:00:00Z'), 'Today: day 2 · Hahei');
});

test('P4: "Try again" passes the wishes on one by one, so the newest is never cut off', async () => {
  const { state, page } = await booked();
  const prompts = answers(state, [{ start_time: '13:00', minutes: 60, title: 'Lunch', kind: 'meal' }]);
  const long = 'We like to take it slow, with a long breakfast and time to swim, '.repeat(4).trim();
  await page.draftDay(1, long, false);
  await page.draftDay(1, 'No hiking, sore knee.', true);
  await page.draftDay(1, state.planUi.draft.asks, false); // what the button does
  assert.deepEqual(state.planUi.draft.asks, [long, 'No hiking, sore knee.']);
  assert.ok(prompts.at(-1)!.includes('No hiking, sore knee.'));
  assert.ok(page.STOPS_ASK.length <= 300, 'a wish is cut at 300 characters, the page\'s own too');
});

test('P5: the trip outline hears which days are travel days', async () => {
  let outline = '';
  const { page, plan } = await open('jp', async (p) => { outline = p; return { text: '{"days":[]}' }; });
  plan.stops[1].leg = { mode: 'flight', minutes: 300, km: 900, est: true, from_pt: null, to_pt: null };
  const n = plan.stops[0].nights + 1;
  assert.equal(page.dayBrief(plan, n).route_leg.travel_day_likely, true);
  await page.outlineDays(plan, page.openDays(plan));
  const days = JSON.parse(/Open days[^:]*: (\[.*\])/.exec(outline)![1]!);
  assert.equal(days.find((d: any) => d.day_no === n).travel_day, true);
  assert.equal(days.find((d: any) => d.day_no === 1).travel_day, undefined);
});

for (const code of ['timeout', 'provider_config', 'session_expired'])
  test(`P6: Build days stops after "${code}" instead of asking every day`, async () => {
    let days = 0;
    const r = await open('jp', async (p) => { if (p.startsWith('You outline')) return { text: '{"days":[]}' }; days++; throw { code, message: code }; });
    await r.page.buildDays();
    const b = r.state.planUi.build;
    assert.deepEqual([days, b.status, b.error?.code, b.done], [1, 'limit', code, 0]);
  });

test('P7: an item moves when a live update replaced the plan meanwhile; when the day itself changed, nothing moves', async () => {
  const { state, page, tripId, day } = await booked();
  const shown = () => page.planDays(state.plan)[0].variants[0], titles = async () => (await day()).items.map((i: any) => i.title);
  let v = shown();
  await page.loadPlan(); // the live update: the same day, new objects
  await page.moveItem(v, 0, 1);
  assert.deepEqual(await titles(), ['Lunch', 'Kayak tour']);
  v = shown();
  await page.loadPlan();
  await page.moveItemTo(v, 0, 1);
  assert.deepEqual(await titles(), ['Kayak tour', 'Lunch']);
  // Another device put something first: "item 0" is no longer the one that was grabbed.
  v = shown();
  const ref = state.db.doc(page.dayPath(tripId, 1)), doc = (await ref.get()).data();
  doc.variants[0].items.unshift({ id: 'new', seq: -1, title: 'Breakfast' }); doc.rev++;
  await ref.set(doc); await page.loadPlan();
  const changed = (e: any) => e.code === 'plain' && /changed meanwhile/.test(e.message);
  await assert.rejects(page.moveItem(v, 0, 1), changed);
  await assert.rejects(page.moveItemTo(v, 0, 1), changed);
  assert.deepEqual(await titles(), ['Breakfast', 'Kayak tour', 'Lunch']);
});
