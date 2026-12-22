import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPlace, saveTrip, saveWish } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage } from './helpers/map-page.js';

// The Plan tab's wishlist (artifact/map.html "Wishlist triage"): the trip's places in ~35 km areas, Claude's
// verdicts per area (faked here), the planner's picks on a working copy, and one trip write per area.
async function setup() {
  const s = await memStore();
  const sam = await s.addUser('Sam', 'sam', '1'), alex = await s.addUser('Alex', 'alex', '2');
  const pin = (name: string, user: string, lat: number, lng: number, geo_source = 'osm') =>
    addPlace(s, user, name, lat, lng, { region: 'Coromandel', blurb: `A ${name} blurb`, geo_source });
  const cove = await pin('Cathedral Cove', sam.id, -36.828, 175.79);
  const cove2 = await pin('Cathedral Cove', alex.id, -36.829, 175.791); // same place, saved twice: merged
  const hotwater = await pin('Hot Water Beach', sam.id, -36.888, 175.823);
  const pools = await pin('Wai-O-Tapu', sam.id, -38.36, 176.37, 'claude');
  const glacier = await pin('Franz Josef Glacier', alex.id, -43.46, 170.19);
  const trip = await saveTrip(s, { name: 'NZ', countries: ['NZ'], members: ['Sam', 'Alex'], start_date: '2026-11-01', end_date: '2026-11-05', transport: 'public', phase: 'prefs',
    prefs: { pace: 'medium', skip_categories: ['stay'] } });
  const tripId = trip.id as string;
  await saveWish(s, tripId, [{ pin_id: pools.id, verdict: 'nice' }]);
  const r = await seededPage(s, tripId);
  r.state.pins = [cove, cove2, hotwater, pools, glacier];
  r.state.users = [{ id: sam.id, name: 'Sam' }, { id: alex.id, name: 'Alex' }];
  r.state.planUi = { view: 'wishlist', day: null, branch: {} };
  return { s, tripId, cove, cove2, hotwater, pools, glacier, ...r };
}

test('wishlist: places grouped into areas north to south, merged places once', async () => {
  const { state, page, cove, cove2 } = await setup();
  const areas = page.placeAreas(state.plan);
  assert.deepEqual(areas.map((a: any) => [a.name, a.places.map((x: any) => x.p.place_name)]), [
    ['Coromandel', ['Cathedral Cove', 'Hot Water Beach']], ['Wai-O-Tapu', ['Wai-O-Tapu']], ['Franz Josef Glacier', ['Franz Josef Glacier']]]);
  const covePlace = areas[0].places[0];
  assert.deepEqual([...covePlace.pinIds].sort(), [cove.id, cove2.id].sort());
  assert.equal(areas[1].places[0].verdict, 'nice');
  const brief = page.wishBrief(state.plan, areas[0]);
  assert.deepEqual(brief.places[0].saved_by.sort(), ['Alex', 'Sam']);
  assert.equal(brief.trip.transport, 'public');
  assert.deepEqual(brief.trip.skip_categories, ['stay']);
  assert.equal(brief.places[0].id.length, 8);
  assert.equal(brief.other_areas.length, 2);
  assert.ok(page.wishBrief(state.plan, areas[1]).places[0].approx, 'a spot Claude guessed is marked');
});

test('wishlist: Claude\'s verdicts are checked and fill only undecided places', async () => {
  const { state, page } = await setup();
  const plan = state.plan, areas = page.placeAreas(plan), ref = page.placeRefs(plan);
  const [coveX, hotX] = areas[0].places;
  const bad = page.checkVerdicts(plan, areas[0], { places: [{ id: ref.short(coveX), verdict: 'MUST', why: 'Both saved it' }, { id: ref.short(areas[2].places[0]), verdict: 'nice' }, { id: ref.short(hotX), verdict: 'maybe' }] });
  assert.deepEqual(Object.keys(bad.verdicts), [coveX.id]);
  assert.equal(bad.verdicts[coveX.id].verdict, 'must');
  assert.equal(bad.problems.length, 3, bad.problems.join('\n')); // other area, bad verdict, one missed
  assert.equal(page.checkVerdicts(plan, areas[0], { nope: 1 }).problems[0], "Claude's answer had no verdicts.");

  // The open area is Coromandel; the planner already picked Hot Water Beach: Claude's verdict only shows there.
  const w = page.wishEdit(plan);
  page.setPick(plan, hotX.id, 'nice');
  let prompt = '';
  state.sample = async (p: string, opts: any) => {
    prompt = p; assert.equal(opts.modelTier, 'default'); assert.equal(opts.tools, undefined); assert.equal(opts.cache, false);
    return { text: JSON.stringify({ summary: 'Beaches', places: [{ id: ref.short(coveX), verdict: 'must', why: 'Saved by both' }, { id: ref.short(hotX), verdict: 'skip', why: 'Needs a car (check)' }] }) };
  };
  state.panel = 'none';
  await page.suggestArea('we have no car');
  assert.match(prompt, /The planner asks: we have no car/);
  assert.match(prompt, /"verdict":"nice"/, 'the planner\'s pick goes along as a hint');
  assert.equal(w.draft.status, 'ready');
  assert.deepEqual([w.picks[coveX.id], w.picks[hotX.id]], [undefined, 'nice'], 'Claude only suggests (picks save by themselves)');
  assert.equal(w.claude[hotX.id].verdict, 'skip');
  assert.equal(page.useClaudePicks(plan, areas[0]), 1, "Use Claude's picks: only the undecided place");
  assert.deepEqual([w.picks[coveX.id], w.picks[hotX.id]], ['must', 'nice']);
  // A failing first call on the phone ("access isn't confirmed") is retried once.
  let n = 0;
  state.sample = async () => { if (n++ === 0) throw { code: 'upstream_error' }; return { text: '{"places": []}' }; };
  await page.suggestArea(null);
  assert.equal(n, 2);
  assert.equal(w.draft.status, 'error');
});

