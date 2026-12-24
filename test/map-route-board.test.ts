import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPlace, saveDay, saveStops, saveTrip, saveWish } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage } from './helpers/map-page.js';

// The Plan tab's route board (artifact/src/plan/route-edit.js): stops with nights steppers on a working copy, legs
// (stored while their ends stay, else estimated), one save into the trip document, and Claude's route with up to
// two alternatives. Claude and the computer's travel_time are faked here.
async function setup() {
  const s = await memStore();
  const sam = await s.addUser('Sam', 'sam', '1');
  const pin = (name: string, lat: number, lng: number) => addPlace(s, sam.id, name, lat, lng, { category: 'activity' });
  const cove = await pin('Cathedral Cove', -36.828, 175.79);
  const pools = await pin('Wai-O-Tapu', -38.36, 176.37);
  const glacier = await pin('Franz Josef Glacier', -43.46, 170.19);
  const trip = await saveTrip(s, {
    name: 'NZ', countries: ['NZ'], members: ['Sam'], start_date: '2026-11-01', end_date: '2026-11-05', transport: 'campervan',
    start_place: { name: 'Auckland', lat: -36.85, lng: 174.76, country: 'NZ' }, end_place: { name: 'Auckland', lat: -36.85, lng: 174.76, country: 'NZ' },
    prefs: { pace: 'medium', drive_normal_min: 180, drive_max_min: 300 },
  });
  const tripId = trip.id as string;
  const st = await saveStops(s, tripId, [
    { place_name: 'Hahei', lat: -36.84, lng: 175.8, nights: 2, sleep: 'Hahei Holiday Resort', sleep_kind: 'camp' },
    { place_name: 'Rotorua', lat: -38.14, lng: 176.25, nights: 1 },
  ]);
  const [hahei, rotorua] = st.stops as any[];
  await saveWish(s, tripId, [{ pin_id: cove.id, verdict: 'must' }, { pin_id: glacier.id, verdict: 'must' }, { pin_id: pools.id, verdict: 'nice' }]);
  await saveDay(s, { trip_id: tripId, day_no: 3, stop_id: rotorua.id, items: [{ start_time: '10:00', minutes: 90, title: 'Wai-O-Tapu', pin_id: pools.id }] });
  const r = await seededPage(s, tripId);
  r.state.pins = [cove, pools, glacier];
  r.state.users = [{ id: sam.id, name: 'Sam' }];
  r.state.planUi = { view: 'route', day: null, branch: {} };
  return { s, tripId, cove, pools, glacier, hahei, rotorua, ...r };
}
const fakeMcp = (calls: any[] = []) => ({
  callTool: async (_s: string, tool: string, args: any) => {
    calls.push([tool, args.points.length]);
    return { legs: args.points.slice(1).map(() => ({ minutes: 111, km: 99 })) };
  },
});

