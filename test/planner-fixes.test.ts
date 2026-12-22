import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupTrip, type Backend, type Sample } from '../lib/llm/plan-bench.js';
import { TRIPS } from '../scripts/try-trips.js';

// The planner issues the benchmark of 2026-12-21 found: unreadable answers, a must that got lost, odd walking routes.
const trip = (id: string) => TRIPS.find((t) => t.id === id)!;
const open = async (id: string, sample: Sample | null, backend: Backend | null = null) => {
  const sc = trip(id), r = await setupTrip(sc, { sample, backend, verdicts: true, stops: sc.gold });
  return { ...r, plan: r.page.curPlan() };
};
const cafe = { start_time: '10:00', minutes: 60, title: 'Coffee', kind: 'meal', place_id: null };
const at = (name: string, start_time = '11:30', minutes = 120) => ({ start_time, minutes, title: name, kind: 'activity', place_id: null as string | null, place_name: name });

test('answers: a stray quote before a closing bracket is repaired; a readable answer stays as it is', async () => {
  const { page } = await open('jp', null);
  // The three unreadable answers, cut short.
  assert.deepEqual(page.parseAnswer('{"items":[{"book_note":"queues build quickly.","},{"start_time":"10:20"}]}'), { items: [{ book_note: 'queues build quickly.' }, { start_time: '10:20' }] });
  assert.deepEqual(page.parseAnswer('{"travel":[{"to_pt":{"lat":34.68,"lng":135.8},"},{"from":"Nara"}]}'), { travel: [{ to_pt: { lat: 34.68, lng: 135.8 } }, { from: 'Nara' }] });
  assert.deepEqual(page.parseAnswer('{"a":"x,"}'), { a: 'x,' });
  assert.throws(() => page.parseAnswer('{"items": [oops'), { code: 'invalid_json' });
});

test('answers: an unreadable day is asked once more; one cut off by the length limit is not', async () => {
  let n = 0;
  const good = JSON.stringify({ items: [cafe], travel: [] });
  const r = await open('jp', async () => ({ text: ++n === 1 ? 'Sorry, {"items": [oops' : good }));
  const d = await r.page.runDraft(r.plan, 2, { asks: [] });
  assert.equal(d.variant.items[0].title, 'Coffee');
  assert.deepEqual([n, d.calls], [2, 2]);
  n = 0;
  const cut = await open('jp', async () => { n++; return { text: '{"items": [', truncated: true }; });
  await assert.rejects(cut.page.runDraft(cut.plan, 2, { asks: [] }), { code: 'cut_off' });
  assert.equal(n, 1);
});

test('wishlist: what two people saved is not skipped by the model alone, unless a wish asked for it', async () => {
  const { page, plan } = await open('jp', null);
  const x = page.tripPlaces(plan).find((y: any) => y.p.place_name === 'Ghibli Museum');
  const area = page.placeAreas(plan).find((a: any) => a.places.some((y: any) => y.id === x.id));
  const other = area.places.find((y: any) => y.savedBy.length === 1), ref = page.placeRefs(plan);
  // As in the real flow, where nothing is decided yet.
  const raw = { places: [x, other].map((y) => ({ id: ref.short(y), verdict: 'skip', why: 'far' })) };
  const r = page.checkVerdicts(plan, area, raw);
  assert.deepEqual(r.verdicts[x.id], { verdict: 'nice', why: 'far' });
  assert.equal(r.verdicts[other.id].verdict, 'skip');
  assert.ok(r.problems.some((p: string) => /would skip Ghibli Museum, but 2 of you saved it/.test(p)));
  assert.equal(page.checkVerdicts(plan, area, raw, true).verdicts[x.id].verdict, 'skip', 'the planner asked something about this area');
});

