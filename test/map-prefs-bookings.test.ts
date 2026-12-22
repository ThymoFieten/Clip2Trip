import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addPlace, saveDay, saveTrip } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage } from './helpers/map-page.js';

// The Plan tab's preferences screen and bookings checklist (artifact/map.html "Preferences", "Bookings checklist"):
// no Claude, one trip write for the preferences, one day write per ticked booking.
async function setup(transport = 'public', phase = 'prefs') {
  const s = await memStore();
  const u = await s.addUser('Sam', 'sam', '1');
  const pin = await addPlace(s, u.id, 'Ha Long Bay', 20.9, 107.1, { country: 'VN', category: 'viewpoint', confidence: 0.9 });
  const trip = await saveTrip(s, { name: 'VN', countries: ['VN'], members: ['Sam'], start_date: '2027-03-01', end_date: '2027-03-05', transport, phase, prefs: { pace: 'relaxed', custom: 'kept' } });
  const tripId = trip.id as string;
  await saveDay(s, {
    trip_id: tripId, day_no: 1,
    travel: [{ from: 'Hanoi', to: 'Ha Long', mode: 'bus', minutes: 180, cost: 15, currency: 'USD', book_ahead: true }],
    items: [{ start_time: '14:00', minutes: 240, title: 'Bay cruise', cost: 60, currency: 'USD', book_ahead: true }, { start_time: '19:00', minutes: 60, title: 'Dinner', kind: 'meal', cost: 10, currency: 'USD' }],
  });
  await saveDay(s, { trip_id: tripId, day_no: 3, travel: [{ from: 'Hanoi', to: 'Da Nang', mode: 'flight', minutes: 80, depart: '09:00', arrive: '10:20', cost: 50, currency: 'USD', book_ahead: true }], items: [] });
  const page = await seededPage(s, tripId);
  page.state.pins = [pin];
  page.state.users = [{ id: u.id, name: 'Sam' }];
  return { s, tripId, ...page };
}

test('preferences: defaults follow the transport and the country; saved values win', async () => {
  const { state, page } = await setup();
  const t = state.plan.trip;
  const d = page.prefDefaults(t);
  assert.deepEqual([d.pace, d.wake, d.travel_max_min, d.rest_every_days, d.currency, d.drive_normal_min], ['medium', '07:30', 300, 6, 'VND', undefined], 'no driving limits on public transport');
  const car = page.prefDefaults({ ...t, transport: 'campervan', countries: ['NZ'] });
  assert.deepEqual([car.drive_normal_min, car.drive_max_min, car.sleep, car.currency], [180, 300, 'campsites', 'NZD']);
  assert.equal(page.currencyOf('nl'), 'EUR');
  assert.equal(page.prefsShown(t).pace, 'relaxed');
});

test('preferences: checked, saved in one trip write, phase moves on', async () => {
  const { state, page, tripId } = await setup();
  const plan = state.plan;
  const bad = async (p: any, re: RegExp) => assert.rejects(page.savePrefs(plan, { pace: 'medium', ...p }), (e: any) => re.test(e.message));
  await bad({ pace: 'fast' }, /Pick a pace/);
  await bad({ wake: '7am' }, /HH:MM/);
  await bad({ drive_normal_min: 240, drive_max_min: 120 }, /can't be shorter/);
  await bad({ rest_every_days: 1 }, /between 2 and 30/);
  await bad({ currency: 'dollars' }, /three-letter/);
  await page.savePrefs(plan, { pace: 'packed', wake: '06:30', travel_max_min: 240, rest_every_days: '', budget_pp: '400', currency: 'usd', sleep: ' hostels ', skip_categories: ['stay', 'nope', 'stay'] });
  const doc = (await state.db.doc('trips/' + tripId).get()).data();
  assert.deepEqual(doc.prefs, { pace: 'packed', custom: 'kept', wake: '06:30', travel_max_min: 240, budget_pp: 400, currency: 'USD', sleep: 'hostels', skip_categories: ['stay'] });
  assert.equal(doc.phase, 'wishlist', 'a place is still undecided');
  assert.deepEqual(plan.trip.prefs, doc.prefs);
  // Later edits never move the phase back.
  await page.setPhase(plan, 'days');
  await page.savePrefs(plan, { pace: 'medium', skip_categories: [] });
  const doc2 = (await state.db.doc('trips/' + tripId).get()).data();
  assert.deepEqual([doc2.phase, doc2.prefs.pace, doc2.prefs.skip_categories], ['days', 'medium', undefined]);
});

test('bookings: book-ahead rows in booking order, ticked off in the day doc', async () => {
  const { state, page, tripId } = await setup();
  const plan = state.plan;
  let rows = page.bookingRows(plan);
  assert.deepEqual(page.bookOrder(rows).map((r: any) => r.title), ['flight: Hanoi → Da Nang 09:00', 'bus: Hanoi → Ha Long', 'Bay cruise'], 'flights first, then transport, then tickets');
  const cruise = rows.find((r: any) => r.title === 'Bay cruise');
  await page.setBooked(plan, cruise, true);
  const day = (await state.db.doc(`trips/${tripId}/days/d1`).get()).data();
  assert.equal(day.variants[0].items[0].booked, true);
  assert.equal(day.rev, 2);
  rows = page.bookingRows(plan);
  assert.deepEqual(page.bookOrder(rows).map((r: any) => [r.title, r.booked]).at(-1), ['Bay cruise', true], 'booked rows go last');
  for (const r of rows.filter((x: any) => x.book && !x.booked)) await page.setBooked(plan, r, true);
  assert.ok(page.bookingRows(plan).every((r: any) => !r.book || r.booked));
  await page.setBooked(plan, page.bookingRows(plan).find((r: any) => r.title === 'Bay cruise'), false);
  assert.equal((await state.db.doc(`trips/${tripId}/days/d1`).get()).data().variants[0].items[0].booked, undefined);
  // A row from an older view whose item changed is refused, not written to the wrong item.
  await assert.rejects(page.setBooked(plan, { ...cruise, raw: 'Something else' }, true), (e: any) => /changed meanwhile/.test(e.message));
  await page.setPhase(plan, 'done');
  assert.equal((await state.db.doc('trips/' + tripId).get()).data().phase, 'done');
});
