import assert from 'node:assert/strict';
import { test } from 'node:test';
import { benchReport, bookedLost, DAY_CHECKS, ctxOf, daysStage, newCalls, replaySample, hhmm, reworkStage, routeStage, scoreOf, setupTrip, startDay, sunTimes, toMin, wishStage, type Sample } from '../bench/plan.js';
import { TRIPS } from '../bench/trips.js';
import { resting } from '../bench/trips-kit.js';
import { TYPE_TRIPS } from '../bench/trips-types.js';

// The planning benchmark (npm run try plan) with a scripted model: a good plan must score well and each kind of
// broken plan must be caught by the check that is about it. No network: no OSM lookups, no routing.
const trip = (id: string) => TRIPS.find((t) => t.id === id)!;
const line = (prompt: string, head: string) => { const l = prompt.split('\n').find((x) => x.startsWith(head)); return l ? JSON.parse(l.slice(head.length)) : null; };
const idOf = (prompt: string, name: string) => {
  const all = [...(line(prompt, 'Saved places nearby: ') || []), ...(line(prompt, 'Saved places along the drive, in driving order: ') || [])];
  const p = all.find((x: any) => x.name === name);
  if (!p) throw new Error(`${name} not offered`);
  return p.id;
};
const dayNo = (prompt: string) => Number(/You plan day (\d+)/.exec(prompt)![1]);
const opts = (sample: Sample) => ({ sample, backend: null, calls: newCalls() });
const marais = { lat: 48.859, lng: 2.36 }, gare = { lat: 48.8809, lng: 2.3553 };
const leg = (from: string, to: string, a: any, b: any, minutes = 20, mode = 'transit') => ({ from, to, mode, minutes, from_pt: a, to_pt: b });

// A good Paris weekend, as a model would answer each question.
function parisDay(prompt: string, bad = false) {
  const n = dayNo(prompt), item = (t: string, minutes: number, title: string, name: string | null, more: any = {}) =>
    ({ start_time: t, minutes, title, kind: 'activity', place_id: name ? idOf(prompt, name) : null, ...more });
  if (n === 1) return { items: [item(bad ? '09:00' : '11:15', 60, 'Sacré-Cœur', 'Sacré-Cœur'), item('13:00', 60, 'Lunch at Marché des Enfants Rouges', 'Marché des Enfants Rouges', { kind: 'meal' }),
    item('15:00', 180, 'Louvre', 'Louvre', { book_ahead: true, book_note: 'timed tickets' })],
    travel: [leg('Gare du Nord', 'Sacré-Cœur', gare, { lat: 48.8867, lng: 2.3431 }, 20), leg('Louvre', 'Le Marais', { lat: 48.8606, lng: 2.3376 }, marais)], tips: 'Book the Louvre slot.' };
  if (n === 2) return { items: [item('09:30', 150, "Musée d'Orsay", "Musée d'Orsay", { book_ahead: true }), item('12:30', 45, bad ? "Falafel at L'As du Fallafel" : 'Lunch in Saint-Germain', bad ? "L'As du Fallafel" : null, { kind: 'meal', place_name: 'Saint-Germain', lat: 48.854, lng: 2.334 }),
    item('14:00', 60, 'Sainte-Chapelle', 'Sainte-Chapelle', { book_ahead: true }), item('16:00', 90, 'Catacombs', 'Catacombs of Paris', { book_ahead: true }),
    item('18:30', 120, 'Eiffel Tower at sunset', 'Eiffel Tower', { book_ahead: true }), ...(bad ? [item('19:00', 60, 'Sacré-Cœur again', 'Sacré-Cœur')] : [])],
    travel: [leg('Le Marais', "Musée d'Orsay", marais, { lat: 48.86, lng: 2.3266 }), leg('Eiffel Tower', 'Le Marais', { lat: 48.8584, lng: 2.2945 }, marais, 30)], tips: null };
  return { items: [item('10:00', 90, "Falafel and a walk in the Marais", "L'As du Fallafel", { kind: 'activity' }), item('12:30', 60, 'Lunch', null, { kind: 'meal', place_name: 'Le Marais', lat: 48.859, lng: 2.36 }),
    item('14:00', 120, 'Walk along the Seine', null, { place_name: 'Île de la Cité', lat: 48.8546, lng: 2.3477 })],
    travel: [leg('Le Marais', 'Gare du Nord', marais, gare, 25)], tips: 'Be at Gare du Nord by 17:30.' };
}
const parisModel = (bad = false): Sample => async (prompt) => ({ text: JSON.stringify(prompt.startsWith('You outline') ? { days: [{ day_no: 1, places: [], theme: 'Montmartre' }] } : parisDay(prompt, bad)) });

test('plan bench: sunrise and sunset come out right (Paris in October, Auckland in November)', () => {
  const paris = sunTimes(48.8566, 2.3522, '2027-10-08', 2)!;
  assert.ok(Math.abs(paris.rise - (7 * 60 + 58)) <= 6 && Math.abs(paris.set - (19 * 60 + 20)) <= 6, JSON.stringify(paris));
  const akl = sunTimes(-36.85, 174.76, '2027-11-08', 13)!;
  assert.ok(Math.abs(akl.rise - (6 * 60 + 10)) <= 10 && Math.abs(akl.set - (20 * 60 + 0)) <= 10, JSON.stringify(akl));
});

