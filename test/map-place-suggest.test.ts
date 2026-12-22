import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suggestPlaces } from '../lib/local/geocode.js';
import { memStore } from './helpers/mem-store.js';
import { saveTrip } from './helpers/plan-fixture.js';
import { seededPage } from './helpers/map-page.js';

// Start/end places suggest while typing (saved places, then OpenStreetMap through suggest_places).
const photon = (features: any[]) => new Response(JSON.stringify({ type: 'FeatureCollection', features }));
const feat = (name: string, cc: string, lat: number, lng: number, extra: any = {}) =>
  ({ geometry: { coordinates: [lng, lat] }, properties: { name, countrycode: cc, osm_key: 'place', osm_value: 'city', country: cc === 'NZ' ? 'New Zealand' : 'Australia', ...extra } });

test('suggest_places: Photon only, trip country first, deduped, cached in memory, short input skipped', async () => {
  const urls: string[] = [];
  const fake = async (u: string) => { urls.push(u); return photon([
    feat('Auckland', 'AU', -27.4, 153.0, { state: 'Queensland' }), feat('Auckland', 'NZ', -36.85, 174.76, { state: 'Auckland' }),
    feat('Auckland', 'NZ', -36.85, 174.76, { state: 'Auckland' }), feat('Auckland Airport', 'NZ', -37.0, 174.79), feat('Auckland Road', 'NZ', -37.1, 174.8, { osm_key: 'highway', osm_value: 'secondary' }),
  ]); };
  const a = await suggestPlaces('Auckl', { cc: 'NZ', near: { lat: -41, lng: 174 } }, fake as any);
  assert.deepEqual(a.map((c) => c.cc), ['NZ', 'NZ', 'AU'], 'NZ first, the duplicate and the street gone, the other country kept');
  assert.match(urls[0]!, /photon\.komoot\.io/);
  assert.match(urls[0]!, /lat=-41&lon=174&zoom=6/);
  await suggestPlaces('auckl', { cc: 'nz', near: { lat: -41, lng: 174 } }, (() => { throw new Error('should be cached'); }) as any);
  assert.deepEqual(await suggestPlaces('A', {}, (() => { throw new Error('no call'); }) as any), []);
  await assert.rejects(suggestPlaces('Auckland', { cc: 'NZL' }, fake as any), /bad country code/);
});

async function setup(mcp: any = null) {
  const s = await memStore();
  await s.addUser('Sam', 'sam', '1');
  const trip = await saveTrip(s, { name: 'NZ', countries: ['NZ'], members: ['Sam'] });
  const r = await seededPage(s, trip.id as string, mcp);
  r.state.pins = [
    { id: 'p1', place_name: 'Queenstown Gardens', lat: -45.03, lng: 168.66, country: 'NZ', category: 'other', status: 'confirmed' },
    { id: 'p2', place_name: 'Roys Peak', lat: -44.7, lng: 169.05, country: 'NZ', category: 'hike', status: 'confirmed' },
  ];
  r.state.tripView = new Map(r.state.pins.map((p: any) => [p.id, { pinIds: [p.id], savedBy: ['Sam'] }]));
  return { s, tripId: trip.id as string, ...r };
}

test('saved places match the start of each typed word', async () => {
  const { page, state } = await setup();
  const plan = state.plan;
  assert.ok(page.tripPlaces(plan).some((x: any) => x.p.place_name === 'Roys Peak'), 'the test pins are in the trip');
  assert.deepEqual(page.suggestSaved(plan, 'roy').map((c: any) => c.name), ['Roys Peak']);
  assert.deepEqual(page.suggestSaved(plan, 'oys'), [], 'only word starts');
  assert.equal(page.suggestSaved(plan, 'roy')[0].sub, 'Saved place');
});

test('OSM suggestions come from suggest_places with the trip country; an old server without the tool stops asking', async () => {
  const calls: any[] = [];
  let missing = false;
  const mcp = { callTool: async (_s: string, name: string, args: any) => {
    calls.push({ name, args });
    if (missing) throw new Error('Unknown tool: suggest_places');
    return [{ name: 'Auckland', display: 'Auckland, Auckland, New Zealand', lat: -36.85, lng: 174.76, cc: 'NZ' }];
  } };
  const { page, state } = await setup(mcp);
  state.countryBox = () => [166, -47, 179, -34];
  const got = await page.suggestOsm(state.plan, 'Auckl');
  assert.deepEqual(got, [{ name: 'Auckland', lat: -36.85, lng: 174.76, country: 'NZ', sub: 'Auckland, New Zealand' }]);
  assert.equal(calls[0].name, 'suggest_places');
  assert.equal(calls[0].args.cc, 'nz');
  assert.deepEqual(calls[0].args.near, { lat: -40.5, lng: 172.5 });
  missing = true;
  assert.deepEqual(await page.suggestOsm(state.plan, 'Wellington'), []);
  assert.deepEqual(await page.suggestOsm(state.plan, 'Napier'), []);
  assert.equal(calls.length, 2, 'no more calls once the tool is known to be missing');
  assert.match(page.osmNote(), /quit Claude from the tray/, 'the list says why there are no OpenStreetMap places');
  state.mode = 'cloud'; state.noSuggest = false;
  assert.deepEqual(await page.suggestOsm(state.plan, 'Napier'), [], 'no computer, no OSM');
  assert.match(page.osmNote(), /need the computer/);
});

test('a slow or failed OpenStreetMap answer shows a note but keeps asking next time', async () => {
  let fail = true;
  const mcp = { callTool: async () => { if (fail) throw new Error('timeout'); return [{ name: 'Napier', display: 'Napier, New Zealand', lat: -39.49, lng: 176.91, cc: 'NZ' }]; } };
  const { page, state } = await setup(mcp);
  assert.deepEqual(await page.suggestOsm(state.plan, 'Napier'), []);
  assert.match(page.osmNote(), /didn't answer/);
  assert.ok(!state.noSuggest);
  fail = false;
  assert.equal((await page.suggestOsm(state.plan, 'Napier'))[0].name, 'Napier');
});

test('saveFrame: a picked suggestion keeps its point without a lookup; typed text is still looked up', async () => {
  const { page, state } = await setup({ callTool: async () => [] });
  let lookups = 0;
  state.geocode = async () => { lookups++; return [{ lat: -41.29, lng: 174.78, cc: 'NZ' }]; };
  await page.saveFrame(state.plan, { start: { name: 'Auckland Airport', lat: -37.0, lng: 174.79, country: 'NZ' }, end: 'Wellington' });
  assert.deepEqual(state.plan.trip.start_place, { name: 'Auckland Airport', lat: -37.0, lng: 174.79, country: 'NZ' });
  assert.equal(state.plan.trip.end_place.name, 'Wellington');
  assert.equal(lookups, 1, 'only the typed end place was looked up');
});
