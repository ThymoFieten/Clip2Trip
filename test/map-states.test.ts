import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPlace, saveDay, saveStops, saveTrip, saveWish } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage } from './helpers/map-page.js';

// The planner's states (artifact/map.html "Planner states", step 7 of docs/planner-app-todo.md): Undo for 10 s,
// a day or route changed on another device, Claude's usage limit and a declined Claude, days a route change or real
// travel times moved (re-check), planning by hand, and the summaries for friends and for a phone without the computer.
async function setup() {
  const s = await memStore();
  const sam = await s.addUser('Sam', 'sam', '1');
  const pin = (name: string, lat: number, lng: number, category: string) => addPlace(s, sam.id, name, lat, lng, { category });
  const cove = await pin('Cathedral Cove', -36.828, 175.79, 'beach');
  const hot = await pin('Hot Water Beach', -36.887, 175.822, 'beach');
  const trip = await saveTrip(s, {
    name: 'NZ', countries: ['NZ'], members: ['Sam'], start_date: '2026-11-01', end_date: '2026-11-04', transport: 'campervan',
    start_place: { name: 'Auckland', lat: -36.85, lng: 174.76, country: 'NZ' }, end_place: { name: 'Rotorua', lat: -38.14, lng: 176.25, country: 'NZ' },
    prefs: { pace: 'relaxed', wake: '08:00', drive_normal_min: 180, drive_max_min: 240 },
  });
  const tripId = trip.id as string;
  await saveStops(s, tripId, [{ place_name: 'Hahei', lat: -36.84, lng: 175.8, nights: 2 }, { place_name: 'Rotorua', lat: -38.14, lng: 176.25, nights: 1 }]);
  await saveWish(s, tripId, [{ pin_id: hot.id, verdict: 'must' }]);
  await saveDay(s, { trip_id: tripId, day_no: 1, items: [{ start_time: '14:00', minutes: 120, title: 'Cathedral Cove walk', pin_id: cove.id }] });
  const r = await seededPage(s, tripId);
  r.state.pins = [cove, hot];
  r.state.users = [{ id: sam.id, name: 'Sam' }];
  r.state.planUi = { view: 'days', day: 2, branch: {} };
  const doc = async (n: number) => (await r.state.db.doc(r.page.dayPath(tripId, n)).get()).data();
  return { s, tripId, cove, hot, doc, ...r };
}
// claude.ai's storage: no transactions, reads and writes take a moment, and `acquire` lends a document for a while.
function slowDb(docs: Map<string, any>, lent: Map<string, { holder: string; until: number }>) {
  const wait = () => new Promise((r) => setTimeout(r, 5 + Math.random() * 15));
  const doc = (path: string) => Object.freeze({
    get: async () => { const v = structuredClone(docs.get(path)); await wait(); return { exists: v !== undefined, data: () => v, metadata: { fromCache: false } }; },
    set: async (v: any) => { const x = structuredClone(v); await wait(); docs.set(path, x); },
    delete: async () => { await wait(); docs.delete(path); },
    acquire: async ({ holder }: any) => {
      await wait();
      const now = Date.now(), l = lent.get(path);
      if (l && l.holder !== holder && l.until > now) return { acquired: false };
      lent.set(path, { holder, until: now + 60 }); // shorter than the real 4 s, to keep the test quick
      return { acquired: true };
    },
  });
  return { doc, collection: (c: string) => ({ get: async () => ({ docs: [...docs].filter(([p]) => p.startsWith(c + '/') && !p.slice(c.length + 1).includes('/')).map(([, v]) => ({ data: () => v })) }) }) };
}

test('claude.ai storage: two devices saving the same trip at the same moment both keep their change', async () => {
  const a = await setup();
  const b = await seededPage(a.s, a.tripId);
  const docs = new Map<string, any>(a.state.db.dump()), lent = new Map();
  a.state.db = slowDb(docs, lent); b.state.db = slowDb(docs, lent);
  await Promise.all([a.page.patchTrip(a.tripId, (t: any) => { t.x = 1; }), b.page.patchTrip(a.tripId, (t: any) => { t.y = 2; }), a.page.patchTrip(a.tripId, (t: any) => { t.z = 3; })]);
  const t = docs.get('trips/' + a.tripId);
  assert.deepEqual([t.x, t.y, t.z], [1, 2, 3]);
  assert.ok(lent.has('locks/' + a.tripId), 'a document of its own: borrowing must not create an empty trip or day');
});

const answer = { summary: 'Pools', items: [{ start_time: '10:00', minutes: 120, title: 'Dig a pool' }], travel: [], tips: '' };

