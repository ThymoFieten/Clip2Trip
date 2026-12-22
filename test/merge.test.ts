import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as rules from '../artifact/src/merge.js';
import { slice } from './helpers/map-page.js';

// One pin per place on every view (artifact/map.html, "Place merge").
interface MergePin { id: string; userId: string; reelId?: string | null; name: string; category: string | null; lat: number; lng: number; confidence: number; hint: boolean; approx?: boolean }
const load = (state: any) => new Function('state', 'const isHint = (p) => !!p.hint; const isApprox = (p) => p.geo_source === "claude";' +
  'const curTrip = () => state.trips.find((t) => t.id === state.trip) || null;' + slice('// ---------- Place merge', '// ---------- Claude (sample)') +
  '; return { viewGroups, leadOf, placeOf };')(state);
const { nameKey, mergePins } = rules as any;

const pin = (o: Partial<MergePin> & { id: string; userId: string }): MergePin => ({
  name: 'Roys Peak Track', category: 'hike', lat: -44.6389, lng: 169.0686, confidence: 0.9, hint: false, ...o,
});

test('nameKey ignores case, accents, apostrophes and filler words', () => {
  assert.equal(nameKey("Roy's Peak Track"), nameKey('roys PEAK'));
  assert.equal(nameKey('Wānaka'), nameKey('Wanaka'));
});

test('same name within 5 km merges across people', () => {
  const out = mergePins([pin({ id: 'a', userId: 'T' }), pin({ id: 'b', userId: 'L', name: "Roy's Peak", lat: -44.65 })]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].savedBy.sort(), ['L', 'T']);
});

test('same name but far apart stays two pins', () => {
  assert.equal(mergePins([pin({ id: 'a', userId: 'T' }), pin({ id: 'b', userId: 'L', lat: -41 })]).length, 2);
});

test('different names, same category, within 150 m merges; other category does not', () => {
  const near = { lat: -44.6392, lng: 169.0688 };
  assert.equal(mergePins([pin({ id: 'a', userId: 'T' }), pin({ id: 'b', userId: 'L', name: 'Summit view', ...near })]).length, 1);
  assert.equal(mergePins([pin({ id: 'a', userId: 'T' }), pin({ id: 'b', userId: 'L', name: 'Cafe', category: 'food', ...near })]).length, 2);
});

test('one person saving a place twice gives one place with both reels', () => {
  const out = mergePins([pin({ id: 'a', userId: 'T', reelId: 'r1' }), pin({ id: 'b', userId: 'T', reelId: 'r2', name: "Roy's Peak" })]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].savedBy, ['T']);
  assert.deepEqual(out[0].pinIds, ['a', 'b']);
  assert.deepEqual(out[0].reelIds, ['r1', 'r2']);
});

test('two places of one reel never merge, even with the same name', () => {
  assert.equal(mergePins([pin({ id: 'a', userId: 'T', reelId: 'r1' }), pin({ id: 'b', userId: 'T', reelId: 'r1' })]).length, 2);
  // A third reel of the same place joins the first, not a second copy of it.
  const out = mergePins([pin({ id: 'a', userId: 'T', reelId: 'r1' }), pin({ id: 'b', userId: 'T', reelId: 'r1' }), pin({ id: 'c', userId: 'L', reelId: 'r2' })]);
  assert.equal(out.length, 2);
  assert.deepEqual(out[0].pinIds, ['a', 'c']);
});

test("estimated points merge on a matching name only, not on the spot", () => {
  const near = { lat: -44.6392, lng: 169.0688 };
  assert.equal(mergePins([pin({ id: 'a', userId: 'T', approx: true }), pin({ id: 'b', userId: 'L', name: 'Summit view', ...near })]).length, 2);
  assert.equal(mergePins([pin({ id: 'a', userId: 'T', approx: true }), pin({ id: 'b', userId: 'L', name: 'Roys Peak', ...near, approx: true })]).length, 1);
});

