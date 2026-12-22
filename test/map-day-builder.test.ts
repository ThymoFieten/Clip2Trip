import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPlace, saveDay, saveStops, saveTrip, saveWish } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage } from './helpers/map-page.js';

// The Plan tab's day builder (artifact/map.html): Claude drafts a day with page tools, the page checks the answer
// (the chat's save_day checks + checkDay), Accept writes the day into the map's storage. Claude is faked here.
async function setup() {
  const s = await memStore();
  const sam = await s.addUser('Sam', 'sam', '1'), alex = await s.addUser('Alex', 'alex', '2');
  const pin = (name: string, lat: number, lng: number, category: string, user = sam.id) =>
    addPlace(s, user, name, lat, lng, { category, time_needed: '2 h', blurb: `A note about ${name}` });
  const cove = await pin('Cathedral Cove', -36.828, 175.79, 'beach');
  const hot = await pin('Hot Water Beach', -36.887, 175.822, 'beach', alex.id);
  const pinnacles = await pin('Pinnacles Track', -37.05, 175.705, 'hike');
  const museum = await pin('Auckland Museum', -36.86, 174.778, 'activity');
  const trip = await saveTrip(s, {
    name: 'NZ', countries: ['NZ'], members: ['Sam', 'Alex'], start_date: '2026-11-01', end_date: '2026-11-04', transport: 'campervan',
    start_place: { name: 'Auckland', lat: -36.85, lng: 174.76, country: 'NZ' }, end_place: { name: 'Rotorua', lat: -38.14, lng: 176.25, country: 'NZ' },
    prefs: { pace: 'relaxed', wake: '08:00', drive_normal_min: 180 },
  });
  const tripId = trip.id as string;
  await saveStops(s, tripId, [
    { place_name: 'Hahei', lat: -36.84, lng: 175.8, nights: 2, sleep: 'Hahei Holiday Resort', sleep_kind: 'camp' },
    { place_name: 'Rotorua', lat: -38.14, lng: 176.25, nights: 1 },
  ]);
  await saveWish(s, tripId, [{ pin_id: hot.id, verdict: 'must' }, { pin_id: pinnacles.id, verdict: 'skip' }]);
  await saveDay(s, { trip_id: tripId, day_no: 1, items: [{ start_time: '14:00', minutes: 120, title: 'Cathedral Cove walk', pin_id: cove.id }] });
  const r = await seededPage(s, tripId);
  r.state.pins = [cove, hot, pinnacles, museum];
  r.state.users = [{ id: sam.id, name: 'Sam' }, { id: alex.id, name: 'Alex' }];
  r.state.planUi = { view: 'days', day: 2, branch: {} };
  return { s, tripId, cove, hot, pinnacles, museum, ...r };
}

test('day builder: the day frame comes from the route (where the day starts, where they sleep) and the days around it', async () => {
  const { cove, state, page } = await setup();
  const b2 = page.dayBrief(state.plan, 2);
  assert.deepEqual([b2.date, b2.of_days, b2.pace, b2.activity_hours, b2.wake, b2.drive_normal_min], ['2026-11-02', 4, 'relaxed', 4, '08:00', 180]);
  assert.equal(b2.starts_at.name, 'Hahei');
  assert.deepEqual([b2.sleeps_at.name, b2.sleeps_at.sleep, b2.sleeps_at.kind], ['Hahei', 'Hahei Holiday Resort', 'camp']);
  assert.deepEqual(b2.day_before.items, ['14:00 Cathedral Cove walk']);
  assert.deepEqual(b2.places_used_on_other_days, { [cove.id.slice(0, 8)]: 1 });
  assert.equal(page.dayBrief(state.plan, 3).sleeps_at.name, 'Rotorua');
  const b4 = page.dayBrief(state.plan, 4);
  assert.deepEqual([b4.starts_at.name, b4.sleeps_at.name, b4.sleeps_at.trip_ends], ['Rotorua', 'Rotorua', true]);
  assert.equal(page.dayBrief(state.plan, 1).starts_at.name, 'Auckland');
});