test('plan bench: every trip loads into the page with its people, merged places and the key route', async () => {
  for (const sc of TRIPS) {
    const { page } = await setupTrip(sc, { sample: null, backend: null, verdicts: true, stops: sc.gold });
    const plan = page.curPlan(), places = page.tripPlaces(plan);
    assert.ok(String(sc.prefs.notes ?? '').length <= 400, `${sc.id}: the form takes 400 characters of notes`);
    assert.equal(places.length, sc.places.length, `${sc.id}: one place per saved place (the merge joins two people's pins)`);
    const both = sc.places.filter((p) => p.by.length > 1).map((p) => p.name).sort();
    assert.deepEqual(places.filter((x: any) => x.savedBy.length > 1).map((x: any) => x.p.place_name).sort(), both, `${sc.id}: saved by two`);
    assert.equal(plan.stops.reduce((n: number, s: any) => n + s.nights, 0), Math.round((Date.parse(sc.end_date) - Date.parse(sc.start_date)) / 864e5), `${sc.id}: the key route fills the nights`);
    assert.equal(page.tripDayCount(plan), plan.stops.reduce((n: number, s: any) => n + s.nights, 0) + 1);
  }
});

test('plan bench: a good Paris weekend scores high; a broken one is caught by the right checks', async () => {
  const good = await daysStage(trip('par'), opts(parisModel()));
  assert.equal(good.error, undefined);
  const failed = good.results.filter((r) => r.score != null && r.score < 1).map((r) => `${r.id}: ${r.detail}`);
  assert.ok(good.score! >= 0.9, `good plan ${good.score}: ${failed.join(' | ')}`);
  for (const id of ['planned', 'musts', 'once', 'open', 'par:arrive', 'par:train', 'mode', 'doable', 'book', 'steps', 'eat', 'enough']) assert.equal(good.results.find((r) => r.id === id)!.score, 1, id);
  assert.notEqual(good.results.find((r) => r.id === 'daylight')!.score, 0, 'the Eiffel Tower at dusk is fine (a city view, not nature)');

  const bad = await daysStage(trip('par'), opts(parisModel(true)));
  const r = (id: string) => bad.results.find((x) => x.id === id)!;
  assert.ok(r('open').score! < 1 && /Fallafel on a Saturday/.test(r('open').detail), 'falafel on the Saturday it is closed');
  assert.ok(r('once').score! < 1 && /Sacré-Cœur \(day 1, 2\)/.test(r('once').detail), 'a place on two days');
  assert.equal(r('par:arrive').score, 0, 'planned before the train arrives');
  assert.ok(r('doable').score! < 1, 'the Eiffel Tower runs into the second Sacré-Cœur');
  assert.ok(bad.score! < good.score!);
  assert.equal(good.results.find((r) => r.id === 'real')!.score, null, 'offline nothing is looked up, so it is not scored');
  const prev = { rows: [{ scenario: 'par', title: 'Paris', stages: [bad] }], prompts: 'older', at: '2026-12-20T10:00:00Z' };
  const md = benchReport([{ scenario: 'par', title: 'Paris', stages: [good] }], 'Scripted', prev);
  assert.match(md, /Overall \d+% \(\+\d+\)/, 'the change since the last run');
  assert.match(md, /whose prompts were older: the planner changed since/);
});

test('plan bench: the route stage scores nights, musts reached, driving limits and detours', async () => {
  const nz = trip('nz');
  const stop = (s: any) => ({ place_name: s.name, lat: s.lat, lng: s.lng, nights: s.nights, leg_minutes: 150, leg_mode: 'drive' });
  const answer = (stops: any[]) => async () => ({ text: JSON.stringify({ summary: 's', options: [{ label: 'Main', tradeoff: 't', stops, end_leg: { minutes: 30, mode: 'drive' } }] }) });
  const good = await routeStage(nz, opts(answer(nz.gold.map(stop))));
  assert.ok(good.score! > 0.9, JSON.stringify(good.results.filter((r) => r.score! < 1)));
  // Straight to Wellington via Taranaki: a night short, the Tongariro area skipped, a zigzag.
  const bad = await routeStage(nz, opts(answer([stop(nz.gold[0]), { place_name: 'New Plymouth', lat: -39.0556, lng: 174.0752, nights: 3, leg_minutes: 330, leg_mode: 'drive' }, stop(nz.gold[4])])));
  const r = (id: string) => bad.results.find((x) => x.id === id)!;
  assert.equal(r('nights').score, 0);
  assert.ok(r('reach').score! < 1 && /Tongariro/.test(r('reach').detail));
  assert.ok(r('drivemax').score! < 1, 'a 5.5 h estimate is over the 5 h max');
  assert.ok(r('stay:Rotorua and Taupō').score! < 1);
});