/** Build days on the Japan trip: the outline puts the Ghibli Museum on Tuesday (closed); `day` answers each day. */
async function japan(day: (n: number, prompt: string) => any[]) {
  const asked: { n: number; prompt: string }[] = [];
  const r: any = await open('jp', async (prompt) => {
    const ids = Object.fromEntries(r.page.tripPlaces(r.page.curPlan()).map((x: any) => [x.p.place_name, r.page.placeRefs(r.page.curPlan()).short(x)]));
    if (prompt.startsWith('You outline')) {
      r.outline = prompt;
      return { text: JSON.stringify({ days: [{ day_no: 1, places: [ids['Sensō-ji']] }, { day_no: 2, places: [ids['Ghibli Museum']] }, { day_no: 4, places: [ids['Fushimi Inari Taisha']] }, { day_no: 6, places: [ids['Nara Park']] }] }) };
    }
    const n = Number(/You plan day (\d+)/.exec(prompt)![1]); asked.push({ n, prompt });
    return { text: JSON.stringify({ items: day(n, prompt).map((i) => ({ ...i, place_id: ids[i.place_name] ?? null })), travel: [] }) };
  });
  await r.page.buildDays();
  const plan = r.page.curPlan(), names = (n: number) => plan.days.find((d: any) => d.day_no === n).items.map((i: any) => i.title);
  return { ...r, asked, names, build: r.state.planUi.build };
}
const others: Record<number, any[]> = { 1: [at('Sensō-ji')], 4: [at('Fushimi Inari Taisha')], 6: [at('Nara Park')] };

test('build days: the outline knows the weekdays; a must its day left out goes to the next day that can reach it', async () => {
  const r = await japan((n, p) => (n === 3 && /could not go on day 2/.test(p) ? [at('Ghibli Museum')] : others[n] ?? [cafe]));
  assert.match(r.outline, /"weekday":"Tuesday"/);
  assert.deepEqual(r.names(3), ['Ghibli Museum']);
  assert.ok(!/Ghibli Museum \(day 2\)/.test(r.asked.find((a: any) => a.n === 4)!.prompt), 'the other days hear where it went');
  assert.equal(r.asked.length, 7, 'no extra question');
  assert.deepEqual(r.build.left, []);
});

test('build days: a must still left over is offered to one built day; that day counts only when it keeps its other musts', async () => {
  // Day 3 leaves it out too, so the first day gets the question.
  const late = (n: number, p: string, keep: boolean) => (/is on no day yet/.test(p) ? [...(keep ? [at('Sensō-ji', '08:30', 90)] : []), at('Ghibli Museum', '14:00')] : others[n] ?? [cafe]);
  const ok = await japan((n, p) => late(n, p, true));
  assert.deepEqual(ok.asked.slice(7).map((a: any) => a.n), [1]);
  assert.deepEqual(ok.names(1), ['Sensō-ji', 'Ghibli Museum']);
  assert.deepEqual([ok.build.status, ok.build.left], ['done', []]);
  const no = await japan((n, p) => late(n, p, false));
  assert.deepEqual(no.names(1), ['Sensō-ji'], 'a trade of one must for another is refused');
  assert.deepEqual(no.build.left, ['Ghibli Museum']);
});

test('build days: the usage limit while looking for a day for a must leaves the built days alone', async () => {
  const r = await japan((n, p) => { if (/is on no day yet/.test(p)) throw { code: 'rate_limited', message: 'limit' }; return others[n] ?? [cafe]; });
  assert.deepEqual([r.build.status, r.build.done, r.build.left], ['done', 7, ['Ghibli Museum']]);
});

test('routing: a short walk the router sends round the river is timed from its straight line; a real drive is not touched', async () => {
  const backend = { geocode: async () => [], travelTime: async () => ({ legs: [{ minutes: 79, km: 20 }] }) } as unknown as Backend;
  const { page } = await open('ib', null, backend);
  const leg = { from_pt: { lat: 38.7117, lng: -9.1301 }, to_pt: { lat: 38.7068, lng: -9.1317 } };
  const walk = await page.routedLeg(leg, 'walk');
  assert.ok(walk.minutes >= 8 && walk.minutes <= 12 && walk.km < 1, JSON.stringify(walk));
  assert.deepEqual(await page.routedLeg(leg, 'drive'), { minutes: 79, km: 20 }, 'a car may really have to go round');
  assert.deepEqual(await page.routedLeg({ from_pt: leg.from_pt, to_pt: { lat: 38.6, lng: -9.13 } }, 'walk'), { minutes: 79, km: 20 });
});

test('day plans: a wish outranks the musts, and a flight is always booked ahead', async () => {
  const { page, plan } = await open('jp', null);
  assert.match(page.draftPrompt(4, { asks: ['It rains all day: mostly indoor things.'] }), /Wishes come before the musts/);
  assert.ok(!/Wishes come before/.test(page.draftPrompt(4, { asks: [] })));
  const r = page.checkProposal(plan, 1, { items: [cafe], travel: [{ mode: 'flight', minutes: 90, from: 'A', to: 'B' }, { mode: 'bus', minutes: 20, from: 'B', to: 'C' }] }, false, null);
  assert.deepEqual(r.variant.travel.map((l: any) => l.book_ahead), [true, false]);
});