test('day builder: nearby places carry the wishlist verdict and who saved them; far ones stay out', async () => {
  const { hot, pinnacles, state, page } = await setup();
  const near = page.nearbyPlaces(state.plan, -36.84, 175.8, 40);
  const by = Object.fromEntries(near.map((p: any) => [p.name, p]));
  assert.deepEqual(Object.keys(by).sort(), ['Cathedral Cove', 'Hot Water Beach'], 'a skip place is never offered');
  assert.deepEqual([by['Hot Water Beach'].id, by['Hot Water Beach'].verdict, by['Hot Water Beach'].saved_by], [hot.id.slice(0, 8), 'must', ['Alex']]);
  void pinnacles;
  assert.equal(near[0].name, 'Hot Water Beach', 'musts first (a limit never cuts one), then nearest');
});

test('day builder: the prompt carries the day rules, the answer shape, every wish so far, and the faults to fix', async () => {
  const { page } = await setup();
  const inline = { brief: { day_no: 2 }, places: [] };
  const p = page.draftPrompt(2, { routed: false, asks: ['a beach day'], inline });
  for (const part of ['set est: true', 'activity_hours', 'never over drive_max_min', "never 'skip' ones", 'notes are the travellers',
    'rhythm: averages over the trip, not rules', 'place_id null', 'Say "check"', "The planner's wishes for this day: a beach day", 'Reply with ONLY one JSON object', 'Day: {"day_no":2}']) assert.ok(p.includes(part), part);
  assert.ok(!/tool/.test(p), 'one question, no tools');
  const prev = { items: [{ start_time: '09:00', minutes: 60, title: 'Swim', kind: 'activity', pin_id: null, place_name: 'Hahei Beach', lat: 1, lng: 2 }], travel: [], tips: null };
  const p2 = page.draftPrompt(2, { routed: false, previous: prev, asks: ['No hiking, sore knee.', 'Start the day about an hour later.'], inline });
  assert.ok(p2.includes('Your previous proposal for this day: {"items":[{"start_time":"09:00"'));
  assert.ok(p2.includes('Earlier wishes for this day, which still apply: No hiking, sore knee.'), 'a rework keeps the earlier wishes');
  assert.ok(p2.includes('Change it as asked now: Start the day about an hour later.'));
  const p3 = page.draftPrompt(2, { routed: true, previous: prev, fix: ['15 min between "A" and "B", but getting there takes 90 min'], inline });
  assert.ok(p3.includes('the map then times road legs'));
  assert.ok(p3.includes('Your previous proposal has problems the map found. Fix them and keep the rest: 15 min between'));
});