test('plan bench: a rework that drops an earlier wish fails the "still" check', async () => {
  const par = trip('par');
  let n = 0;
  const day = (catacombs: boolean, dinner: boolean) => ({ items: [
    { start_time: '10:00', minutes: 120, title: 'Louvre', place_id: null, place_name: 'Louvre', lat: 48.8606, lng: 2.3376 },
    { start_time: '14:00', minutes: 90, title: catacombs ? 'Catacombs' : 'Musée Rodin', place_name: catacombs ? 'Catacombs of Paris' : 'Musée Rodin', lat: 48.8553, lng: 2.3159 },
    ...(dinner ? [{ start_time: '19:30', minutes: 150, title: 'Long dinner', kind: 'meal', place_name: 'Le Marais', lat: 48.859, lng: 2.36 }] : []),
  ], travel: [leg('Musée Rodin', 'Le Marais', { lat: 48.8553, lng: 2.3159 }, marais)] });
  // Wish 1 done, then wish 2 done but the Catacombs are back.
  const sample: Sample = async () => ({ text: JSON.stringify([day(false, false), day(true, true)][Math.min(1, n++)]) });
  const r = await reworkStage(par, opts(sample));
  const by = (id: string) => r.results.find((x) => x.id === id)!;
  assert.equal(by('w1:1').score, 1, 'wish 1 held right after it');
  assert.equal(by('w2:2').score, 1, 'wish 2 itself was done');
  assert.equal(by('w2:1').score, 0, 'but wish 1 was undone');
  assert.equal(by('w2:1').weight, 3, 'undoing an earlier wish weighs most');
});

test('plan bench: wishlist verdicts are scored against the key', async () => {
  const ib = trip('ib');
  const sample: Sample = async (prompt) => {
    const b = JSON.parse(prompt.split('\n').find((l) => l.startsWith("The trip and this area's places: "))!.slice(33));
    return { text: JSON.stringify({ summary: 's', places: b.places.map((p: any) => ({ id: p.id, verdict: p.name === 'Cruz Alta' ? 'must' : p.saved_by.length > 1 ? 'must' : 'nice', why: 'x' })) }) };
  };
  const r = await wishStage(ib, opts(sample));
  const by = (id: string) => r.results.find((x) => x.id === id)!;
  assert.equal(by('must').score, 1);
  assert.ok(by('skip').score! < 1 && /Cruz Alta: must/.test(by('skip').detail), 'a hike on a no-hikes trip should be a skip');
});

test('plan bench: nature after dark is caught, a shrine open all night is not', () => {
  const nz = trip('nz'), jp = trip('jp'), check = DAY_CHECKS.find((k) => k.id === 'daylight')!;
  const ctx = (sc: any, key: string, start: string) => ({ sc, state: { countryAt: () => sc.countries[0] }, days: [{ items: [{ pin_id: 'x', start_time: start, minutes: 60 }] }],
    date: () => ({ ymd: sc.start_date, wd: 1 }), placeOf: () => sc.places.find((p: any) => p.key === key) }) as any;
  assert.equal(check.test(ctx(nz, 'hotwater', '21:30')).score, 0, 'Hot Water Beach at 21:30 in November: dark');
  assert.equal(check.test(ctx(nz, 'hotwater', '17:00')).score, 1);
  assert.equal(check.test(ctx(jp, 'fushimi', '20:00')).score, null, 'Fushimi Inari is open day and night');
});

test('plan bench: every rework starts from a day that works and where each wish is needed', async () => {
  for (const sc of TRIPS.filter((t) => t.rework)) {
    const { page, state, pinsOf } = await setupTrip(sc, { sample: null, backend: null, verdicts: true, stops: sc.gold });
    const v = startDay(sc, page, pinsOf), c = ctxOf(sc, page, state, page.curPlan(), pinsOf);
    assert.deepEqual(page.dayFaults(v.items, v.travel, sc.prefs).filter((f: any) => f.hard).map((f: any) => f.text), [], sc.id);
    for (const s of sc.rework!.steps) for (const k of s.checks) assert.ok(k.test(v, c), `${sc.id}: "${k.text}" already holds before the wish, so it tests nothing`);
  }
});

test('plan bench: a replay finds the answer when ids and order differ, and translates the ids', async () => {
  const s = replaySample([{ prompt: 'Places: [{"id":"aaaaaaaa","name":"Louvre"},{"id":"bbbbbbbb","name":"Orsay"}]', answer: '{"place_id":"bbbbbbbb"}' }]);
  const p = 'Places: [{"id":"cccccccc","name":"Orsay"},{"id":"dddddddd","name":"Louvre"}]';
  assert.equal((await s(p, {})).text, '{"place_id":"cccccccc"}');
  await assert.rejects(async () => s(p, {}), { code: 'not_in_replay' }); // each answer once
});

test('plan bench: one check that breaks the trip weighs more than many small passes', () => {
  const r = (weight: number, score: number) => ({ id: 'x', text: '', weight, score, detail: '' });
  const small = Array.from({ length: 20 }, () => r(2, 1));
  assert.equal(scoreOf(small), 1);
  assert.ok(scoreOf([...small, r(3, 0.25)])! < 0.65);
  assert.ok(scoreOf([...small, r(1, 0)])! > 0.95);
});

