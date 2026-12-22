import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPlace, saveStops, saveTrip, saveWish } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage } from './helpers/map-page.js';

// Two planner aids in artifact/map.html: "the route no longer fits" (routeStale: dates, start/end, wishlist changed
// since the route was made; Rebuild asks Claude only on a tap) and "mostly a drive" (longDriveThin + placesAlong: the
// saved places along the day's drive, in driving order, also a page tool for Claude's day draft).
async function setup() {
  const s = await memStore();
  const sam = await s.addUser('Sam', 'sam', '1');
  const pin = (name: string, lat: number, lng: number) => addPlace(s, sam.id, name, lat, lng, { category: 'viewpoint' });
  // Auckland (-36.85, 174.76) → Rotorua (-38.14, 176.25): three places on that line (75 %, 25 %, 50 %), one far off it.
  const late = await pin('Late Lookout', -37.8175, 175.8775);
  const early = await pin('Early Falls', -37.1725, 175.1325);
  const mid = await pin('Midway Cafe', -37.495, 175.505);
  const glacier = await pin('Franz Josef Glacier', -43.46, 170.19);
  const trip = await saveTrip(s, {
    name: 'NZ', countries: ['NZ'], members: ['Sam'], start_date: '2026-11-01', end_date: '2026-11-05', transport: 'campervan',
    start_place: { name: 'Auckland', lat: -36.85, lng: 174.76, country: 'NZ' }, end_place: { name: 'Auckland', lat: -36.85, lng: 174.76, country: 'NZ' },
    prefs: { pace: 'medium', drive_normal_min: 180, drive_max_min: 300 },
  });
  const tripId = trip.id as string;
  await saveStops(s, tripId, [{ place_name: 'Hahei', lat: -36.84, lng: 175.8, nights: 2 }, { place_name: 'Rotorua', lat: -38.14, lng: 176.25, nights: 1 }]);
  await saveWish(s, tripId, [{ pin_id: glacier.id, verdict: 'must' }, { pin_id: mid.id, verdict: 'skip' }]);
  const r = await seededPage(s, tripId);
  r.state.pins = [late, early, mid, glacier];
  r.state.users = [{ id: sam.id, name: 'Sam' }];
  r.state.planUi = { view: 'route', day: null, branch: {} };
  return { s, tripId, late, early, mid, glacier, ...r };
}

test('route stale: nights against the dates, musts the route misses, stops now marked skip', async () => {
  const { state, page, glacier, mid } = await setup();
  const plan = state.plan;
  const why = page.routeStale(plan);
  assert.equal(why.length, 2, why.join(' / '));
  assert.match(why[0], /trip is 4 nights now; the route has 3/);
  assert.match(why[1], /must place is over 60 km.*Franz Josef Glacier/);
  assert.match(page.rebuildAsk(why), /^Rebuild the route.*4 nights.*Franz Josef Glacier.*where you can\.$/);
  // Fixed by hand: one more night, the glacier skipped → fits.
  plan.stops[0].nights = 3; plan.wish[glacier.id] = 'skip';
  assert.deepEqual(page.routeStale(plan), []);
  // A stop at a place now marked skip.
  plan.stops[1].place_name = 'Midway Cafe';
  assert.equal(plan.wish[mid.id], 'skip');
  assert.match(page.routeStale(plan).join(' '), /Marked skip on the wishlist but still a stop: Midway Cafe/);
  plan.stops[1].place_name = 'Rotorua';
  assert.deepEqual(page.routeStale({ ...plan, stops: [] }), [], 'no route: nothing to rebuild');
});

test('route stale: a saved route remembers its start and end; moving them asks for a rebuild; Undo forgets it again', async () => {
  const { state, page } = await setup();
  page.stepNights(state.plan, 0, 1);
  const r = await page.saveRoute(state.plan);
  assert.deepEqual(state.plan.trip.route_basis, { start: 'Auckland', end: 'Auckland' });
  assert.deepEqual(page.routeStale(state.plan).filter((x: string) => !/must place/.test(x)), []);
  state.plan.trip.start_place = { name: 'Hamilton', lat: -37.78, lng: 175.28, country: 'NZ' };
  assert.ok(page.routeStale(state.plan).includes('The trip starts in Hamilton now.'));
  state.plan.trip.end_place = null;
  assert.ok(page.routeStale(state.plan).includes('The trip has no end place now.'));
  await page.undoRoute(state.plan, r.undo);
  const doc = (await state.db.doc('trips/' + state.plan.trip.id).get()).data();
  assert.equal(doc.route_basis, undefined, 'Undo takes the basis out with the route');
});

test('mostly a drive: places along the drive in driving order, skips left out; long-drive days with little planned', async () => {
  const { state, page } = await setup();
  const plan = state.plan;
  const leg = { from: 'Auckland', to: 'Rotorua', mode: 'drive', minutes: 200, from_pt: { lat: -36.85, lng: 174.76 }, to_pt: { lat: -38.14, lng: 176.25 } };
  const v = { day_no: 2, status: 'draft', travel: [leg], items: [] as any[] };
  const along = page.placesAlong(plan, 2, v);
  assert.deepEqual(along.map((x: any) => x.name), ['Early Falls', 'Late Lookout'], 'driving order; the skipped café and the far glacier are out');
  assert.ok(along.every((x: any) => x.km_off_route <= 1 && typeof x.id === 'string' && x.id.length >= 8));
  const o = page.offRoute({ lat: -37.495, lng: 175.6 }, [[leg.from_pt, leg.to_pt]]);
  assert.ok(o.km > 5 && o.km < 10 && o.at > 0.4 && o.at < 0.7, JSON.stringify(o));
  assert.equal(page.longDriveThin(v), true);
  assert.equal(page.longDriveThin({ ...v, items: [{ kind: 'activity', minutes: 120, title: 'Hike' }] }), false, 'a full day');
  assert.equal(page.longDriveThin({ ...v, travel: [{ ...leg, minutes: 60 }] }), false, 'a short drive');
  // Claude's day draft gets them in its prompt.
  assert.match(page.draftPrompt(2, { inline: { brief: {}, places: [], along: page.placesAlong(plan, 2, v) } }), /Early Falls/);
});