test('fix round: with as many faults left, the version that misses by less is kept', async () => {
  // The travel max of the Japan trip is 240 min; the model answers 300, then `second`.
  const run = async (second: number) => {
    let n = 0;
    const r = await open('jp', async () => ({ text: JSON.stringify({ items: [cafe], travel: [{ from: 'X', to: 'Y', mode: 'train', minutes: n++ ? second : 230 }, { from: 'Y', to: 'Z', mode: 'train', minutes: 70 }] }) }));
    const d = await r.page.runDraft(r.plan, 4, { asks: [] });
    return [n, d.fixed, d.variant.travel[0].minutes];
  };
  assert.deepEqual(await run(175), [2, true, 175], '245 instead of 300');
  assert.deepEqual(await run(235), [2, false, 230], '305: worse, the first one stays');
});

test('day check: the way to a spot comes before the first stop there, not between two stops on the same spot', async () => {
  const { page } = await open('par', null);
  const tower = { lat: 48.8584, lng: 2.2945 }, cat = { lat: 48.8338, lng: 2.3324 };
  const items = (stroll: string, where: any) => [{ start_time: '13:30', minutes: 90, title: 'Catacombs', ...cat }, { start_time: stroll, minutes: 75, title: 'Champ de Mars stroll', ...where }, { start_time: '17:00', minutes: 120, title: 'Eiffel Tower', ...tower }];
  const travel = [{ from: 'Catacombs', to: 'Eiffel Tower', mode: 'train', minutes: 30, from_pt: cat, to_pt: tower }];
  assert.deepEqual(page.dayFaults(items('15:45', { lat: 48.8556, lng: 2.2986 }), travel, {}), []);
  assert.equal(page.dayFaults(items('15:05', { lat: 48.8556, lng: 2.2986 }), travel, {}).length, 1, 'too tight before the stroll');
  assert.equal(page.dayFaults(items('15:45', { lat: 48.8867, lng: 2.3431 }), travel, {}).length, 1, 'a stop somewhere else on the way changes nothing');
});

// ---- What the benchmark of 2026-12-22 found ----
const leg = (from: string, to: string, minutes: number, more: any = {}) => ({ from, to, mode: 'walk', minutes, ...more });

test('day check: the way home, or on to the airport, is not counted before an earlier stop', async () => {
  const { page } = await open('par', null);
  // The hotel stands next to the market: walking back to it after the Louvre comes after everything.
  const hotel = { lat: 48.8625, lng: 2.361 }, market = { lat: 48.863, lng: 2.362 }, louvre = { lat: 48.8606, lng: 2.3376 };
  const items = [{ start_time: '13:15', minutes: 45, title: 'Falafel lunch', place_name: "L'As du Fallafel", lat: 48.8574, lng: 2.359 }, { start_time: '14:15', minutes: 60, title: 'Browse the covered market', place_name: 'Marché des Enfants Rouges', ...market }, { start_time: '15:45', minutes: 210, title: 'Louvre highlights', place_name: 'Louvre', ...louvre }];
  const travel = [leg("L'As du Fallafel", 'Marché des Enfants Rouges', 12), leg('Marché des Enfants Rouges', 'Louvre', 25, { mode: 'train', depart: '15:15' }), leg('Louvre', 'Hotel in the Marais', 27, { from_pt: louvre, to_pt: hotel })];
  assert.deepEqual([...page.travelBefore(items, travel)], [[1, 12]]);
  assert.deepEqual(page.dayFaults(items, travel, {}), []);
  assert.equal(page.dayFaults(items, [leg("L'As du Fallafel", 'Marché des Enfants Rouges', 40), ...travel.slice(1)], {}).length, 1, 'a real one is still found');
  const stirling = [{ start_time: '11:45', minutes: 120, title: 'Stirling Castle' }, { start_time: '14:00', minutes: 45, title: 'Lunch in Stirling Old Town', place_name: 'Café near Stirling Castle' }];
  assert.deepEqual([...page.travelBefore(stirling, [leg('Drumnadrochit', 'Stirling Castle', 201), leg('Stirling Castle', 'Café near Stirling Castle', 10), leg('Café near Stirling Castle', 'Edinburgh Airport', 41)])], [[0, 201], [1, 10]]);
});