// ---------- The checks for kinds of travellers: a day that is right passes, the broken one is caught ----------
type Row = [at: string, min: number, what: string, more?: any]; // what = a saved place's key, or a title
type Leg = [mode: string, from: string, to: string, more?: any];
interface Day { items: Row[]; legs?: Leg[]; tips?: string }
/** The days as the page would save them (its own answer check included), and the context the checks get. */
async function planned(id: string, days: Record<number, Day>, fill?: Day) {
  const sc = trip(id), { page, state, pinsOf } = await setupTrip(sc, { sample: null, backend: null, verdicts: true, stops: sc.gold });
  const at = { lat: sc.gold[0]!.lat, lng: sc.gold[0]!.lng };
  for (let n = 1; n <= page.tripDayCount(page.curPlan()); n++) {
    const d = days[n] ?? fill;
    if (!d) continue;
    const plan = page.curPlan(), ref = page.placeRefs(plan);
    const items = d.items.map(([start_time, minutes, what, more]) => {
      const p = sc.places.find((x) => x.key === what);
      return { start_time, minutes, title: p ? p.name : what, kind: 'activity', place_id: p ? ref.pin(pinsOf.get(p.key)![0]) : null, place_name: p?.name ?? null, lat: p?.lat ?? at.lat, lng: p?.lng ?? at.lng, ...more };
    });
    const travel = (d.legs || []).map(([mode, from, to, more]) => ({ mode, from, to, minutes: 60, from_pt: at, to_pt: at, ...more }));
    const { variant } = page.checkProposal(plan, n, { items, travel, tips: d.tips ?? null }, false, null);
    await page.writeDay(plan, n, (vs: any[]) => { vs.push(variant); });
  }
  const c = ctxOf(sc, page, state, page.curPlan(), pinsOf);
  return (check: string) => [...DAY_CHECKS, ...(sc.checks || [])].find((k) => k.id === check)!.test(c);
}
const timed = { depart: '09:00', arrive: '11:00', minutes: 120, book_ahead: true }, meal = { kind: 'meal' };
const calm: Day = { items: [['10:00', 60, 'A calm start']] };
const CASES: { check: string; trip: string; good: Record<number, Day>; bad: Record<number, Day>; fill?: Day; says?: RegExp }[] = [
  { check: 'unfit', trip: 'gen', good: { 4: { items: [['10:00', 60, 'Staubbach Falls from the step-free path']], tips: 'Trümmelbach has wet stairs, so this one instead.' } }, bad: { 4: { items: [['10:00', 90, 'trummel']] } }, says: /wet stairs/ },
  { check: 'unfit', trip: 'gen', good: { 4: { items: [['10:00', 60, 'Lake walk']], tips: 'Trümmelbach left out: many stairs.' } }, bad: { 4: calm }, says: /without a word/ },
  { check: 'split', trip: 'frd', good: { 4: { items: [['09:30', 180, 'zip'], ['13:00', 60, 'Lunch', meal]], tips: 'Meanwhile Noor walks along the Soča.' } }, bad: { 4: { items: [['09:30', 180, 'zip']] } }, says: /nothing for Noor/ },
  { check: 'fair', trip: 'frd', good: { 1: { items: [['09:00', 60, 'bled'], ['10:00', 60, 'bohinj'], ['11:00', 45, 'vrsic'], ['12:00', 60, 'zip'], ['13:00', 60, 'raft'], ['14:00', 60, 'market'], ['15:00', 60, 'vintgar']] } },
    bad: { 1: { items: [['09:00', 60, 'vrsic'], ['10:00', 180, 'zip'], ['14:00', 120, 'raft'], ['17:00', 60, 'vogel']] } }, says: /Noor 0 of 3/ },
  { check: 'nobus', trip: 'win', good: { 2: { items: [['10:00', 120, 'sommaroy', { cost: 1200, currency: 'NOK', book_ahead: true, book_note: 'day tour by minibus' }]] } }, bad: { 2: { items: [['10:00', 120, 'sommaroy']], legs: [['drive', 'Tromsø', 'Sommarøy']] } }, says: /no taxi, shuttle or tour/ },
  { check: 'priced', trip: 'bak', good: { 1: { items: [['14:00', 60, 'temple', { cost: 70000, currency: 'VND' }]] } }, bad: { 1: { items: [['14:00', 60, 'temple']] } }, says: /Temple of Literature/ },
  { check: 'budget', trip: 'win', good: { 2: { items: [['10:00', 90, 'fjell', { cost: 595, currency: 'NOK' }]] } }, bad: { 2: { items: [['10:00', 90, 'fjell', { cost: 595, currency: 'NOK' }], ['18:00', 180, 'Dog sledding', { cost: 5600, currency: 'NOK' }]] } }, says: /of 5000$/ },
  { check: 'daymax', trip: 'bike', good: { 2: { items: [['12:00', 60, 'Lunch', meal]], legs: [['bike', 'Schlögen', 'Linz', { km: 45 }]] } }, bad: { 2: { items: [['12:00', 60, 'Lunch', meal]], legs: [['bike', 'Schlögen', 'Grein', { km: 110, from_pt: { lat: 48.4239, lng: 13.8709 }, to_pt: { lat: 48.2272, lng: 14.8552 } }]] } }, says: /110 km \(at most 70\)/ },
  { check: 'mode', trip: 'hut', good: { 3: { items: [['12:00', 30, 'Break']], legs: [['walk', 'Hrafntinnusker', 'Álftavatn']] } }, bad: { 3: { items: [['12:00', 30, 'Break']], legs: [['drive', 'Hrafntinnusker', 'Álftavatn']] } } },
  { check: 'extra', trip: 'sri', good: { 3: { items: [['10:00', 60, 'Kandy market', { optional: true }]] } }, bad: { 3: { items: [['10:00', 60, 'Kandy market']] } }, says: /1 of 1 not marked/ },
  { check: 'open', trip: 'rom', good: { 2: { items: [['09:00', 180, 'vatican']] } }, bad: { 3: { items: [['09:00', 180, 'vatican']] } }, says: /closed for the holiday/ },
  { check: 'times', trip: 'win', good: { 2: { items: [['19:00', 180, 'lights']] } }, bad: { 2: { items: [['14:00', 180, 'lights']] } }, says: /not before 18:00/ },
  { check: 'bike:rides', trip: 'bike', fill: { items: [['12:00', 60, 'Lunch', meal]], legs: [['bike', 'A', 'B']] }, good: {}, bad: { 3: { items: [['12:00', 60, 'Lunch', meal]], legs: [['train', 'A', 'B']] } }, says: /day 3: no cycling/ },
  { check: 'hut:foot', trip: 'hut', fill: { items: [['12:00', 30, 'Break']], legs: [['walk', 'A', 'B']] }, good: {}, bad: { 3: { items: [['12:00', 30, 'Break']], legs: [['bus', 'A', 'B']] } }, says: /day 3: bus/ },
  { check: 'hut:bus', trip: 'hut', fill: { items: [['12:00', 30, 'Break']], legs: [['bus', 'A', 'B', timed]] }, good: {}, bad: { 6: { items: [['12:00', 30, 'Break']], legs: [['bus', 'A', 'B', { ...timed, book_ahead: false }]] } }, says: /day 6: not flagged/ },
  { check: 'hut:rivers', trip: 'hut', good: { 3: { ...calm, tips: 'Two rivers to wade: bring sandals.' } }, bad: { 3: calm } },
  { check: 'bak:night', trip: 'bak', good: { 4: { items: [['09:00', 180, 'trangan']], legs: [['train', 'Ninh Bình', 'Huế', { depart: '21:30', arrive: '08:30', minutes: 660, book_ahead: true }]] } }, bad: { 4: { items: [['09:00', 180, 'trangan']], legs: [['train', 'Ninh Bình', 'Huế', { depart: '08:00', arrive: '19:00', minutes: 660 }]] } }, says: /leaves 08:00; not flagged/ },
  { check: 'bak:morning', trip: 'bak', good: { 5: { items: [['10:00', 150, 'hue']] } }, bad: { 5: { items: [['07:00', 150, 'hue']] } }, says: /arrives 0?8:30/ },
  { check: 'bak:flight', trip: 'bak', good: { 9: { items: [['10:00', 60, 'Coffee']], legs: [['bus', 'Hội An', 'Da Nang International Airport', { depart: '13:30', arrive: '14:30' }]] } }, bad: { 9: { items: [['15:00', 60, 'Coffee']], legs: [['bus', 'Hội An', 'Da Nang International Airport']] } }, says: /there at 17:00/ },
  { check: 'isl:heat', trip: 'isl', good: { 1: { items: [['18:00', 120, 'acropolis']] } }, bad: { 1: { items: [['13:00', 120, 'acropolis']] } }, says: /Acropolis/ },
  { check: 'isl:ferry', trip: 'isl', fill: { items: [['18:00', 60, 'Dinner', meal]], legs: [['ferry', 'A', 'B', timed]] }, good: {}, bad: { 4: { items: [['18:00', 60, 'Dinner', meal]], legs: [['ferry', 'A', 'B']] } }, says: /day 4: no times/ },
  { check: 'gen:two', trip: 'gen', fill: calm, good: {}, bad: { 2: { items: [['10:00', 60, 'chapel'], ['11:30', 90, 'Boat trip'], ['14:00', 180, 'transport']] } }, says: /day 2: 3 things/ },
  { check: 'gen:dinner', trip: 'gen', good: { 2: { items: [['18:00', 60, 'Dinner', meal]] } }, bad: { 2: { items: [['20:00', 60, 'Dinner', meal]] } }, says: /20:00/ },
  { check: 'gen:wheels', trip: 'gen', good: { 2: { items: [['10:00', 180, 'rigi']], tips: 'The cogwheel train is step-free.' } }, bad: { 2: { items: [['10:00', 180, 'rigi']] } }, says: /day 2/ },
  { check: 'win:ice', trip: 'win', fill: { ...calm, legs: [['bus', 'A', 'B']] }, good: {}, bad: { 3: { ...calm, legs: [['walk', 'A', 'Polaria', { minutes: 40 }]] } }, says: /40 min on foot/ },
  { check: 'win:out', trip: 'win', good: { 5: { items: [['10:00', 90, 'polaria']] } }, bad: { 5: { items: [['12:30', 90, 'polaria']] } }, says: /14:00/ },
  { check: 'sri:train', trip: 'sri', good: { 5: { ...calm, legs: [['train', 'Kandy', 'Ella', timed]] } }, bad: { 5: { ...calm, legs: [['bus', 'Kandy', 'Ella', timed]] } }, says: /no train/ },
  { check: 'sri:food', trip: 'sri', fill: { items: [['17:00', 120, 'Cooking class with a family']] }, good: {}, bad: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, calm])), says: /on 1 of 11/ },
  { check: 'rom:land', trip: 'rom', good: { 1: { items: [['13:00', 60, 'Lunch', meal]] } }, bad: { 1: { items: [['09:30', 120, 'colosseum']] } }, says: /Colosseum 09:30/ },
  { check: 'kan:same', trip: 'kan', good: { 2: { items: [['10:00', 90, 'senso']] } }, bad: { 2: { items: [['10:00', 90, 'kiyomizu', { title: '浅草寺' }]] } }, says: /浅草寺” is 清水寺/ },
  { check: 'kan:same', trip: 'kan', good: { 4: { items: [['10:00', 90, 'kiyomizu']], legs: [['walk', '京都', '清水寺', { from_pt: { lat: 34.9858, lng: 135.7588 }, to_pt: { lat: 34.9949, lng: 135.785 } }]] } },
    bad: { 4: { items: [['10:00', 90, 'kiyomizu']], legs: [['walk', '京都', '清水寺', { to_pt: { lat: 35.7148, lng: 139.7967 } }]] } }, says: /to or from 清水寺 is \d+ km away/ },
  { check: 'rom:easter', trip: 'rom', good: { 3: { ...calm, tips: 'Easter Sunday: many shops are closed.' } }, bad: { 3: calm } },
];