test('route board: legs are estimated until timed; a stored leg stays while its two ends do', async () => {
  const { state, page } = await setup();
  const plan = state.plan;
  const legs = page.routeLegs(plan.trip, plan.stops, plan.trip.end_leg);
  assert.deepEqual(legs.map((l: any) => [l.from, l.to, l.leg.mode, l.leg.est]), [
    ['Auckland', 'Hahei', 'drive', true], ['Hahei', 'Rotorua', 'drive', true], ['Rotorua', 'Auckland', 'drive', true]]);
  const e = page.estLeg({ lat: -36.85, lng: 174.76 }, { lat: -38.14, lng: 176.25 }, 'drive');
  assert.ok(e.km > 230 && e.km < 260 && e.minutes > 200 && e.minutes < 250, JSON.stringify(e));
  const stored = { ...e, minutes: 200, est: false };
  const stops = [{ ...plan.stops[1], leg: stored }];
  assert.equal(page.routeLegs(plan.trip, stops, null)[0].leg.minutes, 200, 'Auckland → Rotorua kept');
  stops[0] = { ...stops[0], lat: -38.0 };
  assert.equal(page.routeLegs(plan.trip, stops, null)[0].leg.est, true, 'moved stop: estimated again');
  assert.equal(page.estLeg({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, 'transit').mode, 'transit');
  // A stop reached by ferry (described in words): no driving estimate is checked against the limits, nor timed.
  const ferry = [{ ...plan.stops[0] }, { id: 'p', place_name: 'Picton', lat: -41.29, lng: 174.0, nights: 1, arrive_by: 'Interislander ferry 09:00 → 12:30 (book)' }];
  assert.equal(page.routeLegs(plan.trip, ferry, null)[1].by, 'Interislander ferry 09:00 → 12:30 (book)');
  assert.ok(!page.routeWarnings(plan, ferry, null).some((x: string) => /Hahei → Picton/.test(x)));
});

test('route board: warnings for nights, long drives, planned days losing their stop, and musts far from the route', async () => {
  const { state, page, rotorua } = await setup();
  const plan = state.plan;
  const w = page.routeWarnings(plan, plan.stops, null);
  assert.ok(w.includes('1 night not placed yet (3 of 4).'), w.join('\n'));
  assert.ok(w.some((x: string) => /Franz Josef Glacier \(must\) is \d+ km from the nearest stop/.test(x)));
  assert.ok(!w.some((x: string) => /Cathedral Cove/.test(x)), 'Hahei is close to the cove');
  const far = [{ ...plan.stops[0], nights: 5 }, { id: 'x', place_name: 'Franz Josef', lat: -43.39, lng: 170.18, nights: 1 }];
  const w2 = page.routeWarnings(plan, far, null);
  assert.ok(w2.includes('2 nights too many (6 of 4).'));
  assert.ok(w2.some((x: string) => /Hahei → Franz Josef: ~.* over your long-day limit/.test(x)));
  assert.ok(w2.some((x: string) => /Day 3 slept at a stop that is gone/.test(x)), 'day 3 slept at Rotorua');
  assert.ok(!page.routeWarnings(plan, plan.stops, null).some((x: string) => /gone/.test(x)));
  void rotorua;
});

test('route board: steppers, order and removal work on a copy; Save writes the trip once, with timed legs at the computer', async () => {
  const { tripId, state, page, hahei } = await setup();
  const plan = state.plan;
  page.stepNights(plan, 0, 1);
  assert.equal(plan.stops[0].nights, 2, 'the saved route is untouched while editing');
  assert.equal(page.boardStops(plan)[0].nights, 3);
  await page.addStop(plan, 'cathedral cove');
  assert.deepEqual(page.boardStops(plan).map((x: any) => [x.place_name, x.nights]), [['Hahei', 3], ['Rotorua', 1], ['Cathedral Cove', 1]]);
  page.moveStop(plan, 2, -1);
  page.removeStop(plan, 2); // Rotorua, after the cove moved up
  assert.deepEqual(page.boardStops(plan).map((x: any) => x.place_name), ['Hahei', 'Cathedral Cove']);
  await assert.rejects(page.addStop(plan, 'Taupo'), (e: any) => /Couldn't find/.test(e.message), 'at the computer without a hit');
  state.mcp = fakeMcp(); state.geocode = async () => [{ lat: -38.69, lng: 176.07, cc: 'NZ' }];
  await page.addStop(plan, 'Taupo');
  state.mode = 'cloud';
  await assert.rejects(page.addStop(plan, 'Napier'), (e: any) => /needs the computer/.test(e.message));
  state.mode = 'sql';

  const calls: any[] = [];
  state.mcp = fakeMcp(calls);
  const r = await page.saveRoute(plan);
  assert.deepEqual([r.stops, r.unlinked_days, r.impact.map((x: any) => x.day_no)], [3, [3], [3]], 'day 3 lost its stop and is marked to re-check');
  assert.equal(calls.length, 4, 'each estimated driving leg timed (start, 3 stops, end)');
  const doc = (await state.db.doc('trips/' + tripId).get()).data();
  assert.deepEqual(doc.stops.map((x: any) => [x.seq, x.place_name, x.nights, x.leg.minutes, x.leg.est]), [[1, 'Hahei', 3, 111, false], [2, 'Cathedral Cove', 1, 111, false], [3, 'Taupo', 1, 111, false]]);
  assert.equal(doc.stops[0].id, hahei.id, 'an existing stop keeps its id');
  assert.deepEqual([doc.end_leg.minutes, doc.end_leg.est, doc.phase], [111, false, 'days']);
  assert.deepEqual(plan.stops.map((x: any) => x.place_name), ['Hahei', 'Cathedral Cove', 'Taupo']);
  assert.equal(state.planUi.route, null);
});

test('route board: legs saved away from the computer are timed when the map opens there', async () => {
  const { tripId, state, page } = await setup();
  const plan = state.plan;
  state.mode = 'cloud';
  page.stepNights(plan, 1, 1);
  await page.saveRoute(plan);
  let doc = (await state.db.doc('trips/' + tripId).get()).data();
  assert.ok(doc.stops.every((x: any) => x.leg.est) && doc.end_leg.est, 'estimates only');
  state.mode = 'sql';
  const calls: any[] = [];
  state.mcp = fakeMcp(calls);
  assert.equal(await page.checkRouteLegs(plan), 3);
  doc = (await state.db.doc('trips/' + tripId).get()).data();
  assert.deepEqual(doc.stops.map((x: any) => [x.nights, x.leg.minutes, x.leg.est]), [[2, 111, false], [2, 111, false]]);
  assert.equal(doc.end_leg.est, false);
  assert.equal(await page.checkRouteLegs(plan), 0, 'nothing left to time');
});

test("route board: Claude's answer becomes up to three options; stops keep their ids, odd values are fixed or dropped", async () => {
  const { state, page, hahei, rotorua } = await setup();
  const plan = state.plan;
  const raw = {
    summary: 'North loop',
    options: [
      { label: 'Coast first', tradeoff: 'More beach, longer last drive', stops: [
        { place_name: 'Hahei', lat: -36.84, lng: 175.8, nights: 2, sleep_kind: 'Camp', leg_minutes: 150, leg_km: 160, leg_mode: 'drive', est: false },
        { place_name: 'Rotorua Holiday Park', lat: -38.15, lng: 176.24, nights: 1.6, leg_minutes: 180 },
        { place_name: 'Nowhere', nights: 1 },
        { place_name: 'Taupō', lat: -38.69, lng: 176.07, nights: 50, sleep_kind: 'palace' },
      ], end_leg: { minutes: 240, km: 280 } },
      { label: 'Lakes first', stops: [{ place_name: 'Rotorua', lat: -38.14, lng: 176.25, nights: 4 }] },
      { label: 'Broken' },
      { label: 'Fourth', stops: [{ place_name: 'X', lat: 1, lng: 1 }] },
    ],
  };
  const r = page.checkRoute(plan, raw, false);
  assert.deepEqual(r.options.map((o: any) => o.label), ['Coast first', 'Lakes first']);
  const [a, b] = r.options;
  assert.deepEqual(a.stops.map((x: any) => [x.place_name, x.nights, x.sleep_kind]), [['Hahei', 2, 'camp'], ['Rotorua Holiday Park', 2, null], ['Taupō', 30, null]]);
  assert.deepEqual([a.stops[0].id, a.stops[1].id], [hahei.id, rotorua.id], 'same name or within 5 km keeps the stop');
  assert.equal(a.stops[0].sleep, 'Hahei Holiday Resort', "a stop Claude didn't describe keeps where they sleep");
  assert.deepEqual([a.stops[0].leg.minutes, a.stops[0].leg.est, a.stops[2].leg], [150, true, null], 'not routed: estimates; no minutes = no leg');
  assert.deepEqual([a.endLeg.minutes, a.endLeg.est], [240, true]);
  assert.ok(r.problems.includes('Nowhere had no point on the map; left out.'));
  assert.ok(r.problems.includes('Rotorua Holiday Park: nights rounded to 2.'));
  assert.ok(r.problems.includes('Option 3 had no stops.'));
  assert.ok(a.warnings.includes('30 nights too many (34 of 4).'));
  assert.equal(b.stops[0].id, rotorua.id);
  assert.equal(page.checkRoute(plan, { options: [{ stops: [{ place_name: 'A', lat: 1, lng: 1, leg_minutes: 20, est: false }] }] }, true).options[0].stops[0].leg.est, false, 'routed legs keep est: false');
  assert.deepEqual(page.checkRoute(plan, 'nope', false).problems, ["Claude's answer had no route."]);
});

test('route board: Claude plans the route in one question; a rework sends the previous options and wishes; Use loads the pick into the board', async () => {
  const { state, page, rotorua } = await setup();
  const plan = state.plan;
  const prompts: string[] = [];
  const trip = page.routeBrief(plan);
  assert.deepEqual([trip.nights_available, trip.current_route.length, trip.days_planned], [4, 2, [{ day_no: 3, sleeps_at: 'Rotorua' }]]);
  assert.ok(page.wishAreas(plan).some((x: any) => x.must.includes('Franz Josef Glacier')));
  state.sample = async (prompt: string, opts: any) => {
    prompts.push(prompt); assert.equal(opts.tools, undefined);
    return { text: JSON.stringify({ summary: 's', options: [
      { label: 'Main', tradeoff: 't', stops: [{ place_name: 'Hahei', lat: -36.84, lng: 175.8, nights: 2 }, { place_name: 'Rotorua', lat: -38.14, lng: 176.25, nights: 2 }] },
      { label: 'Alt', tradeoff: 'u', stops: [{ place_name: 'Rotorua', lat: -38.14, lng: 176.25, nights: 4 }] }] }) };
  };
  await page.draftRoute('start on the coast');
  const d = state.planUi.routeDraft;
  assert.equal(d.status, 'ready', JSON.stringify(d.error));
  assert.deepEqual(page.boardStops(plan).map((x: any) => x.place_name), ['Hahei', 'Rotorua'], "Claude's pick sits on the board, editable");
  page.stepNights(plan, 0, 1);
  assert.equal(d.result.options[0].stops[0].nights, 3, 'an edit changes that option');
  for (const part of ['Trip: {', 'Areas with saved places: [', 'Franz Josef Glacier', 'add up to nights_available exactly', 'never route for a', 'at most two alternatives', 'Keep the stops where planned days sleep',
    "The planner's wishes for the route: start on the coast", 'Reply with ONLY one JSON object']) assert.ok(prompts[0].includes(part), part);
  await page.draftRoute('fewer stops', true);
  assert.ok(prompts[1].includes('Your previous proposal: [{"label":"Main"') && prompts[1].includes('Change it as asked now: fewer stops'));
  assert.ok(prompts[1].includes('Earlier wishes for the route, which still apply: start on the coast'));
  state.planUi.routeDraft.pick = 1;
  page.useRouteOption(plan);
  assert.equal(state.planUi.routeDraft, null);
  assert.deepEqual(page.boardStops(plan).map((x: any) => [x.id, x.nights]), [[rotorua.id, 4]]);
  assert.equal(plan.stops.length, 2, 'not saved yet');
});

test('route board: at the computer the new stops are looked up and the driving legs timed', async () => {
  const { state, page } = await setup();
  const calls: any[] = [];
  state.mcp = fakeMcp(calls);
  state.geocode = async (q: string) => (q === 'Whitianga' ? [{ name: 'Whitianga', type: 'place/town', lat: -36.83, lng: 175.7, cc: 'NZ' }] : []);
  state.sample = async () => ({ text: JSON.stringify({ summary: 's', options: [{ label: 'Main', tradeoff: 't',
    stops: [{ place_name: 'Whitianga', lat: -36.9, lng: 175.6, nights: 2 }, { place_name: 'Atlantis', lat: -38.1, lng: 176.2, nights: 2 }] }] }) });
  await page.draftRoute(null);
  const d = state.planUi.routeDraft;
  assert.equal(d.status, 'ready', JSON.stringify(d.error));
  const o = d.result.options[0];
  assert.deepEqual([o.stops[0].lat, o.stops[0].lng], [-36.83, 175.7], 'the spot from OpenStreetMap');
  assert.deepEqual(o.approx, ['Atlantis'], 'not found: said so');
  assert.ok(o.warnings.some((w: string) => /Not found on the map.*Atlantis/.test(w)));
  assert.ok(calls.length === 1 && o.stops.every((s: any) => s.leg.est === false && s.leg.minutes === 111), JSON.stringify(o.stops.map((s: any) => s.leg)));
});

test('trip frame: a new trip gets its dates, start, end and transport in one write; bad input is refused', async () => {
  const { tripId, state, page } = await setup();
  const plan = state.plan;
  plan.trip.start_date = null; plan.trip.end_date = null; plan.trip.start_place = null; plan.trip.end_place = null; plan.days = [];
  await assert.rejects(page.saveFrame(plan, { start_date: '2027-03-01' }), (e: any) => /both dates/.test(e.message));
  await assert.rejects(page.saveFrame(plan, { start_date: '2027-03-05', end_date: '2027-03-01' }), (e: any) => /after the first/.test(e.message));
  await assert.rejects(page.saveFrame(plan, { start_date: '2027-03-01', end_date: '2027-09-01' }), (e: any) => /at most 120 nights/.test(e.message));
  state.mode = 'cloud';
  await assert.rejects(page.saveFrame(plan, { start: 'Hanoi' }), (e: any) => /needs the computer/.test(e.message));
  state.mode = 'sql'; state.mcp = fakeMcp(); state.geocode = async (q: string) => (q === 'Hanoi' ? [{ lat: 21.03, lng: 105.85, cc: 'VN' }] : []);
  await page.saveFrame(plan, { start_date: '2027-03-01', end_date: '2027-03-15', start: 'Hanoi', end: 'cathedral cove', transport: 'public' });
  const doc = (await state.db.doc('trips/' + tripId).get()).data();
  assert.deepEqual([doc.start_date, doc.end_date, doc.start_place.name, doc.start_place.lat, doc.end_place.name, doc.transport], ['2027-03-01', '2027-03-15', 'Hanoi', 21.03, 'Cathedral Cove', 'public']);
  assert.deepEqual([plan.trip.start_date, plan.trip.end_place.name, plan.trip.transport], ['2027-03-01', 'Cathedral Cove', 'public']);
  state.geocode = async () => { throw new Error('no lookup for an unchanged place'); };
  await page.saveFrame(plan, { start_date: '', end_date: '', start: 'Hanoi', end: '', transport: 'boat' });
  const doc2 = (await state.db.doc('trips/' + tripId).get()).data();
  assert.deepEqual([doc2.start_date, doc2.start_place.lat, doc2.end_place, doc2.transport], [null, 21.03, null, null], 'cleared; an unchanged place keeps its point');
});

test('trip frame: the dates must still cover the days planned so far', async () => {
  const { state, page } = await setup();
  await assert.rejects(page.saveFrame(state.plan, { start_date: '2026-11-01', end_date: '2026-11-02' }), (e: any) => /Day 3 is already planned/.test(e.message));
});
