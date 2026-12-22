import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { slice } from './helpers/map-page.js';

// Small pieces of the map page that run on their own. What the screens look like and do is tested by clicking
// through them: test/e2e.
const html = readFileSync(new URL('../artifact/map.html', import.meta.url), 'utf8');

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
  const { listPins, otherMatches } = new Function('state', 'fold', 'visiblePins', 'leadOf', 'countryName', 'CAT_LABEL', 'CATS', 'curTrip', 'loadList', 'isHint',
    slice('function listPins()', 'function renderList()') + '; return { listPins, otherMatches };')(
    state, (s: string) => String(s ?? '').toLowerCase(), () => pins.filter((p) => p.user_id === state.person), (id: string) => (id === 'a2' ? 'a' : id), () => 'New Zealand',
    { beach: 'Beach', food: 'Food', hike: 'Hike', viewpoint: 'Viewpoint' }, ['hike', 'viewpoint', 'beach', 'food'], () => null, () => new Map(pins.map((p) => [p.id, {}])), (p: any) => !!p.hint);
  const ids = (l: any[]) => l.map((p) => p.id);
  assert.deepEqual(ids(listPins()), ['b', 'd', 'a']);
  assert.deepEqual(ids(otherMatches()), ['o'], 'same-name places and unconfirmed guesses stay out');
  state.q = 'canterbury';
  assert.deepEqual(ids(listPins()), ['c']);
  state.person = null; state.q = 'beach';
  assert.deepEqual(otherMatches(), [], 'everyone: nothing is in another list');
});

test('a server older than the page (no load_map / save_changes) gets a clear message; failed calls are noted', async () => {
  const pageWith = (message: string) => new Function('state',
    'const window = {}; const SERVER = "host:clip2trip"; const sleep = async () => {}; const queuePinCopy = () => {}; const str = (v) => (v == null ? null : String(v)); const noted = []; const noteProblem = (where, e) => noted.push([where, e && e.code]); const outboxTake = () => [], outboxReturn = () => {}, outboxSent = () => {};' +
    slice('function toolValue(p', 'function renderUpdate') + slice("// The server's tools for the map's data", 'async function loadData') +
    '; return { loadRows, write, noted };')({ mode: 'sql', mcp: { callTool: async () => { throw { code: 'tool_error', message }; } } });
  const old = pageWith('Tool load_map not found');
  await assert.rejects(old.loadRows(), (e: any) => e.code === 'old_server');
  await assert.rejects(old.write([{ type: 'release_claims', page: 'abcd1234' }]), (e: any) => e.code === 'old_server');
  assert.deepEqual(old.noted, [['load_map', 'old_server'], ['save_changes', 'old_server']]);
  await assert.rejects(pageWith('database busy').loadRows(), (e: any) => e.code === 'tool_error');
});

test('booking note: "Booked" once, not "Book ahead: Booked: …"', () => {
  const code = slice('const bookFold', '\n};') + '\n};';
  const h = (_t: string, a: any) => ({ pill: a.text });
  const foldBox = (_k: string, sum: string) => ({ sum });
  const bookFold = new Function('h', 'foldBox', code + '; return bookFold;')(h, foldBox);
  assert.deepEqual(bookFold('Booked: pick-up 08:00', false), { sum: 'Booked: pick-up 08:00' });
  assert.deepEqual(bookFold('pick-up 08:00', true), { sum: 'Booked: pick-up 08:00' });
  assert.deepEqual(bookFold('Ferry fills up in summer', false), { sum: 'Book ahead: Ferry fills up in summer' });
  assert.deepEqual(bookFold(null, false), { pill: 'Book ahead' });
});

test('picking a person after a trip stops following the trip plan', () => {
  const code = slice('function choosePerson(id)', '// Pick a trip');
  const calls: string[] = [];
  const state: any = { trip: 't1', person: null, panel: null, plan: { x: 1 }, planError: 'e', country: 'NZ' };
  const fn = new Function('state', 'LS_TRIP', 'lsSet', 'savePerson', 'watchDays', 'closePanel', 'renderAll', 'visiblePins', 'setCountry', 'topCountry',
    code + '; return choosePerson;')(state, 'k', () => {}, () => calls.push('save'), () => calls.push('watch'), () => {}, () => calls.push('render'),
    () => [{ country: 'NZ' }], () => calls.push('country'), () => 'NZ');
  fn('u2');
  assert.deepEqual([state.trip, state.person, state.plan, state.planError], [null, 'u2', null, null]);
  assert.deepEqual(calls, ['save', 'watch', 'render']);
  fn(null);
  assert.equal(state.person, null);
  assert.ok(!calls.slice(3).includes('watch'), 'no trip left: nothing to stop');
});

test('plan tab: trip dates in one line, and how high the phone sheet opens per screen', () => {
  const fmtRange = new Function('fmtDay', slice('// "1–8 Nov"', 'function renderPlanDays') + '; return fmtRange;')((d: string) => d);
  assert.equal(fmtRange('2026-11-01', '2026-11-08'), '1–8 Nov');
  assert.equal(fmtRange('2026-10-29', '2026-12-03'), '29 Oct – 3 Dec');
  assert.equal(fmtRange('2026-12-30', '2027-01-04'), '30 Dec 2026 – 4 Jan 2027');
  const planSheet = new Function(slice('function planSheet', '\nfunction renderPlan()') + '; return planSheet;')();
  assert.deepEqual([{ view: 'days', day: null }, { view: 'days', day: 3 }, { view: 'route', day: null }].map(planSheet), ['peek', 'half', 'full']);
});