test("day builder: the answer is checked (places by short id, times, order, limits) and warned like checkDay", async () => {
  const { cove, hot, pinnacles, state, page } = await setup();
  const raw = {
    summary: 'Beaches', tips: 'Low tide 12:40, check',
    items: [
      { start_time: '13:00', minutes: 120, title: 'Hot Water Beach', place_id: hot.id.slice(0, 8), lat: 0, lng: 0, cost: 0, currency: 'nzd' },
      { start_time: '09:00', minutes: 180, title: 'Pinnacles', place_id: pinnacles.id.slice(0, 8) },
      { title: 'Ice cream', kind: 'meal', place_name: 'Hahei store', lat: -36.84, lng: 175.8 },
      { start_time: '25:99', minutes: 60, title: 'Cove again', place_id: cove.id.slice(0, 8) },
      { start_time: '16:00', minutes: 30, title: 'Lookout', place_id: 'deadbeef', place_name: 'Shakespeare Cliff', lat: -36.82, lng: 175.7 },
      { start_time: '18:00', title: '' },
    ],
    travel: [{ from: 'Hahei', to: 'Hot Water Beach', mode: 'Campervan', minutes: 15.4, km: 9, est: false, from_pt: { lat: -36.84, lng: 175.8 }, to_pt: { lat: -36.887, lng: 175.822 } }, { from: 'x', to: 'y' }],
  };
  const r = page.checkProposal(state.plan, 2, raw, false, null);
  const v = r.variant;
  assert.deepEqual(v.items.map((i: any) => [i.start_time, i.title]), [['09:00', 'Pinnacles'], [null, 'Ice cream'], [null, 'Cove again'], ['13:00', 'Hot Water Beach'], ['16:00', 'Lookout']], 'untimed items stay after the item they followed');
  assert.deepEqual(v.items.map((i: any) => i.seq), [0, 1, 2, 3, 4]);
  const hw = v.items[3];
  assert.deepEqual([hw.pin_id, hw.source, hw.place_name, hw.lat, hw.currency], [hot.id, 'reel', 'Hot Water Beach', hot.lat, 'NZD']);
  const look = v.items[4];
  assert.deepEqual([look.pin_id, look.source, look.place_name, look.lat], [null, 'claude', 'Shakespeare Cliff', -36.82]);
  assert.deepEqual(v.travel.map((l: any) => [l.mode, l.minutes, l.est]), [['campervan', 15, true]], 'not routed: every leg stays an estimate');
  assert.equal(v.stop_id, state.plan.stops[0].id, "tonight's stop from the route");
  assert.deepEqual([v.day_no, v.date, v.status, v.tips], [2, '2026-11-02', 'draft', 'Low tide 12:40, check']);
  assert.ok(r.problems.some((p: string) => /without a title/.test(p)));
  assert.ok(r.problems.some((p: string) => /Cove again.*no valid time/.test(p)));
  assert.ok(r.problems.some((p: string) => /Lookout.*isn't on this trip/.test(p)));
  assert.ok(r.problems.some((p: string) => /travel leg without a duration/.test(p)));
  assert.ok(r.warnings.includes('Pinnacles Track is marked skip on the wishlist.'));
  assert.ok(r.warnings.includes('Cathedral Cove is also on day 1.'));
  assert.ok(r.warnings.some((w: string) => /more than a relaxed day/.test(w)), 'checkDay: 5 h of activities on a relaxed day');
  assert.equal(page.checkProposal(state.plan, 2, { items: [{ title: '' }] }, false, null).variant, null);
  assert.equal(page.checkProposal(state.plan, 2, 'nope', false, null).variant, null);
  assert.equal(page.checkProposal(state.plan, 2, { items: [{ title: 'A', minutes: 1 }], travel: [{ minutes: 20, est: false }] }, true, null).variant.travel[0].est, false, 'routed legs keep est: false');
});

test('day builder: one question per draft, accept into storage; a rework keeps the wishes; accept again', async () => {
  const { tripId, hot, state, page } = await setup();
  const prompts: string[] = [];
  let answer: any = { summary: 'Hot pools day', items: [{ start_time: '10:00', minutes: 120, title: 'Dig a pool', place_id: hot.id.slice(0, 8) }],
    travel: [{ from: 'Hahei', to: 'Hot Water Beach', mode: 'campervan', minutes: 15, from_pt: { lat: -36.84, lng: 175.8 }, to_pt: { lat: -36.887, lng: 175.822 } }], tips: 'Low tide 12:40' };
  let failOnce = true;
  state.sample = async (prompt: string, opts: any) => {
    if (failOnce) { failOnce = false; throw { code: 'upstream_error', message: "Claude access isn't confirmed" }; }
    assert.equal(opts.tools, undefined);
    assert.equal(opts.cache, false, 'never an answer from the 5-minute memory');
    prompts.push(prompt);
    opts.onText({ text: '{"items":' });
    return { text: 'Here it is:\n```json\n' + JSON.stringify(answer) + '\n```', modelTierApplied: opts.modelTier };
  };
  await page.draftDay(2, 'hot pools please');
  const d = state.planUi.draft;
  assert.equal(d.status, 'ready');
  assert.ok(prompts[0].includes("The planner's wishes for this day: hot pools please"));
  assert.ok(prompts[0].includes('Hot Water Beach'), 'the saved places nearby are in the prompt');
  assert.deepEqual([d.result.calls, d.result.tier, d.result.summary], [1, 'default', 'Hot pools day']);
  assert.deepEqual(page.curPlan().days.map((x: any) => x.day_no), [1], 'nothing saved before Accept');

  await page.acceptDraft();
  assert.equal(state.planUi.draft, null);
  const doc = (await state.db.doc(page.dayPath(tripId, 2)).get()).data();
  assert.deepEqual([doc.rev, doc.date, doc.variants.length, doc.variants[0].status, doc.variants[0].items[0].title, doc.variants[0].items[0].pin_id],
    [1, '2026-11-02', 1, 'draft', 'Dig a pool', hot.id]);
  assert.deepEqual(doc.variants[0].asks, ['hot pools please'], 'the wishes stay with the day');
  assert.deepEqual(page.curPlan().days.map((x: any) => x.day_no), [1, 2]);

  // A change reworks the draft on screen (the previous proposal and every wish go into the prompt); Accept replaces the day.
  await page.draftDay(2, null);
  assert.ok(prompts[1].includes("The planner's wishes for this day: hot pools please"), 'a redraft keeps the wishes it was planned with');
  answer = { ...answer, items: [{ start_time: '11:00', minutes: 90, title: 'Dig a pool, later', place_id: hot.id.slice(0, 8) }] };
  await page.draftDay(2, 'Start the day about an hour later.', true);
  assert.ok(prompts[2].includes('Your previous proposal for this day:') && prompts[2].includes('Change it as asked now: Start the day about an hour later.'));
  assert.ok(prompts[2].includes('Earlier wishes for this day, which still apply: hot pools please'));
  await page.acceptDraft();
  const doc2 = (await state.db.doc(page.dayPath(tripId, 2)).get()).data();
  assert.deepEqual([doc2.rev, doc2.variants.length, doc2.variants[0].items[0].start_time, doc2.variants[0].id], [2, 1, '11:00', doc.variants[0].id]);
  // An accepted day can be redrafted on request.
  const before = prompts.length;
  await page.draftDay(2, null);
  assert.equal(prompts.length, before + 1);
});

test('day builder: at the computer the page times the road legs and looks up places nobody saved', async () => {
  const { hot, state, page } = await setup();
  const calls: any[] = [];
  state.geocode = async (q: string) => { calls.push(['geocode', q]); return q === 'Hahei Lookout' ? [{ name: 'Hahei Lookout', type: 'tourism/viewpoint', lat: -36.8402, lng: 175.8015, cc: 'NZ' }] : []; };
  state.mcp = { callTool: async (_s: string, tool: string, args: any) => { calls.push([tool, args.points.length, args.mode]); return { legs: [{ minutes: 14, km: 9 }] }; } };
  state.sample = async () => ({ text: JSON.stringify({ items: [
    { start_time: '10:00', minutes: 60, title: 'Ice cream', kind: 'meal', place_name: 'Hahei Lookout', lat: -36.845, lng: 175.81 },
    { start_time: '12:00', minutes: 60, title: 'Pools', place_id: hot.id.slice(0, 8) },
    { start_time: '15:00', minutes: 30, title: 'Lookout', place_name: 'Nowhere Lookout', lat: -36.86, lng: 175.81 },
  ], travel: [{ from: 'Hahei Lookout', to: 'Pools', mode: 'drive', minutes: 30, from_pt: { lat: -36.845, lng: 175.81 }, to_pt: { lat: hot.lat, lng: hot.lng } }] }) });
  await page.draftDay(2, null);
  const v = state.planUi.draft.result.variant;
  assert.deepEqual(calls.filter((c) => c[0] === 'travel_time'), [['travel_time', 2, 'drive']]);
  assert.deepEqual([v.travel[0].minutes, v.travel[0].est], [14, false], 'the routed time replaces the guess');
  const store = v.items.find((i: any) => i.title === 'Ice cream'), look = v.items.find((i: any) => i.title === 'Lookout');
  assert.deepEqual([store.lat, store.approx, v.travel[0].from_pt.lat], [-36.8402, undefined, -36.8402], 'found on OpenStreetMap: its spot, and the leg moves with it');
  assert.equal(look.approx, true, 'not found: marked approximate');
});

test('day builder: a day that cannot work is sent back once with the faults; the better answer is kept', async () => {
  const { state, page } = await setup();
  const prompts: string[] = [];
  const day = (second: string) => ({ items: [{ start_time: '10:00', minutes: 60, title: 'Lake walk' }, { start_time: second, minutes: 60, title: 'Cave tour' }],
    travel: [{ from: 'Lake walk', to: 'Cave tour', mode: 'drive', minutes: 90, from_pt: { lat: -36.84, lng: 175.8 }, to_pt: { lat: -37.4, lng: 175.9 } }] });
  state.sample = async (p: string) => { prompts.push(p); return { text: JSON.stringify(day(prompts.length === 1 ? '11:15' : '12:45')) }; };
  await page.draftDay(2, null);
  const r = state.planUi.draft.result;
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Fix them and keep the rest: 15 min between "Lake walk" and "Cave tour", but getting there takes 90 min/);
  assert.deepEqual([r.calls, r.fixed, r.variant.items[1].start_time], [2, true, '12:45']);
  // A fix that is no better: the first answer stays.
  prompts.length = 0;
  state.sample = async (p: string) => { prompts.push(p); return { text: JSON.stringify(day('11:15')) }; };
  await page.draftDay(2, null);
  assert.deepEqual([state.planUi.draft.result.calls, state.planUi.draft.result.fixed], [2, false]);
});

test('day builder: a stop far off the day is a fault; a lunch halfway along a long drive is not', async () => {
  const { state, page } = await setup();
  // Day 3 drives Hahei → Rotorua (~150 km); a stop halfway is ~75 km from both ends but on the way.
  const leg = { from: 'Hahei', to: 'Rotorua', mode: 'drive', minutes: 170, from_pt: { lat: -36.84, lng: 175.8 }, to_pt: { lat: -38.14, lng: 176.25 } };
  const ask = (lat: number, lng: number) => async () => ({ text: JSON.stringify({ items: [{ start_time: '12:00', minutes: 45, title: 'Lunch', kind: 'meal', place_name: 'Somewhere', lat, lng }], travel: [leg] }) });
  state.sample = ask(-37.49, 176.03);
  await page.draftDay(3, null);
  assert.ok(!state.planUi.draft.result.warnings.some((w: string) => /off the day's way/.test(w)), state.planUi.draft.result.warnings.join('\n'));
  state.planUi.draft = null;
  state.sample = ask(-39.49, 174.3); // ~250 km off the line
  await page.draftDay(3, null);
  assert.ok(state.planUi.draft.result.warnings.some((w: string) => /"Lunch" is \d+ km off the day's way/.test(w)));
});

test("prefs: the trip's notes are saved and reach every day's brief and the route", async () => {
  const { state, page } = await setup();
  await page.savePrefs(state.plan, { pace: 'relaxed', wake: '08:00', drive_normal_min: 180, notes: '  Two of us, one bad knee: no steep hikes  ' });
  await page.loadPlan();
  const plan = page.curPlan();
  assert.equal(page.dayBrief(plan, 2).notes, 'Two of us, one bad knee: no steep hikes');
  assert.equal(page.routeBrief(plan).notes, 'Two of us, one bad knee: no steep hikes');
  assert.deepEqual(page.dayBrief(plan, 2).travellers, ['Sam', 'Alex']);
});

test('day builder: places whose ids share a prefix get longer short ids, and Claude\'s id finds the right one', async () => {
  const { cove, state, page } = await setup();
  const twin = (id: string, name: string, lat: number) => ({ ...cove, id, place_name: name, lat, lng: 175.8, category: 'viewpoint' });
  state.pins.push(twin('00000000-0000-4000-8000-00000000000a', 'Lookout A', -36.5), twin('00000000-0000-4000-8000-00000000000b', 'Lookout B', -36.6));
  const near = page.nearbyPlaces(state.plan, -36.55, 175.8, 20);
  const ids = Object.fromEntries(near.map((p: any) => [p.name, p.id]));
  assert.deepEqual(ids, { 'Lookout A': '00000000-0000-4000-8000-00000000000a', 'Lookout B': '00000000-0000-4000-8000-00000000000b' });
  const r = page.checkProposal(state.plan, 2, { items: [{ start_time: '10:00', minutes: 30, title: 'B', place_id: ids['Lookout B'] }, { start_time: '11:00', minutes: 30, title: 'Short', place_id: '00000000' }] }, false, null);
  assert.deepEqual(r.variant.items.map((i: any) => [i.title, i.pin_id]), [['B', '00000000-0000-4000-8000-00000000000b'], ['Short', null]], 'an ambiguous id links nothing');
});
