import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPlace, saveDay, saveStops, saveTrip, saveWish } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage, slice } from './helpers/map-page.js';

async function setup() {
  const s = await memStore();
  const u = await s.addUser('Sam', 'sam', '1');
  const pin = await addPlace(s, u.id, 'Cathedral Cove', -36.83, 175.79, { confidence: 0.9 });
  const trip = await saveTrip(s, {
    name: 'NZ', countries: ['NZ'], members: ['Sam'], start_date: '2026-11-01', end_date: '2026-11-08', transport: 'campervan',
    start_place: { name: 'Auckland', lat: -36.85, lng: 174.76, country: 'NZ' }, prefs: { pace: 'medium', wake: '07:30', drive_normal_min: 180 },
  });
  const tripId = trip.id as string;
  const { stops } = await saveStops(s, tripId, [{ place_name: 'Hahei', lat: -36.84, lng: 175.8, nights: 1, sleep: 'Hahei Holiday Resort', sleep_kind: 'camp' }]);
  await saveDay(s, {
    trip_id: tripId, day_no: 1, stop_id: stops[0].id,
    travel: [{ from: 'Auckland', to: 'Hahei', mode: 'drive', minutes: 160, km: 170 }],
    items: [
      { start_time: '09:00', minutes: 120, title: 'Cathedral Cove', pin_id: pin!.id },
      { start_time: '12:00', minutes: 60, title: 'Lunch', kind: 'meal', place_name: 'Hahei', lat: -36.84, lng: 175.8 },
      { start_time: '14:00', minutes: 90, title: 'Hot Water Beach', place_name: 'Hot Water Beach', lat: -36.89, lng: 175.82, cost: 10, currency: 'NZD', book_ahead: true },
    ],
  });
  await saveDay(s, {
    trip_id: tripId, day_no: 2,
    branches: [
      { branch: 'A', label: 'Sun', items: [{ start_time: '08:00', minutes: 240, title: 'Kayak', cost: 120, currency: 'NZD' }] },
      { branch: 'B', label: 'Rain', items: [{ start_time: '10:00', minutes: 120, title: 'Museum', cost: 30, currency: 'NZD' }] },
    ],
  });
  await saveWish(s, tripId, [{ pin_id: pin!.id as string, verdict: 'must' }]);
  return { s, tripId, pinId: pin!.id as string, ...(await seededPage(s, tripId)) };
}

test('map plan: a whole plan written into storage loads from there', async () => {
  const { tripId, pinId, state, page } = await setup();
  const p = state.plan;
  assert.equal(p.trip.id, tripId);
  assert.deepEqual([p.trip.start_date, p.trip.end_date, p.trip.transport, p.trip.start_place.name, p.trip.prefs.pace], ['2026-11-01', '2026-11-08', 'campervan', 'Auckland', 'medium']);
  assert.equal(p.trip.plan_rev, 1);
  assert.deepEqual(p.wish, { [pinId]: 'must' });
  assert.deepEqual(p.stops.map((x: any) => [x.place_name, x.nights, x.sleep_kind]), [['Hahei', 1, 'camp']]);
  const days = page.planDays(p);
  assert.deepEqual(days.map((d: any) => [d.day_no, d.date, d.variants.map((v: any) => v.branch)]), [[1, '2026-11-01', [null]], [2, '2026-11-02', ['A', 'B']]]);
  const d1 = days[0].variants[0];
  assert.equal(d1.stop_id, p.stops[0].id);
  assert.deepEqual(d1.travel, [{ from: 'Auckland', to: 'Hahei', mode: 'drive', minutes: 160, km: 170, depart: null, arrive: null, line: null, cost: null, currency: null, book_ahead: false, book_note: null, booked: false, est: false, from_pt: null, to_pt: null }]);
  assert.deepEqual(d1.items.map((i: any) => [i.start_time, i.title, i.source, i.pin_id]), [
    ['09:00', 'Cathedral Cove', 'reel', pinId], ['12:00', 'Lunch', 'claude', null], ['14:00', 'Hot Water Beach', 'claude', null]]);
  assert.equal(d1.items[2].book_ahead, true);
  // Bookings: the fork counts its dearer option.
  assert.deepEqual(page.costTotals(page.bookingRows(p), 'NZD'), { NZD: 130 });
  // Where the pin is used (delete warning).
  assert.deepEqual(await page.pinPlanUses({ id: pinId }), { lines: ['NZ: must-see, day 1'], wish: true, days: true });
});

