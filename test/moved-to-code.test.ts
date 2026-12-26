import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSrc } from '../artifact/tools/load-src.mjs';
import { setupTrip, type Backend, type Sample } from '../bench/plan.js';
import { TRIPS } from '../bench/trips.js';
import { ANSWER, BASICS, CLAUDE, IN_NZ } from './helpers/map-page.js';

// What the model was asked for or told to leave alone, and the map now does itself.
const open = async (id: string, sample: Sample | null = null, backend: Backend | null = null) => {
  const sc = TRIPS.find((t) => t.id === id)!, r = await setupTrip(sc, { sample, backend, verdicts: true, stops: sc.gold });
  return { ...r, sc, plan: r.page.curPlan() };
};
const lineOf = (prompt: string, head: string) => JSON.parse(prompt.split('\n').find((x) => x.startsWith(head))!.slice(head.length));

test('a day: a short answer gives the same day as a full one', async () => {
  const { page, plan } = await open('jp');
  const ref = page.placeRefs(plan), start = page.startOfDay(plan, 2), saved = ref.places.find((x: any) => x.p.place_name === 'Sensō-ji');
  const from = start.place_name || start.name, a = { lat: start.lat, lng: start.lng }, b = { lat: saved.p.lat, lng: saved.p.lng }, c = { lat: 35.7, lng: 139.8 };
  const short = { items: [{ start_time: '10:00', minutes: 90, title: 'Temple visit', kind: 'activity', place_id: ref.short(saved) }, { start_time: '12:30', minutes: 60, title: 'Lunch', kind: 'meal', place_name: 'Soba Ya', ...c }],
    travel: [{ from, to: 'Sensō-ji', mode: 'train', minutes: 20 }, { from: 'Temple visit', to: 'Soba Ya', mode: 'walk', minutes: 10 }] };
  const full = { travel_day: false, tips: null, items: short.items.map((i) => ({ optional: false, cost: null, currency: null, book_ahead: false, book_note: null, place_name: 'Sensō-ji', ...b, ...i })),
    travel: short.travel.map((l, i) => ({ km: null, depart: null, arrive: null, line: null, cost: null, currency: null, book_ahead: false, book_note: null, est: true, from_pt: i ? b : a, to_pt: i ? c : b, ...l })) };
  const day = (raw: any) => { const { variant, problems } = page.checkProposal(plan, 2, raw, false, null); return { problems, items: variant.items.map(({ id: _, ...x }: any) => x), travel: variant.travel, tips: variant.tips }; };
  assert.deepEqual(day(short), day(full));
  assert.deepEqual(day(short).travel.map((l: any) => [l.from_pt, l.to_pt]), [[a, b], [b, c]]);
});

test('a day: a leg goes to the place with that whole name, not to the first one that has it in it', async () => {
  const { page, plan } = await open('jp');
  const start = page.startOfDay(plan, 2), town = start.place_name || start.name, far = { lat: start.lat + 0.1, lng: start.lng };
  const { variant } = page.checkProposal(plan, 2, { items: [{ start_time: '12:00', minutes: 60, title: `Lunch in ${town}`, kind: 'meal', place_name: 'Soba Ya', ...far }], travel: [{ from: town, to: `Lunch in ${town}`, mode: 'walk', minutes: 10 }, { from: 'Nowhere at all', to: town, mode: 'walk', minutes: 5 }] }, false, null);
  assert.deepEqual([variant.travel[0].from_pt, variant.travel[0].to_pt], [{ lat: start.lat, lng: start.lng }, far]);
  assert.equal(variant.travel[1].from_pt, null, 'an unknown name gets no point');
});

