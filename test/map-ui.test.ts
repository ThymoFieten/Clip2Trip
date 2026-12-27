import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPage } from '../artifact/tools/build-page.mjs';
import { loadSrc } from '../artifact/tools/load-src.mjs';

// Small pieces of the map page that run on their own. What the screens look like and do is tested by clicking
// through them: test/e2e.
const html = buildPage();

test('the page script parses (a duplicate name or syntax slip blanks the whole map)', () => {
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
  assert.ok(scripts.length > 0);
  for (const code of scripts) assert.doesNotThrow(() => new Function(code.replace(/^\s*import\s.*$/gm, '')));
});

test('search: name matches first, then region/country, one row per place; matches in other lists apart', () => {
  const pins = [
    { id: 'a', user_id: 1, place_name: 'Hot Water Beach', region: 'Coromandel', country: 'NZ', category: 'beach' },
    { id: 'b', user_id: 1, place_name: 'Beach Café', region: 'Wellington', country: 'NZ', category: 'food' },
    { id: 'c', user_id: 1, place_name: 'Mount Cook', region: 'Canterbury', country: 'NZ', category: 'hike' },
    { id: 'd', user_id: 1, place_name: 'Bay of beaches lookout', region: null, country: 'NZ', category: 'viewpoint' },
    { id: 'a2', user_id: 1, place_name: 'Hot Water Beach', region: 'Coromandel', country: 'NZ', category: 'beach' },
    { id: 'o', user_id: 2, place_name: 'Beach Bar', country: 'NZ', category: 'food' },
    { id: 's', user_id: 2, place_name: 'Hot Water Beach', country: 'NZ', category: 'beach' },
    { id: 'h', user_id: 2, place_name: 'Beach guess', country: 'NZ', category: 'beach', hint: true },
  ];
  const state: any = { q: 'beach', country: null, person: 1, pins, filt: { cats: new Set() } };
  const { listPins, otherMatches } = loadSrc(['screens/place-list.js'], {
    state, fold: (s: string) => String(s ?? '').toLowerCase(), visiblePins: () => pins.filter((p) => p.user_id === state.person && p.id !== 'a2'), // one pin per place, like the real one
    countryName: () => 'New Zealand', CAT_LABEL: { beach: 'Beach', food: 'Food', hike: 'Hike', viewpoint: 'Viewpoint' }, CATS: ['hike', 'viewpoint', 'beach', 'food'],
    curTrip: () => null, loadList: () => new Map(pins.map((p) => [p.id, {}])), isHint: (p: any) => !!p.hint,
  });
  const ids = (l: any[]) => l.map((p) => p.id);
  assert.deepEqual(ids(listPins()), ['b', 'd', 'a']);
  assert.deepEqual(ids(otherMatches()), ['o'], 'same-name places and unconfirmed guesses stay out');
  state.q = 'canterbury';
  assert.deepEqual(ids(listPins()), ['c']);
  state.person = null; state.q = 'beach';
  assert.deepEqual(otherMatches(), [], 'everyone: nothing is in another list');
});

test('search shows a place saved twice once, on the merged places themselves', () => {
  const at = { user_id: 1, country: 'NZ', region: 'Coromandel', category: 'beach', lng: 175.8, geo_source: 'osm' };
  const pins = [
    { ...at, id: 'a', reel_id: 'r1', place_name: 'Hot Water Beach', lat: -36.88, confidence: 0.6 },
    { ...at, id: 'a2', reel_id: 'r2', place_name: 'Hot Water Beach', lat: -36.881, confidence: 0.9 },
    { ...at, id: 'far', reel_id: 'r3', place_name: 'Hot Water Beach', lat: -38, confidence: 0.9 },
    { ...at, id: 'guess', reel_id: 'r4', place_name: 'Hot Water Beach', lat: -36.88, confidence: 0.9 },
  ];
  const state: any = { q: 'hot water', country: null, person: null, trip: null, trips: [], pins, filt: { cats: new Set() },
    reels: ['r1', 'r2', 'r3', 'r4'].map((id) => ({ id, status: id === 'r4' ? 'unplaced' : 'placed' })) };
  const { listPins, reelById } = loadSrc(['base/state.js', 'base/tell.js', 'merge.js', 'geomatch.js', 'store/merged-places.js', 'map/view.js', 'screens/place-card.js', 'screens/place-list.js'], {
    state, countryName: () => 'New Zealand', CAT_LABEL: { beach: 'Beach' }, CATS: ['beach'], COUNTRIES: {}, lsGet: () => null, LS_PERSON: 'person', LS_TRIP: 'trip', EVERYONE: '*',
  });
  assert.deepEqual(listPins().map((p: any) => p.id).sort(), ['a2', 'far', 'guess'], 'the best-known pin of the two, a namesake far away, and a guess apart');
  state.reels = [{ id: 'r9', status: 'new' }]; // a new list is a new index
  assert.deepEqual([reelById('r9').status, reelById('r1')], ['new', undefined]);
});