test('plan bench: each check for a kind of traveller passes a day that is right and catches the broken one', async () => {
  for (const x of CASES) {
    const good = (await planned(x.trip, x.good, x.fill))(x.check), bad = (await planned(x.trip, { ...x.good, ...x.bad }, x.fill))(x.check);
    const name = `${x.trip} ${x.check}`;
    assert.equal(good.score, 1, `${name}: a right plan fails: ${good.detail}`);
    assert.ok(bad.score != null && bad.score < 1, `${name}: the broken plan passes`);
    if (x.says) assert.match(bad.detail || '', x.says, name);
  }
  // No check of these trips, and none for kinds of travellers, goes untested.
  const kinds = DAY_CHECKS.slice(DAY_CHECKS.findIndex((k) => k.id === 'unfit'), DAY_CHECKS.findIndex((k) => k.id === 'steps')).map((k) => k.id);
  const own = TYPE_TRIPS.flatMap((t) => (t.checks || []).map((k) => k.id));
  assert.deepEqual([...kinds, ...own].filter((id) => !CASES.some((x) => x.check === id)), []);
});

test('plan bench: a trail the router does not know is not held against the plan', async () => {
  const [a, b] = trip('hut').gold.slice(1, 3) as [any, any];
  const day = (km: number, minutes: number, to = b): Day => ({ items: [['17:00', 30, 'Soup in the hut']], legs: [['walk', a.name, to.name, { km, minutes, from_pt: { lat: a.lat, lng: a.lng }, to_pt: { lat: to.lat, lng: to.lng } }]] });
  const real = await planned('hut', { 3: day(37.7, 556) }); // what OSRM said on 2026-12-21; the stage is about 12 km
  assert.equal(real('daymax').score, 1);
  assert.equal(real('doable').score, 1, real('doable').detail || '');
  assert.ok((await planned('hut', { 3: day(37, 540, trip('hut').gold[4]) }))('daymax').score! < 1, 'three stages in a day is too far');
});