test('a day goes back to the model in the short form, with every booking and cost, and reads the same again', async () => {
  const { page, plan } = await open('jp');
  const ref = page.placeRefs(plan), saved = ref.places.find((x: any) => x.p.place_name === 'Sensō-ji'), station = { lat: 35.71, lng: 139.77 };
  const raw = { items: [{ start_time: '10:00', minutes: 90, title: 'Sensō-ji', kind: 'activity', place_id: ref.short(saved), cost: 5, currency: 'JPY' }],
    travel: [{ from: 'Ueno Station', to: 'Sensō-ji', mode: 'train', minutes: 20, depart: '09:30', arrive: '09:50', line: 'Ginza', cost: 180, currency: 'JPY', from_pt: station }], tips: 'Go early.' };
  const v = page.checkProposal(plan, 2, raw, false, null).variant;
  assert.deepEqual(JSON.parse(JSON.stringify(page.compactVariant(v, ref))), raw);
});

test('build days: a day is not offered what another day has or is given; what an earlier day left out is free again', async () => {
  const days = new Map<number, string>();
  const r: any = await open('jp', async (prompt) => {
    const plan = r.page.curPlan(), ref = r.page.placeRefs(plan), id = (name: string) => ref.short(ref.places.find((x: any) => x.p.place_name === name));
    if (prompt.startsWith('You outline')) return { text: JSON.stringify({ days: [{ day_no: 1, places: [id('Sensō-ji')] }, { day_no: 2, places: [id('Shibuya Sky')] }], unfit: [] }) };
    const n = Number(/You plan day (\d+)/.exec(prompt)![1]); days.set(n, prompt);
    return { text: JSON.stringify({ items: [n === 1 ? { start_time: '11:00', minutes: 60, title: 'Sensō-ji', place_id: id('Sensō-ji') } : { start_time: '11:00', minutes: 60, title: 'Coffee', kind: 'meal' }] }) };
  });
  assert.ok(r.sc.places.some((p: any) => p.name === 'Shibuya Sky'));
  await r.page.buildDays();
  const offered = (n: number) => lineOf(days.get(n)!, 'Saved places nearby: ').map((p: any) => p.name);
  assert.ok(offered(1).includes('Sensō-ji') && !offered(1).includes('Shibuya Sky'), 'day 2 gets that one');
  assert.ok(!offered(2).includes('Sensō-ji') && offered(2).includes('Shibuya Sky'));
  assert.deepEqual(lineOf(days.get(2)!, 'Day: ').places_used_on_other_days, { 'Sensō-ji': 1 }, 'but it knows by name what was done');
  assert.ok(offered(3).includes('Shibuya Sky'), 'day 2 left it out');
  assert.ok(!days.get(2)!.includes('"summary"'), 'nobody reads the summary here');
});

test('a day: with a wish every place is offered; a skipped category only when somebody marked the place', async () => {
  const { page, plan } = await open('ib');
  const ref = page.placeRefs(plan), hike = ref.places.find((x: any) => x.p.place_name === 'Cruz Alta');
  const hidden = (verdict: string | null) => { for (const id of hike.pinIds) { if (verdict) plan.wish[id] = verdict; else delete plan.wish[id]; } return page.notForDay(plan, 2, null, null).has(ref.short(hike)); };
  assert.deepEqual([hidden(null), hidden('nice'), hidden('must')], [true, false, false]);
  hidden(null);
  const prompts: string[] = [], day = { items: [{ start_time: '11:00', minutes: 60, title: 'Coffee', kind: 'meal' }] };
  const r = await open('ib', async (p) => { prompts.push(p); return { text: JSON.stringify(day) }; });
  for (const id of r.page.tripPlaces(r.plan).find((x: any) => x.p.place_name === 'Cruz Alta').pinIds) delete r.plan.wish[id];
  const names = (p: string) => lineOf(p, 'Saved places nearby: ').map((x: any) => x.name);
  await r.page.runDraft(r.plan, 2, { asks: [] });
  await r.page.runDraft(r.plan, 2, { asks: ['a short hike after all'] });
  assert.ok(!names(prompts[0]!).includes(hike.p.place_name) && names(prompts[1]!).includes(hike.p.place_name));
});