test('wishlist: a save is one trip write for every pin of a place; the phase moves on', async () => {
  const { tripId, state, page, cove, cove2, hotwater, pools, glacier } = await setup();
  const plan = state.plan, areas = page.placeAreas(plan), w = page.wishEdit(plan);
  const doc = async () => (await state.db.doc('trips/' + tripId).get()).data();
  const [coveX, hotX] = areas[0].places;
  page.setPick(plan, coveX.id, 'must');
  page.setPick(plan, hotX.id, 'skip');
  page.setPick(plan, areas[1].places[0].id, 'nice'); // same as saved: no change
  assert.equal(w.picks[areas[1].places[0].id], undefined);
  const rev0 = (await doc()).rev;
  const r = await page.savePicks(plan);
  assert.deepEqual([r.saved, r.open], [2, 1], 'the glacier is left');
  let d = await doc();
  assert.equal(d.rev, rev0 + 1, 'one write');
  assert.deepEqual(d.wish, { [cove.id]: 'must', [cove2.id]: 'must', [hotwater.id]: 'skip', [pools.id]: 'nice' });
  assert.equal(d.phase, 'wishlist');
  assert.deepEqual(w.picks, {});
  // Clearing a verdict removes it; the last open place decided: phase route.
  page.setPick(plan, hotX.id, null);
  await page.savePicks(plan);
  assert.equal((await doc()).wish[hotwater.id], undefined);
  page.setPick(plan, hotX.id, 'nice');
  page.setPick(plan, areas[2].places[0].id, 'must');
  assert.equal((await page.savePicks(plan)).open, 0);
  d = await doc();
  assert.deepEqual([d.wish[glacier.id], d.phase, state.plan.trip.phase], ['must', 'route', 'route']);
  await page.savePicks(plan);
  assert.equal((await doc()).rev, d.rev, 'nothing changed: no write');
  // A friend (view only) can't save.
  state.planReadOnly = true;
  page.setPick(plan, hotX.id, 'skip');
  await assert.rejects(page.savePicks(plan), (e: any) => /Only the map's owner/.test(e.message));
});

test('wishlist: picks save by themselves (one write a moment after the taps; a pick changed during the write waits)', async () => {
  const { tripId, state, page, cove, cove2, hotwater } = await setup();
  const plan = state.plan, areas = page.placeAreas(plan), w = page.wishEdit(plan);
  const [coveX, hotX] = areas[0].places;
  state.panel = 'none';
  const rev0 = (await state.db.doc('trips/' + tripId).get()).data().rev;
  page.setPick(plan, coveX.id, 'must'); page.queueWishSave(plan);
  page.setPick(plan, hotX.id, 'skip'); page.queueWishSave(plan);
  await new Promise((r) => setTimeout(r, 1200));
  let doc = (await state.db.doc('trips/' + tripId).get()).data();
  assert.equal(doc.rev, rev0 + 1, 'two taps, one write');
  assert.deepEqual([doc.wish[cove.id], doc.wish[cove2.id], doc.wish[hotwater.id]], ['must', 'must', 'skip']);
  assert.deepEqual(w.picks, {});
  assert.equal(w.save.state, 'saved');
  // flushWish saves at once (area change); nothing pending = no write.
  page.setPick(plan, hotX.id, 'nice');
  const r = await page.flushWish(plan);
  assert.equal(r.saved, 1);
  assert.equal(await page.flushWish(plan), null);
  doc = (await state.db.doc('trips/' + tripId).get()).data();
  assert.equal(doc.rev, rev0 + 2);
  // The ring around an area: its centre and a radius that covers its places.
  const ring = page.wishRing(areas[0]);
  assert.ok(ring.km >= 4 && areas[0].places.every((x: any) => Math.hypot((x.p.lat - ring.lat) * 111, (x.p.lng - ring.lng) * 111 * Math.cos(ring.lat * Math.PI / 180)) <= ring.km));
});