test('undo: an accepted day goes back as it was, but never over a change made on another device', async () => {
  const { tripId, state, page, doc } = await setup();
  state.sample = async () => ({ text: JSON.stringify(answer) });
  await page.draftDay(2, null);
  const r = await page.acceptDraft();
  assert.deepEqual(r.before, [], 'day 2 did not exist');
  assert.equal((await doc(2)).variants[0].items[0].title, 'Dig a pool');
  await page.restoreDay(page.curPlan(), 2, r.before);
  assert.equal(await doc(2), undefined, 'undo removes a day that was new');
  assert.ok(!page.curPlan().days.some((d: any) => d.day_no === 2));
  // Accept again, then another device saves: the undo is refused and their day stays.
  await page.draftDay(2, null);
  const r2 = await page.acceptDraft(true);
  await state.db.doc(page.dayPath(tripId, 2)).set({ ...(await doc(2)), rev: 7 });
  await assert.rejects(page.restoreDay(page.curPlan(), 2, r2.before), (e: any) => e.conflict && /can't be undone/.test(e.message));
  assert.equal((await doc(2)).rev, 7);
});

test('other device: Accept on a changed day asks; "Keep mine" saves over the latest', async () => {
  const { tripId, state, page, doc } = await setup();
  state.sample = async () => ({ text: JSON.stringify(answer) });
  state.planUi.day = 1;
  await page.draftDay(1, null);
  const d1 = await doc(1);
  await state.db.doc(page.dayPath(tripId, 1)).set({ ...d1, rev: d1.rev + 1, variants: [{ ...d1.variants[0], status: 'draft', items: [...d1.variants[0].items, { id: 'k', title: 'Kayak', seq: 1 }] }] });
  assert.equal(await page.acceptDraft(), null);
  assert.deepEqual(state.planUi.draft.conflict, ['Added there: Kayak.']);
  const r = await page.acceptDraft(); // Keep mine
  assert.ok(r, 'saved over the latest version');
  assert.deepEqual([(await doc(1)).rev, (await doc(1)).variants[0].items.map((i: any) => i.title)], [d1.rev + 2, ['Dig a pool']]);
  assert.deepEqual(page.dayChanges({ items: [{ title: 'A' }], status: 'draft' }, { items: [{ title: 'B' }], status: 'locked' }), ['Added there: B.', 'Taken out there: A.', 'It was locked there.']);
  assert.deepEqual(page.dayChanges({ items: [], status: 'draft' }, null), ['The day was cleared there.']);
});

test('Claude limit: no retry; what Claude finished stays as a draft to finish by hand. Declined: Claude stays off', async () => {
  const { state, page } = await setup();
  let calls = 0;
  state.sample = async () => { calls++; throw { code: 'rate_limited', message: 'limit', text: JSON.stringify(answer) }; };
  await page.draftDay(2, null);
  assert.equal(calls, 1, 'no retry loop');
  assert.deepEqual([state.planUi.draft.status, state.planUi.draft.limited, state.planUi.draft.result.variant.items[0].title], ['ready', true, 'Dig a pool']);
  state.sample = async () => { throw { code: 'rate_limited', message: 'limit', text: '{"items":[{"tit' }; };
  await page.draftDay(2, null);
  assert.deepEqual([state.planUi.draft.status, state.planUi.draft.error.code], ['error', 'rate_limited']);
  assert.equal(state.claudeOff, undefined);
  state.sample = async () => { throw { code: 'not_granted', message: 'declined' }; };
  await page.draftDay(2, null);
  assert.equal(state.claudeOff, 'not_granted');
});

test('planning by hand: saved places link, times keep the order, an older locked day still takes items; taking out can be undone', async () => {
  const { hot, state, page, doc } = await setup();
  const plan = state.plan;
  await assert.rejects(page.addItemByHand(plan, 2, { title: ' ' }), (e: any) => /Name the item/.test(e.message));
  await assert.rejects(page.addItemByHand(plan, 2, { title: 'X', time: '9am' }), (e: any) => /HH:MM/.test(e.message));
  await page.addItemByHand(plan, 2, { title: 'Lunch in Hahei', time: '12:30', minutes: '60' });
  await page.addItemByHand(plan, 2, { title: 'hot water beach', time: '09:00', minutes: 120 });
  await page.addItemByHand(plan, 2, { title: 'Sunset', time: '', minutes: '' });
  const d2 = await doc(2), v = d2.variants[0];
  assert.deepEqual(v.items.map((i: any) => [i.title, i.start_time, i.source]), [['Hot Water Beach', '09:00', 'reel'], ['Lunch in Hahei', '12:30', 'manual'], ['Sunset', null, 'manual']]);
  assert.equal(v.items[0].pin_id, hot.id);
  assert.equal(v.stop_id, plan.stops[0].id, 'a new day sleeps where the route says');
  const shown = page.curPlan().days.find((d: any) => d.day_no === 2);
  const before = await page.removeItem(page.curPlan(), shown, 1);
  assert.deepEqual((await doc(2)).variants[0].items.map((i: any) => i.title), ['Hot Water Beach', 'Sunset']);
  await page.restoreDay(page.curPlan(), 2, before);
  assert.deepEqual((await doc(2)).variants[0].items.map((i: any) => i.title), ['Hot Water Beach', 'Lunch in Hahei', 'Sunset'], 'undo puts it back');
  const ref = state.db.doc(page.dayPath(page.curPlan().trip.id, 2)), old = (await ref.get()).data(); // a day locked before the lock went away
  await ref.set({ ...old, rev: old.rev + 1, variants: old.variants.map((x: any) => ({ ...x, status: 'locked' })) });
  await page.loadPlan();
  await page.addItemByHand(page.curPlan(), 2, { title: 'More' });
  assert.equal((await doc(2)).variants[0].items.length, 4);
});

test('route change: moved days keep their plan and stop and get re-check; undo; follow the route or keep it; other device', async () => {
  const { tripId, state, page, doc } = await setup();
  let plan = state.plan;
  const [hahei, rotorua] = plan.stops;
  await page.addItemByHand(plan, 2, { title: 'Beach day', time: '10:00', minutes: 120 });
  await page.addItemByHand(plan, 3, { title: 'Drive south', time: '09:00', minutes: 60 });
  page.stepNights(plan, 0, -1); // Hahei 2 → 1 night
  const warn = page.routeWarnings(plan, page.boardStops(plan), null);
  assert.ok(warn.some((w: string) => /Planned days 2, 3 no longer fit the route/.test(w)), 'the board warns before saving');
  const r = await page.saveRoute(plan);
  assert.deepEqual(r.impact.map((x: any) => x.day_no), [2, 3]);
  const d2 = (await doc(2)).variants[0], d3 = (await doc(3)).variants[0];
  assert.equal(d2.stop_id, hahei.id, 'a planned day keeps its stop until the planner picks');
  assert.match(d2.recheck, /day 2 sleeps at Rotorua instead of Hahei/);
  assert.equal(d3.stop_id, rotorua.id);
  assert.match(d3.recheck, /starts from Rotorua instead of Hahei/);
  // Undo: the route and both days as they were.
  await page.undoRoute(page.curPlan(), r.undo);
  plan = page.curPlan();
  assert.deepEqual(plan.stops.map((x: any) => x.nights), [2, 1]);
  assert.deepEqual([(await doc(2)).variants[0].recheck, (await doc(2)).variants[0].stop_id, (await doc(3)).variants[0].recheck], [undefined, hahei.id, undefined]);
  // Keep it as planned, or follow the route's stop (then redraft).
  page.stepNights(plan, 0, -1);
  await page.saveRoute(plan);
  await page.clearRecheck(page.curPlan(), 3);
  assert.equal((await doc(3)).variants[0].recheck, undefined);
  await page.unlockForRedraft(page.curPlan(), 3);
  assert.deepEqual([(await doc(3)).variants[0].recheck, (await doc(3)).variants[0].stop_id], [undefined, rotorua.id], 'night 3 has no stop on the shorter route: the day keeps its own');
  await page.unlockForRedraft(page.curPlan(), 2);
  assert.equal((await doc(2)).variants[0].stop_id, rotorua.id, 'following the route moves day 2 to its stop');
  // Another device changed the route while this one edited: refused, unless "Save mine over it".
  plan = page.curPlan();
  page.stepNights(plan, 1, 1);
  const t = (await state.db.doc('trips/' + tripId).get()).data();
  await state.db.doc('trips/' + tripId).set({ ...t, rev: t.rev + 1, stops: t.stops.map((x: any, i: number) => (i === 0 ? { ...x, nights: 3 } : x)) });
  await assert.rejects(page.saveRoute(plan), (e: any) => e.conflict && /changed on your other device/.test(e.message));
  await page.saveRoute(plan, true);
  assert.deepEqual((await state.db.doc('trips/' + tripId).get()).data().stops.map((x: any) => x.nights), [1, 2]);
});

test('wishlist: a save can be undone; friends get a short summary', async () => {
  const { cove, state, page } = await setup();
  const plan = state.plan;
  page.setPick(plan, cove.id, 'skip');
  const r = await page.savePicks(plan);
  assert.equal(page.curPlan().wish[cove.id], 'skip');
  await page.restoreTrip(page.curPlan(), r.undo.rev, r.undo.fields);
  assert.equal(page.curPlan().wish[cove.id], undefined);
  const p = page.curPlan();
  assert.deepEqual(page.friendChips(p, '2026-10-30'), ['Starts in 2 days']);
  assert.deepEqual(page.friendChips(p, '2026-11-02'), ['Today: day 2 · Hahei']);
  assert.deepEqual(page.friendChips(p, '2026-12-01'), []);
});