test('wishlist: a category they skip is decided without the model, unless there is a wish or somebody wants the place', async () => {
  const sc = TRIPS.find((t) => t.id === 'ib')!, prompts: string[] = [];
  const { page } = await setupTrip(sc, { sample: async (p) => { prompts.push(p); const b = lineOf(p, "The trip and this area's places: "); return { text: JSON.stringify({ summary: 's', places: b.places.map((x: any) => ({ id: x.id, verdict: 'must', why: 'w' })) }) }; }, backend: null, verdicts: false, stops: sc.gold });
  const plan = page.curPlan(), area = page.placeAreas(plan).find((a: any) => a.places.some((x: any) => x.p.category === 'hike')), hike = area.places.find((x: any) => x.p.category === 'hike');
  const r = await page.runVerdicts(plan, area, { asks: [] });
  assert.deepEqual([r.verdicts[hike.id].verdict, Object.keys(r.verdicts).length, r.problems], ['skip', area.places.length, []]);
  const sent = () => lineOf(prompts.at(-1)!, "The trip and this area's places: ").places.map((x: any) => x.name);
  assert.ok(sent().length > 0 && !sent().includes(hike.p.place_name));
  const alone = await page.runVerdicts(plan, { ...area, places: [hike] }, { asks: [] });
  assert.deepEqual([alone.verdicts[hike.id].verdict, prompts.length], ['skip', 1], 'nothing left to ask');
  assert.equal((await page.runVerdicts(plan, area, { asks: ['we do want to hike'] })).verdicts[hike.id].verdict, 'must');
  page.setPick(plan, hike.id, 'nice');
  await page.runVerdicts(plan, area, { asks: [] });
  assert.ok(sent().includes(hike.p.place_name));
});

test('route: a driving leg without minutes is an estimate for the map to time, by the way of travel the model named', async () => {
  const { page, plan } = await open('jp');
  const stop = (place_name: string, lat: number, lng: number, more = {}) => ({ place_name, lat, lng, nights: 2, ...more });
  const { options } = page.checkRoute(plan, { options: [{ stops: [stop('Hakone', 35.23, 139.1, { leg_mode: 'drive' }), stop('Kyoto', 35.01, 135.77, { leg_mode: 'transit', leg_minutes: 140 }), stop('Nara', 34.68, 135.8)], end_leg: { mode: 'drive' } }] }, false);
  const [hakone, kyoto, nara] = options[0].stops;
  assert.deepEqual([hakone.leg.mode, hakone.leg.est, hakone.leg.minutes > 60], ['drive', true, true], 'on a trip by train too');
  assert.deepEqual([kyoto.leg.minutes, nara.leg, options[0].endLeg.mode], [140, null, 'drive']);
});

// ---------- Reels ----------
const reader = (sheets: unknown[] = []) => { const asked: string[] = []; const state = { sampleLimits: { images: { maxCount: 4 } }, sample: async (p: string) => { asked.push(p); return { text: '{"places": []}' }; } };
  return { asked, state, page: loadSrc([...BASICS, 'base/rows.js', 'merge.js', ...ANSWER, 'reels/prompt.js', 'reels/read.js'], { ...IN_NZ, countryName: (c: string) => (c === 'JP' ? 'Japan' : c), ...CLAUDE, state, renderJob: () => {}, senderName: () => 'Sam', framesToSheets: () => sheets }) }; };

test('a reel without text or images is not sent to the model', async () => {
  const read = async (reel: any, sheets: unknown[] = []) => { const { page, asked } = reader(sheets), job: any = { stats: {} }; const raw = await page.readReel(reel, job, (t: string, x?: string) => page.askClaude(reel, [], job, t, x)); return { asked: asked.length, raw }; };
  const none = await read({ caption: ' 😍👇 ', note: null });
  assert.deepEqual([none.asked, none.raw.unplaced], [0, true]);
  assert.ok((await read({ caption: '京都' })).asked > 0);
  assert.ok((await read({ caption: '' }, ['sheet'])).asked > 0);
});

