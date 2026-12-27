import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import type { Page } from 'playwright-core';
import { saveChanges } from '../../lib/local/map-api.js';
import { btn, clicks, menu, noErrors, openPlace, panel, see, toast, worldWith } from './steps.js';
import type { World } from './world.js';

// What the map can't be sure of, it says: a name that is only in the video, and a ride that is in no timetable.
let w: World, desk: Page;
const test = clicks('facts', () => w);
const shot = async (p: Page, name: string) => { if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` }); };
before(async () => {
  w = await worldWith('trip');
  await w.store(async (s) => {
    const [robin] = await s.query(`select id from users where name = 'Robin'`);
    const reel = (await s.insertReel({ mid: 'seed:Screen1', kind: 'ig_reel', status: 'new', user_id: robin!.id as string, sender_id: 'telegram:7', permalink: 'https://www.instagram.com/reel/Screen1/', caption: 'Best walk of the trip' }))!;
    await saveChanges(s, [{ type: 'place_reel', reel_id: reel.id, status: 'placed', error: null, pins: [{ id: randomUUID(), place_name: 'New Chums Beach', category: 'beach', country: 'NZ', lat: -36.7, lng: 175.63, confidence: 0.9, geo_source: 'osm', precision: 'exact', evidence: 'on_screen', evidence_quote: 'NEW CHUMS BEACH', blurb: 'White sand', time_needed: '2 h' }] }]);
  });
  desk = await w.open();
});
after(() => w?.close());

test('a name only read from the video: the card asks, and "Looks right" settles it', async () => {
  await openPlace(desk, 'New Chums Beach');
  await see(desk, 'Is this the place in the video?');
  await see(desk, /“NEW CHUMS BEACH” in the pictures/);
  await shot(desk, 'check-name');
  if (process.env.E2E_SHOTS) for (const o of [{ dark: true }, { phone: true, host: 'up' as const }]) {
    const p = await w.open(o);
    await openPlace(p, 'New Chums Beach');
    await shot(p, `check-name-${o.phone ? 'phone' : 'dark'}`);
    await p.close();
  }
  await btn(desk, 'Looks right').click();
  await toast(desk, 'Marked as right.');
  await panel(desk).getByText('Is this the place in the video?').waitFor({ state: 'detached' });
  await openPlace(desk, 'Cathedral Cove');
  assert.equal(await panel(desk).getByText('Is this the place in the video?').count(), 0, 'its name is in the caption');
});

test('rides on a day: by the timetable, by the usual one, or an estimate', async () => {
  await menu(desk, '#scopeBtn', 'Coast trip');
  await desk.locator('#planBtn').click();
  await desk.evaluate(`(async () => {
    const at = { lat: -36.84, lng: 175.8 }, ride = (o) => ({ from: "Hahei", from_pt: at, to_pt: { lat: -36.85, lng: 174.76 }, booked: false, ...o });
    const v = checkProposal(curPlan(), 3, { items: [{ start_time: "12:30", minutes: 60, title: "Lunch at the harbour", kind: "meal" }], travel: [
      ride({ to: "Thames", mode: "bus", minutes: 95, depart: "08:10", arrive: "09:45", line: "Bus 12" }),
      ride({ to: "Auckland", mode: "ferry", minutes: 110, depart: "10:20", arrive: "12:10" }),
      ride({ to: "Wellington", mode: "flight", minutes: 70, depart: "15:00", arrive: "16:10" }),
    ] }, false, null).variant;
    // What the model writes never counts as looked up: only the map says so.
    Object.assign(v.travel[0], { est: false, timetable: "exact" }); Object.assign(v.travel[1], { est: false, timetable: "sample" });
    await writeDay(curPlan(), 3, (days) => days.push(v));
  })()`);
  await desk.evaluate('openPlanDay(3)');
  await see(desk, /Bus 12.*by the timetable/);
  await see(desk, /usual timetable: check your date/);
  await see(desk, /~1 h 10.*estimate: check the flight/);
  await shot(desk, 'rides');
  if (process.env.E2E_SHOTS) for (const o of [{ dark: true }, { phone: true, host: 'up' as const }]) {
    const p = await w.open(o);
    await menu(p, '#scopeBtn', 'Coast trip');
    await p.locator('#planBtn').click();
    await p.evaluate('openPlanDay(3)');
    await see(p, /Bus 12/);
    await shot(p, `rides-${o.phone ? 'phone' : 'dark'}`);
    await p.close();
  }
});

test('no script errors on the way', async () => noErrors(w));