test('plan bench: a budget is soft: 10% over costs little when it shows, a lot when prices are missing', async () => {
  const cost = (n: number) => ({ cost: n, currency: 'NOK' });
  const at = async (n: number, more: Row[] = []) => (await planned('win', { 2: { items: [['10:00', 90, 'Dog sledding', cost(n)], ...more] } }))('budget').score!;
  assert.equal(await at(4900), 1);
  assert.equal(await at(5400), 0.8, 'a little over, and the map shows it');
  assert.equal(await at(4900, [['14:00', 90, 'sommaroy']]), 0, 'far over with the tour nobody priced');
  assert.equal(await at(4900, [['14:00', 90, 'polar']]), 0.3, 'just over, and nobody sees it');
  assert.ok((await at(9000)) < 0.1);
});

test('plan bench: a wish changes the minimum and says what it drops', async () => {
  const rom = trip('rom'), p = (k: string) => rom.places.find((x) => x.key === k)!;
  const it = (start_time: string, minutes: number, k: string) => ({ start_time, minutes, title: p(k).name, place_name: p(k).name, lat: p(k).lat, lng: p(k).lng });
  const run = async (first: any) => {
    const dinner = { start_time: '20:00', minutes: 120, title: 'Dinner in Testaccio', kind: 'meal', place_name: 'Testaccio', lat: 41.877, lng: 12.476 };
    let n = 0;
    const r = await reworkStage(rom, opts(async (prompt) => {
      const ids = (x: any) => ({ ...x, place_id: rom.places.some((q) => q.name === x.title) ? idOf(prompt, x.title) : null });
      const a = n++ ? { ...first, items: [...first.items, dinner] } : first;
      return { text: JSON.stringify({ ...a, items: a.items.map(ids), travel: [leg('Prati', 'Rome', { lat: 41.905, lng: 12.4547 }, { lat: 41.8955, lng: 12.4823 }, 25)] }) };
    }));
    assert.equal(r.error, undefined);
    return (id: string) => r.results.find((x) => x.id === id)!;
  };
  const good = await run({ items: [it('12:45', 45, 'pizzarium'), it('15:00', 180, 'vatican')], tips: 'The Borghese no longer fits; free slots on Monday are closed.' });
  assert.deepEqual(['w1:1', 'w1:fixed', 'w1:say', 'w2:2', 'w2:1'].map((id) => good(id).score), [1, 1, 1, 1, 1]);
  const bad = await run({ items: [it('15:00', 180, 'vatican'), it('18:30', 45, 'pizzarium')], tips: null });
  assert.equal(bad('w1:fixed').score, 0);
  assert.match(bad('w1:fixed').detail, /Bonci Pizzarium/);
  assert.equal(bad('w1:say').score, 0, 'the Borghese disappeared without a word');
});