test('map plan: a deleted pin leaves the wishlists; day items keep their place', async () => {
  const { tripId, pinId, state, page } = await setup();
  await page.forgetPinInPlans(pinId);
  assert.deepEqual((await state.db.doc('trips/' + tripId).get()).data().wish, {});
  const d1 = (await state.db.doc(page.dayPath(tripId, 1)).get()).data();
  assert.equal(d1.variants[0].items[0].pin_id, pinId);
});

test('map plan: moving an item swaps it with its neighbour inside their time slot and bumps the day rev', async () => {
  const { state, page } = await setup();
  const d1 = page.planDays(state.plan)[0].variants[0], rev = d1.rev;
  await page.moveItem(d1, 2, -1); // Hot Water Beach (14:00, 90 min) before Lunch (12:00, 60 min); the 1 h gap stays
  assert.deepEqual(d1.items.map((i: any) => [i.start_time, i.title]), [['09:00', 'Cathedral Cove'], ['12:00', 'Hot Water Beach'], ['14:30', 'Lunch']]);
  await page.loadPlan();
  const again = page.planDays(state.plan)[0].variants[0];
  assert.deepEqual(again.items.map((i: any) => [i.start_time, i.title]), [['09:00', 'Cathedral Cove'], ['12:00', 'Hot Water Beach'], ['14:30', 'Lunch']]);
  assert.ok(again.rev > rev);
  assert.deepEqual(page.swapTimes({ start_time: null, minutes: 30 }, { start_time: '10:00', minutes: 30 }), [null, '10:00']);
});

test('map plan: a day changed meanwhile on another device refuses the move', async () => {
  const { tripId, state, page } = await setup();
  const stale = page.planDays(state.plan)[0].variants[0];
  const ref = state.db.doc(page.dayPath(tripId, 1)), doc = (await ref.get()).data(); // another device changes it; this page still shows the old one
  doc.variants[0].tips = 'Bring towels'; doc.rev++;
  await ref.set(doc);
  await assert.rejects(page.moveItem(stale, 0, 1), (e: any) => e.code === 'plain' && /changed meanwhile/.test(e.message));
  assert.deepEqual((await ref.get()).data().variants[0].items.map((i: any) => i.title), ['Cathedral Cove', 'Lunch', 'Hot Water Beach']);
  assert.equal(page.planDays(state.plan)[0].variants[0].tips, 'Bring towels'); // reloaded
});

test('map plan: the day schedule puts travel legs between the items, timed ones by departure, others estimated', async () => {
  const { state, page } = await setup();
  const row = (e: any) => (e.leg ? `${e.est ? '~' : ''}${e.start == null ? '?' : String(Math.floor(e.start / 60)).padStart(2, '0') + ':' + String(e.start % 60).padStart(2, '0')} ${e.leg.from}->${e.leg.to}` : `${e.item.start_time} ${e.item.title}`);
  // Day 1: the drive leaves the start place and ends at tonight's stop (where lunch is): it opens the day, timed back from the first item.
  assert.deepEqual(page.dayTimeline(state.plan, page.planDays(state.plan)[0].variants[0]).map(row),
    ['~06:20 Auckland->Hahei', '09:00 Cathedral Cove', '12:00 Lunch', '14:00 Hot Water Beach']);
  const v = {
    day_no: 1, stop_id: null, items: [
      { start_time: '08:00', minutes: 30, title: 'Pick up the van', place_name: 'Auckland Airport' },
      { start_time: '11:00', minutes: 150, title: 'Hobbiton tour', place_name: null },
      { start_time: '18:00', minutes: 60, title: 'Dinner', place_name: null }],
    travel: [
      { from: 'Auckland', to: 'Hobbiton', mode: 'drive', minutes: 120 },
      { from: 'Hobbiton', to: 'Rotorua', mode: 'drive', minutes: 60 },
      { from: 'Rotorua', to: 'Taupō', mode: 'bus', minutes: 75, depart: '15:30' },
      { from: 'Taupo', to: 'Huka Falls', mode: 'taxi', minutes: 10 }],
  };
  assert.deepEqual(page.dayTimeline(state.plan, v).map(row), [
    '08:00 Pick up the van', '~08:30 Auckland->Hobbiton', '11:00 Hobbiton tour', '~13:30 Hobbiton->Rotorua', '15:30 Rotorua->Taupō', '~16:45 Taupo->Huka Falls', '18:00 Dinner']);
});