test('a server older than the page (no load_map / save_changes) gets a clear message; failed calls are noted', async () => {
  const pageWith = (message: string) => {
    const noted: unknown[][] = [];
    const { loadRows, write } = loadSrc(['base/constants.js', 'base/values.js', 'store/server.js', 'screens/update.js'], {
      state: { mode: 'sql', mcp: { callTool: async () => { throw { code: 'tool_error', message }; } } },
      window: {}, addEventListener: () => {}, $: () => ({ addEventListener() {} }), sleep: async () => {}, queuePinCopy: () => {},
      noteProblem: (where: string, e: any) => noted.push([where, e && e.code]), outboxTake: () => [], outboxReturn: () => {}, outboxSent: () => {},
    });
    return { loadRows, write, noted };
  };
  const old = pageWith('Tool load_map not found');
  await assert.rejects(old.loadRows(), (e: any) => e.code === 'old_server');
  await assert.rejects(old.write([{ type: 'release_claims', page: 'abcd1234' }]), (e: any) => e.code === 'old_server');
  assert.deepEqual(old.noted, [['load_map', 'old_server'], ['save_changes', 'old_server']]);
  await assert.rejects(pageWith('database busy').loadRows(), (e: any) => e.code === 'tool_error');
});

test('booking note: "Booked" once, not "Book ahead: Booked: …"', () => {
  const h = (_t: string, a: any) => ({ pill: a.text });
  const foldBox = (_k: string, sum: string) => ({ sum });
  const { bookFold } = loadSrc(['plan/day.js'], { h, foldBox });
  assert.deepEqual(bookFold('Booked: pick-up 08:00', false), { sum: 'Booked: pick-up 08:00' });
  assert.deepEqual(bookFold('pick-up 08:00', true), { sum: 'Booked: pick-up 08:00' });
  assert.deepEqual(bookFold('Ferry fills up in summer', false), { sum: 'Book ahead: Ferry fills up in summer' });
  assert.deepEqual(bookFold(null, false), { pill: 'Book ahead' });
});

test('what the logic tells has one screen that listens, and none listens for nothing', () => {
  const names = (word: string) => [...html.matchAll(new RegExp(`\\b${word}\\("(\\w+)"`, 'g'))].map((m) => m[1]!);
  const told = [...new Set(names('tell'))].sort();
  assert.ok(told.includes('plan'));
  assert.deepEqual(names('listen').sort(), told);
  const { tell, listen } = loadSrc(['base/tell.js']), got: unknown[] = [];
  tell('toast', 'nobody listens yet');
  listen('toast', (text: string) => got.push(text));
  tell('toast', 'Saved');
  assert.deepEqual(got, ['Saved']);
});

test('where the data comes from: the computer, the copy in storage, or nothing yet', () => {
  const mode = (state: any, MOCK: unknown = null, pref: string | null = null) => {
    const told: string[] = [];
    loadSrc(['store/mode.js'], { state, MOCK, LS_MOCK: 'k', lsGet: () => pref, applyBaseStyle: () => {}, tell: (what: string) => told.push(what) }).decideMode();
    assert.deepEqual(told, ['mode']);
    return state.mode;
  };
  const mcp = {}, realDb = {};
  assert.equal(mode({}), 'pending');
  assert.equal(mode({ capsResolved: true }), 'none');
  assert.equal(mode({ mcp, realDb }), 'sql');
  assert.equal(mode({ mcp, realDb, host: 'up' }), 'sql');
  assert.equal(mode({ mcp, realDb, host: 'late' }), 'cloud', 'the copy, until the computer answers');
  assert.equal(mode({ mcp, host: 'late' }), 'sql', 'no copy to show: keep to the computer');
  assert.equal(mode({ mcp, realDb, host: 'none' }), 'cloud');
  assert.deepEqual([mode({}, {}), mode({ mcp }, {}), mode({ mcp }, {}, '1'), mode({ realDb }, {}, '0')], ['mock', 'sql', 'mock', 'cloud'], 'sample data');
});

test('picking a person after a trip stops following the trip plan', () => {
  const calls: string[] = [];
  const state: any = { trip: 't1', person: null, panel: null, plan: { x: 1 }, planError: 'e', country: 'NZ' };
  const { choosePerson: fn } = loadSrc(['base/tell.js', 'screens/top-bar.js'], {
    state, LS_TRIP: 'k', lsSet: () => {}, savePerson: () => calls.push('save'), watchDays: () => calls.push('watch'), closePanel: () => {}, renderAll: () => calls.push('render'),
    visiblePins: () => [{ country: 'NZ' }], setCountry: () => calls.push('country'), topCountry: () => 'NZ',
  });
  fn('u2');
  assert.deepEqual([state.trip, state.person, state.plan, state.planError], [null, 'u2', null, null]);
  assert.deepEqual(calls, ['save', 'watch', 'render']);
  fn(null);
  assert.equal(state.person, null);
  assert.ok(!calls.slice(3).includes('watch'), 'no trip left: nothing to stop');
});

test('plan tab: trip dates in one line, and how high the phone sheet opens per screen', () => {
  const { fmtRange, planSheet } = loadSrc(['base/tell.js', 'plan-screens/overview.js'], { fmtDay: (d: string) => d });
  assert.equal(fmtRange('2026-11-01', '2026-11-08'), '1–8 Nov');
  assert.equal(fmtRange('2026-10-29', '2026-12-03'), '29 Oct – 3 Dec');
  assert.equal(fmtRange('2026-12-30', '2027-01-04'), '30 Dec 2026 – 4 Jan 2027');
  assert.deepEqual([{ view: 'days', day: null }, { view: 'days', day: 3 }, { view: 'route', day: null }].map(planSheet), ['peek', 'half', 'full']);
});