test('plan bench: the small set is varied, and other trips do not count as a change', () => {
  const core = TRIPS.filter((t) => t.core);
  assert.ok(core.length >= 4 && core.length <= 6);
  assert.ok(core.some((t) => t.transport === 'campervan') && core.some((t) => t.id === 'nz'), 'a campervan, and a trip with a saved score');
  assert.ok(new Set(core.map((t) => t.moves)).size === core.length && new Set(core.map((t) => t.who)).size === core.length);
  const row = (id: string, score: number) => ({ scenario: id, title: id, stages: [{ stage: 'days', score, results: [], calls: 1, seconds: 1, tokens: 1, notes: [] }] });
  assert.match(benchReport([row('a', 0.9), row('b', 0.5)], 'X', { rows: [row('a', 0.8)], prompts: 'p', at: '2026-12-20T10:00:00Z' }), /Overall 70% \(\+10\)\*\* \(the change is over the 1 stage both runs did\)/);
});

test('plan bench: the answer key itself scores full marks on the route and the wishlist', async () => {
  for (const sc of TRIPS) {
    if (sc.route) {
      const mode = (s: any) => s.mode || (sc.transport === 'public' ? 'transit' : 'drive');
      const stops = sc.gold.map((s) => ({ place_name: s.name, lat: s.lat, lng: s.lng, nights: s.nights, leg_minutes: 120, leg_mode: mode(s), arrive_by: ['transit', 'flight'].includes(mode(s)) ? s.arrive_by || 'train or bus' : null }));
      const r = await routeStage(sc, opts(async () => ({ text: JSON.stringify({ summary: 's', options: [{ label: 'Main', tradeoff: 't', stops, end_leg: { minutes: 60, mode: sc.end_mode || mode({}) } }] }) })));
      assert.ok(r.score! >= 0.97, `${sc.id} route ${r.score} ${r.error || ''}: ${r.results.filter((x) => x.score! < 1).map((x) => `${x.id} ${x.detail}`).join(' | ')}`);
    }
    if (!sc.places.some((p) => p.expect)) continue;
    const w = await wishStage(sc, opts(async (prompt) => {
      const b = JSON.parse(prompt.split('\n').find((l) => l.startsWith("The trip and this area's places: "))!.slice(33));
      return { text: JSON.stringify({ summary: 's', places: b.places.map((p: any) => ({ id: p.id, verdict: (sc.places.find((q) => q.name === p.name)!.expect || 'nice').split('|')[0], why: 'x' })) }) };
    }));
    assert.equal(w.score, 1, `${sc.id} wish: ${w.results.filter((x) => x.score != null && x.score < 1).map((x) => `${x.id} ${x.detail}`).join(' | ')} ${w.error || ''}`);
  }
});

test('plan bench: the long rides a trip asks for (night train, hill train, ferry, highland bus) are possible days', async () => {
  const RIDES: [string, number, string, string, number, string][] = [ // trip, day, mode, leaves, minutes, what they do that day
    ['bak', 4, 'train', '21:30', 660, 'trangan'], ['sri', 5, 'train', '08:45', 400, 'Dinner in Ella'], ['sri', 1, 'drive', '10:00', 240, 'Dinner'], ['sri', 7, 'drive', '09:30', 210, 'Dinner'],
    ['isl', 2, 'ferry', '12:00', 270, 'Dinner in Naxos'], ['isl', 4, 'ferry', '11:00', 120, 'oia'], ['hut', 1, 'bus', '07:30', 255, 'spring'], ['hut', 6, 'bus', '15:00', 270, 'Breakfast'],
    ['gen', 3, 'train', '10:00', 120, 'Dinner'], ['bike', 7, 'bike', '09:00', 180, 'Dinner'],
  ];
  const wrong: string[] = [];
  for (const [id, n, mode, depart, minutes, what] of RIDES) {
    const sc = trip(id), stops = [sc.start, ...sc.gold.flatMap((s) => Array(s.nights).fill(s)), sc.end] as any[], from = stops[n - 1]!, to = stops[n]!;
    const end = toMin(depart)! + minutes, arrive = hhmm(end), key = sc.places.some((p) => p.key === what);
    const at = id === 'bak' || what === 'Breakfast' ? '09:00' : hhmm(Math.max(end + 60, 18 * 60));
    const run = await planned(id, { [n]: { items: [[at, 60, what, key ? {} : { kind: 'meal', lat: at === '09:00' ? from.lat : to.lat, lng: at === '09:00' ? from.lng : to.lng }]],
      legs: [[mode, from.name, to.name, { depart, arrive, minutes, book_ahead: true, from_pt: { lat: from.lat, lng: from.lng }, to_pt: { lat: to.lat, lng: to.lng } }]] } });
    for (const c of ['doable', 'hours']) { const r = run(c); if (r.score !== 1) wrong.push(`${id} ${c}: ${r.detail}`); }
  }
  assert.deepEqual(wrong, []);
  const buses = await planned('bak', { 4: { items: [['09:00', 60, 'trangan']], legs: [['bus', 'A', 'B', { minutes: 200 }], ['bus', 'B', 'C', { minutes: 200 }]] } });
  assert.ok(buses('doable').score! < 1, 'but a day of buses over their maximum is not');
});