test('map plan: at the computer, estimated legs get routed times on every day; a day they no longer fit gets the re-check badge', async () => {
  const s = await memStore();
  await s.addUser('Sam', 'sam', '1');
  const t = await saveTrip(s, { name: 'NZ', countries: ['NZ'], members: ['Sam'], start_date: '2026-11-01', end_date: '2026-11-03' });
  const calls: any[] = [];
  const mcp = { callTool: async (_server: string, tool: string, args: any) => { calls.push([tool, args.mode]); return { mode: args.mode, legs: [{ minutes: 95, km: 81.4 }] }; } };
  const { state, page } = await seededPage(s, t.id as string, mcp);
  const leg = { from: 'Auckland', to: 'Hahei', mode: 'campervan', minutes: 60, est: true, from_pt: { lat: -36.85, lng: 174.76 }, to_pt: { lat: -36.84, lng: 175.8 } };
  const day = (n: number, status: string) => ({ day_no: n, date: null, rev: 1, variants: [{ id: 'v' + n, branch: null, status, items: [], travel: [{ ...leg }] }] });
  await state.db.doc(page.dayPath(t.id, 1)).set(day(1, 'draft'));
  await state.db.doc(page.dayPath(t.id, 2)).set(day(2, 'locked'));
  await page.loadPlan();
  state.plan.trip.prefs = { drive_normal_min: 90 };
  assert.equal(page.estTravelMin(state.plan), 120, 'estimates are counted for the phone notice');
  assert.equal(await page.checkEstLegs(state.plan), 2);
  assert.deepEqual(calls, [['travel_time', 'drive'], ['travel_time', 'drive']]);
  const d1 = (await state.db.doc(page.dayPath(t.id, 1)).get()).data();
  assert.deepEqual([d1.rev, d1.variants[0].travel[0].minutes, d1.variants[0].travel[0].km, d1.variants[0].travel[0].est], [2, 95, 81.4, false]);
  const d2 = (await state.db.doc(page.dayPath(t.id, 2)).get()).data();
  assert.deepEqual([d2.rev, d2.variants[0].travel[0].minutes], [2, 95], 'an older locked day takes them too');
  assert.match(d2.variants[0].recheck, /^With real travel times: .*long driving day: 95 min/);
  assert.equal(await page.checkEstLegs(state.plan), 0, 'nothing left to check');
});

test('map: without the page storage, the computer view still lists the trips from the local store', async () => {
  // Regression: step 8 left the `else` that fills the trip list inside a comment, so a view without `db` showed no trips.
  const code = slice('async function loadData', '// Keep the chosen person') + '; return loadData;';
  const tripId = '11111111-2222-4333-8444-555555555555', userId = '66666666-7777-4888-9999-000000000000';
  const meta = { j: { users: [{ id: userId, name: 'Sam', slot: 1 }], trips: [{ id: tripId, name: 'NZ', country: 'NZ', countries: ['NZ'], owner_id: userId, members: [userId], excluded: [] }] } };
  const sql = async (q: string) => (q.includes('jsonb_build_object(') && q.includes("'trips'") ? [meta] : []);
  const state: any = { mode: 'sql', db: null, realDb: null, frames: new Map(), loadError: null };
  const id = (x: any) => x;
  const loadData = new Function('state', 'sql', 'MOCK', 'UUID_RE', 'IGSID_RE', 'loadRows', 'normReel', 'normPin', 'normUser', 'normReq', 'normTrip',
    'useDb', 'renderAll', 'afterLoad', 'loadTripsFromDb', 'noHost', 'applyBaseStyle', 'checkApi', 'loadOutbox', 'applyOutbox', code)(state, sql, null, /^[0-9a-f-]{36}$/i, /^\d+$/, async () => ({ reels: [], pins: [], meta: meta.j, reqs: [], evidence: true }),
    id, id, id, id, id, (db: any) => { state.db = db; }, () => {}, () => {}, async () => { throw new Error('no storage here'); }, () => false, () => {}, () => {}, async () => {}, () => {});
  await loadData();
  assert.equal(state.loadError, null);
  assert.deepEqual(state.trips.map((t: any) => t.id), [tripId]);
});