test('day check: dropping others off and coming back happens during a stop; a car park is part of the way there', async () => {
  const { page } = await open('frd', null);
  const items = [{ start_time: '09:00', minutes: 180, title: 'Zipline Canyon Učja (Daan, Sem, Bas)' }, { start_time: '12:15', minutes: 40, title: 'Lunch together in Bovec' }];
  const trip = [leg('Bovec', 'Zipline Canyon Učja', 11), leg('Zipline Canyon Učja', 'Kozjak Waterfall', 23), leg('Kozjak Waterfall', 'Zipline Canyon Učja', 23), leg('Zipline Canyon Učja', 'Bovec', 11)];
  const need = page.travelBefore(items, trip);
  assert.deepEqual([need.get(0), need.get(1)], [11, 11]);
  assert.deepEqual(page.dayFaults(items, trip, { wake: '08:30' }), []);
  const told = [{ ...items[0], title: 'Zipline Canyon Učja (Daan, Sem, Bas); Noor and Julia walk to Kozjak Waterfall' }, items[1]];
  assert.deepEqual(page.dayFaults(told, trip, { wake: '08:30' }), [], 'also when the title names where the others go');
  assert.equal(page.travelBefore([{ ...items[0], minutes: 30 }, items[1]], trip).get(1), 57, 'a stop too short for it: it counts');
  const storr = [{ start_time: '10:00', minutes: 120, title: 'Old Man of Storr' }, { start_time: '13:00', minutes: 60, title: 'Lunch in Portree' }];
  assert.deepEqual([...page.travelBefore(storr, [leg('Uig', 'Old Man of Storr car park', 30), leg('Old Man of Storr car park', 'Old Man of Storr', 45), leg('Old Man of Storr', 'Portree', 15)])], [[0, 75], [1, 15]]);
});

test('day plans: "near" a saved place is not that place; an item without a title gets its place\'s name', async () => {
  const { page, plan } = await open('sri', null);
  const rock = { lat: 7.9567, lng: 80.7599 }, item = (more: any) => ({ start_time: '19:00', minutes: 60, kind: 'meal', place_id: null, ...rock, ...more });
  const saved = (name: string) => !!page.checkProposal(plan, 1, { items: [item({ title: 'X', place_name: name })] }, false, null).variant.items[0].pin_id;
  assert.deepEqual(['Guesthouse near Sigiriya rock', 'Village home cooking class near Sigiriya', 'Sigiriya', 'Sigiriya Rock'].map(saved), [false, false, true, true]);
  const id = page.placeRefs(plan).short(page.tripPlaces(plan).find((x: any) => x.p.place_name === 'Sigiriya'));
  const r = page.checkProposal(plan, 1, { items: [item({ place_name: 'Lunch at the inn' }), item({ start_time: '20:30', place_id: id }), item({ start_time: '21:00' })] }, false, null);
  assert.deepEqual(r.variant.items.map((i: any) => i.title), ['Lunch at the inn', 'Sigiriya']);
  assert.equal(r.problems.length, 1, 'no title and no place: left out, and said so');
});

test('route: a stop moved to its spot on OpenStreetMap keeps its bike legs', async () => {
  const stop = (place_name: string, lat: number, lng: number) => ({ place_name, lat, lng, country: 'AT', nights: 3, leg_minutes: 200, leg_km: 50, leg_mode: 'bike' });
  const answer = JSON.stringify({ options: [{ label: 'A', stops: [stop('Linz', 48.3, 14.28), stop('Melk', 48.22, 15.33)], end_leg: { minutes: 300, km: 70, mode: 'bike' } }] });
  const spots: Record<string, any> = { Linz: { lat: 48.32, lng: 14.3 }, Melk: { lat: 48.24, lng: 15.35 } };
  const backend = { geocode: async (q: string) => (spots[q] ? [{ name: q, display: q, ...spots[q], country: 'AT', cc: 'AT', osm_key: 'place', osm_value: 'town', class: 'place', type: 'town' }] : []), travelTime: async () => ({ legs: [] }) } as unknown as Backend;
  const { page } = await setupTrip(trip('bike'), { sample: async () => ({ text: answer }), backend, verdicts: true, stops: null });
  const o = (await page.runRoute(page.curPlan(), { asks: [] })).options[0];
  assert.deepEqual(o.stops.map((s: any) => s.lat), [48.32, 48.24], 'both were moved');
  assert.deepEqual(page.routeLegs(page.curPlan().trip, o.stops, o.endLeg).map((x: any) => [x.leg.mode, x.leg.minutes]), [['bike', 200], ['bike', 200], ['bike', 300]]);
});