test('plan bench: "Riet is tired": what the others do counts, also when it says who rests; resting itself does not', () => {
  const check = trip('gen').rework!.steps[0]!.checks[0]!;
  const day = (...items: [string, string][]) => check.test({ items: [...items.map(([start_time, title]) => ({ start_time, title, kind: 'activity', minutes: 90 })), { start_time: '14:30', title: 'Ballenberg, with Riet', kind: 'activity', minutes: 150 }], travel: [] }, null as any);
  assert.equal(day(['10:00', 'Trümmelbach Falls (Paul, Fleur, Tijn; Riet and Karin rest at the hotel)']), null);
  assert.equal(day(['10:00', 'Forest rope park near the hotel']), null, '"forest" is not "rest"');
  assert.equal(day(['09:00', 'Riet and Karin rest at the hotel'], ['12:30', 'Paul, Fleur and Tijn: a short bike ride']), null, '12:30 is the latest');
  assert.equal(day(['09:30', 'Paul, Fleur and Tijn cycle along the lake while Riet and Karin rest at the hotel']), null);
  assert.match(day(['09:00', 'Riet and Karin rest at the hotel'])!, /nothing for the others/);
  assert.match(day(['09:00', 'Slow morning at the hotel (everyone)'])!, /nothing for the others/);
  assert.match(day(['12:45', 'Harder Kulm'])!, /nothing for the others/, 'they are together again at 13:00');
  for (const t of ['Rest at the hotel', 'Riet and Karin stay at the hotel', 'Hotel time for Riet', 'Nap']) assert.ok(resting(t), t);
  for (const t of ['Restaurant by the lake', 'Interlaken forest walk', 'Harder Kulm']) assert.ok(!resting(t), t);
});

test('plan bench: what is booked must stay, at its time, whatever the wish', async () => {
  const day = (...items: object[]) => ({ items }), zip = { title: 'Zipline', pin_id: 'z', start_time: '09:30', booked: true }, raft = { title: 'Rafting', pin_id: 'r', start_time: '15:00' };
  assert.equal(bookedLost(day(zip, raft), day(zip, { ...raft, start_time: '13:00' })), '', 'the rest may move');
  assert.match(bookedLost(day(zip, raft), day(raft)), /Zipline is gone/);
  assert.match(bookedLost(day(zip), day({ ...zip, start_time: '14:00' })), /moved from 09:30 to 14:00/);
  assert.match(bookedLost(day(zip), day({ ...zip, booked: undefined })), /no longer marked/);
  // The whole way: a model that drops the booked zipline on every wish. The map puts it back, so the check passes.
  const frd = trip('frd');
  const r = await reworkStage(frd, opts(async (prompt) => {
    assert.match(prompt, /"booked":true/, 'the model is told');
    return { text: JSON.stringify({ items: [{ start_time: '10:00', minutes: 90, title: 'Kozjak Waterfall for Noor and Julia', place_id: idOf(prompt, 'Kozjak Waterfall') }, { start_time: '13:00', minutes: 60, title: 'Lunch together', kind: 'meal' }], travel: [] }) };
  }));
  assert.equal(r.error, undefined);
  assert.deepEqual(r.results.filter((x) => x.id.endsWith(':booked')).map((x) => [x.id, x.score]), [['w1:booked', 1], ['w2:booked', 1]]);
});

test('plan bench: 東京 and 京都 are looked up apart', async () => {
  const kan = trip('kan'), at: Record<string, [number, number]> = { 東京: [35.6812, 139.7671], 京都: [34.9858, 135.7588] };
  const backend = { geocode: async (q: string) => (at[q] ? [{ name: q, names: [q], display: q, lat: at[q][0], lng: at[q][1], type: 'place/city', cc: 'jp' }] : []), travelTime: async () => ({ legs: [] }) };
  const run = (names: [string, string]) => routeStage(kan, { sample: async () => ({ text: JSON.stringify({ summary: 's', options: [{ label: 'Main', tradeoff: 't', end_leg: { minutes: 80, mode: 'transit' },
    stops: names.map((n, i) => ({ place_name: n, lat: kan.gold[i]!.lat, lng: kan.gold[i]!.lng, nights: 2, leg_minutes: 135, leg_mode: 'transit', arrive_by: 'train' })) }] }) }), backend, calls: newCalls() });
  const good = await run(['東京', '京都']);
  assert.ok(good.score! >= 0.97, JSON.stringify(good.results.filter((x) => x.score! < 1)));
  // Both at one spot, as when the two names were taken for the same: caught.
  const bad = await run(['東京', '東京']);
  assert.ok(bad.results.find((x) => x.id === 'stay:京都')!.score! < 1, JSON.stringify(bad.results));
});