test('fewer places than 📍 lines is only asked again when a line is left over', async () => {
  const { page } = reader();
  const place = (place_name: string, region = '', more = {}) => ({ place_name, region, country: 'JP', lat: 35, lng: 135, source: 'tag', quote: place_name, ...more });
  const asks = async (caption: string, places: any[]) => { let n = 0; await page.readReel({ id: 'r', caption }, { stats: {} }, async () => { n++; return n === 1 ? { places } : { places: [] }; }); return n; };
  assert.equal(await asks('📍 Fushimi Inari Taisha\n📍 Kyoto, Japan', [place('Fushimi Inari Taisha', 'Kyoto')]), 1, 'the second line only says where it is');
  assert.equal(await asks('📍 Senso-ji\n📍 浅草寺', [place('Sensō-ji', 'Tokyo', { search: '浅草寺' })]), 1, 'one temple, two scripts');
  assert.equal(await asks('📍 Fushimi Inari Taisha\n📍 Nara Park', [place('Fushimi Inari Taisha', 'Kyoto')]), 2);
  assert.equal(await asks('📍 Fushimi Inari Taisha\n📍 Kinkaku-ji, Kyoto', [place('Fushimi Inari Taisha', 'Kyoto')]), 2, 'in the same town, but another place');
  assert.equal(await asks('📍 Queenstown\n📍 Skyline Queenstown', [place('Queenstown', 'Otago')]), 2, 'one place answers for one line');
  assert.equal(await asks('📍 Nara Park, go early\n📍 Nara', [place('Nara Park', 'Nara')]), 1);
  assert.equal(await asks('3 temples in Kyoto\n📍 Fushimi Inari Taisha', [place('Fushimi Inari Taisha', 'Kyoto')]), 2, 'the number still counts');
});

test('build days: closing days are named once, in the outline, and the map holds every day to them', async () => {
  const days = new Map<number, string>();
  const r: any = await open('jp', async (prompt) => {
    const plan = r.page.curPlan(), ref = r.page.placeRefs(plan), id = (name: string) => ref.short(ref.places.find((x: any) => x.p.place_name === name));
    // The outline contradicts itself: the museum on a Tuesday (day 2), when it is closed.
    if (prompt.startsWith('You outline')) return { text: JSON.stringify({ days: [{ day_no: 2, places: [id('Ghibli Museum')] }], closed: [{ id: id('Ghibli Museum'), weekdays: ['Tuesday'] }, { id: id('Shibuya Sky'), weekdays: ['tue', 'Wednesdays'] }, { id: 'nonsense', weekdays: 'x' }], unfit: [] }) };
    const n = Number(/You plan day (\d+)/.exec(prompt)![1]); if (!days.has(n)) days.set(n, prompt);
    return { text: JSON.stringify({ items: [{ start_time: '11:00', minutes: 60, title: 'Coffee', kind: 'meal' }] }) };
  });
  await r.page.buildDays();
  const offered = (n: number) => lineOf(days.get(n)!, 'Saved places nearby: ').map((p: any) => p.name);
  assert.equal(lineOf(days.get(2)!, 'Day: ').weekday, 'Tuesday');
  assert.ok(!offered(2).includes('Ghibli Museum') && !offered(2).includes('Shibuya Sky'), 'shut that day, so not offered');
  assert.ok(!offered(3).includes('Shibuya Sky') && offered(1).includes('Shibuya Sky'), 'left out by the outline, but open: offered');
  const given = (n: number) => /"places":(\[.*?\]),"other_days"/.exec(days.get(n)!)![1]!;
  assert.ok(!given(2).includes('Ghibli Museum') && [1, 3].some((n) => given(n).includes('Ghibli Museum')), 'a must goes to a day it is open');
});