test("one person's pins merge only by name: renaming one splits it off, even at the same hand-placed spot", () => {
  const spot = { lat: -36.8277, lng: 175.7902, category: 'beach' };
  const out = mergePins([pin({ id: 'a', userId: 'T', reelId: 'r1', name: 'Cathedral Cove', ...spot }), pin({ id: 'b', userId: 'T', reelId: 'r2', name: 'Hahei Beach', ...spot })]);
  assert.equal(out.length, 2);
  // Two people's known points on one spot still merge (the trip rule from before).
  assert.equal(mergePins([pin({ id: 'a', userId: 'T', reelId: 'r1', name: 'Cathedral Cove', ...spot }), pin({ id: 'b', userId: 'L', reelId: 'r2', name: 'Hahei Beach', ...spot })]).length, 1);
});

test('hints are skipped, or kept each on its own with keepHints', () => {
  const list = [pin({ id: 'a', userId: 'T' }), pin({ id: 'b', userId: 'L', hint: true }), pin({ id: 'c', userId: 'L', hint: true })];
  const out = mergePins(list);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].savedBy, ['T']);
  assert.deepEqual(mergePins(list, true).map((p: any) => p.pinIds), [['a'], ['b'], ['c']]);
});

test('result does not depend on input order; higher confidence wins', () => {
  const a = pin({ id: 'a', userId: 'T', confidence: 0.6, name: 'Roys Peak' });
  const b = pin({ id: 'b', userId: 'L', confidence: 0.95 });
  for (const list of [[a, b], [b, a]]) assert.deepEqual([mergePins(list)[0].id, mergePins(list)[0].pinIds], ['b', ['b', 'a']], 'the shown pin first');
});

const row = (o: any) => ({ place_name: 'Cathedral Cove', category: 'beach', lat: -36.8277, lng: 175.7902, country: 'NZ', confidence: 0.9, geo_source: 'osm', ...o });

test('a person who shared a place in three reels sees one pin; the card finds the place from any of its pins', () => {
  const state: any = { trips: [], trip: null, person: 'T', pins: [
    row({ id: 'a', user_id: 'T', reel_id: 'r1' }), row({ id: 'b', user_id: 'T', reel_id: 'r2', confidence: 0.95 }), row({ id: 'c', user_id: 'T', reel_id: 'r3', lat: -36.83 }),
    row({ id: 'd', user_id: 'T', reel_id: 'r3', place_name: 'Hahei Beach', lat: -36.84 }), // same reel as c: its own place
    row({ id: 'e', user_id: 'L', reel_id: 'r4' }), // someone else's
  ] };
  const g = load(state);
  const view = g.viewGroups();
  assert.deepEqual([...view.keys()], ['b', 'd']);
  assert.deepEqual(view.get('b').pinIds, ['b', 'a', 'c']);
  assert.equal(g.leadOf('c'), 'b');
  assert.equal(g.leadOf('e'), null, 'not in this person\'s view');
  assert.deepEqual(g.placeOf('a').reelIds, ['r2', 'r1', 'r3']);
  state.person = null; // everyone: the other person's reel joins too
  assert.deepEqual(g.placeOf('e').pinIds, ['b', 'a', 'c', 'e']);
  assert.deepEqual(g.placeOf('e').savedBy, ['T', 'L']);
});

test('unconfirmed guesses stay as their own pins in a list and stay out of a trip; two estimates on one spot do not merge', () => {
  const state: any = { trip: null, person: null, trips: [{ id: 't', members: ['T'], excluded: [], countries: ['NZ'], country: 'NZ' }], pins: [
    row({ id: 'a', user_id: 'T', reel_id: 'r1' }), row({ id: 'h', user_id: 'T', reel_id: 'r2', hint: true }),
    row({ id: 'x', user_id: 'T', reel_id: 'r3', place_name: 'Mount Tarawera', category: 'hike', lat: -38.2, lng: 176.5, geo_source: 'claude' }),
    row({ id: 'y', user_id: 'T', reel_id: 'r4', place_name: 'Tarawera Falls', category: 'hike', lat: -38.2, lng: 176.5, geo_source: 'claude' }),
  ] };
  const g = load(state);
  assert.deepEqual([...g.viewGroups().keys()].sort(), ['a', 'h', 'x', 'y']);
  state.trip = 't';
  assert.deepEqual([...g.viewGroups().keys()].sort(), ['a', 'x', 'y']);
});
