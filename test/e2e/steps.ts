import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { test as nodeTest } from 'node:test';
import type { Page } from 'playwright-core';
import { saveChanges } from '../../lib/local/map-api.js';
import { useOf } from '../../lib/local/shared-store.js';
import { docStore } from '../../lib/web/docs.js';
import { loadPage } from '../helpers/map-page.js';
import { fixtureTrips, saveDay, saveStops, saveTrip } from '../helpers/plan-fixture.js';
import { startWorld, type World } from './world.js';

// What the click-through files share: finding things on the page, and a map that already has places and a trip.
// Each file runs on a world of its own (world.ts), so they can run side by side and one failure stays in its file.
// Within a file, each test goes on where the last one stopped.
export const ROBIN = 7, KIM = 8, SAM = 9;

// The world moves to a temp folder, so a relative E2E_SHOTS is made absolute first.
if (process.env.E2E_SHOTS) process.env.E2E_SHOTS = resolve(process.env.E2E_SHOTS);

/** `test` for one file: a failure shows what was on every open screen (and, with E2E_SHOTS=<folder>, keeps screenshots). */
export const clicks = (file: string, world: () => World) => (name: string, fn: () => Promise<void>) => nodeTest(name, async () => {
  try { await fn(); } catch (e) {
    for (const [i, p] of (world()?.pages ?? []).entries()) if (!p.isClosed()) {
      const who = `${file}-${i + 1}-${p.viewportSize()!.width < 500 ? 'phone' : 'computer'}`;
      try {
        console.error(`--- ${who}: ${await p.locator('body').innerText()}\nerrors: ${(p as any).errors}`);
        if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/failed-${who}.png` });
      } catch (x) { console.error(`--- ${who}: ${x}`); } // the test's own error is the one to report
    }
    throw e;
  }
});
/** The last test of a file: none of its pages had a script error, on any screen. */
export const noErrors = (w: World) => assert.deepEqual(w.pages.map((p) => (p as any).errors).flat(), []);

/**
 * A running copy with Robin and Kim in it. `places`: they saved two beaches in New Zealand (Cathedral Cove both, Hot Water
 * Beach moved by hand, to another area) and a shrine in Japan. `trip`: and planned Coast trip, 1-3 Feb, with day 3 still open
 * or with `day3` on it.
 */
export async function worldWith(what: 'people' | 'places' | 'trip', day3?: string): Promise<World> {
  const w = await startWorld();
  try {
    await w.store(async (s) => {
      const id: Record<string, string> = {};
      for (const [name, tg] of [['Robin', ROBIN], ['Kim', KIM]] as const) {
        id[name] = (await s.addUser(name, `${name}.ig`, String(tg))).id;
        await s.linkSender(`telegram:${tg}`, id[name], `user${tg}`);
      }
      if (what === 'people') return;
      const pins: Record<string, string> = {};
      const reel = async (who: string, code: string, ...places: { place_name: string; [k: string]: unknown }[]) => {
        const r = (await s.insertReel({ mid: `seed:${code}`, kind: 'ig_reel', status: 'new', user_id: id[who]!, sender_id: `telegram:${who === 'Kim' ? KIM : ROBIN}`, permalink: `https://www.instagram.com/reel/${code}/`, caption: places.map((p) => p.place_name).join(' and ') }))!;
        const list = places.map((p) => ({ id: (pins[p.place_name] = randomUUID()), category: 'beach', country: 'NZ', confidence: 0.9, geo_source: 'osm', precision: 'exact', evidence: 'caption', evidence_quote: p.place_name, blurb: `About ${p.place_name}`, time_needed: '2 h', ...p }));
        await saveChanges(s, [{ type: 'place_reel', reel_id: r.id, status: 'placed', error: null, pins: list }]);
      };
      const cove = { place_name: 'Cathedral Cove', lat: -36.8277, lng: 175.7903 };
      await reel('Robin', 'TwoBeaches1', cove, { place_name: 'Hot Water Beach', lat: -36.9, lng: 174.9, manual: true, geo_source: 'manual', blurb: 'Bring a spade' });
      await reel('Kim', 'CoveAtDawn1', cove);
      await reel('Kim', 'KyotoGates1', { place_name: 'Fushimi Inari Taisha', lat: 34.9671, lng: 135.7727, country: 'JP', category: 'viewpoint' });
      if (what === 'places') return;

      const auckland = { name: 'Auckland', lat: -36.8509, lng: 174.7645, country: 'NZ' };
      const trip = (await saveTrip(s, { name: 'Coast trip', countries: ['NZ'], members: ['Robin', 'Kim'], start_date: '2027-02-01', end_date: '2027-02-03', start_place: auckland, end_place: auckland, transport: 'car', phase: 'days' })).id as string;
      const stop = (await saveStops(s, trip, [{ place_name: 'Hahei', lat: -36.8413, lng: 175.8037, country: 'NZ', nights: 2 }])).stops[0].id;
      await saveDay(s, { trip_id: trip, day_no: 1, status: 'accepted', stop_id: stop, tips: 'Bring water',
        items: [{ start_time: '11:00', minutes: 120, title: 'Walk to the cove', pin_id: pins['Cathedral Cove'], place_name: 'Cathedral Cove', lat: cove.lat, lng: cove.lng, book_ahead: true, book_note: 'Book the shuttle' }],
        travel: [{ from: 'Auckland', to: 'Hahei', mode: 'drive', minutes: 150, est: true, from_pt: { lat: -36.85, lng: 174.76 }, to_pt: { lat: -36.84, lng: 175.8 } }] });
      await saveDay(s, { trip_id: trip, day_no: 2, status: 'accepted', stop_id: stop, items: [{ start_time: '10:00', minutes: 120, title: 'Hot Water Beach', pin_id: pins['Hot Water Beach'], place_name: 'Hot Water Beach', lat: -36.9, lng: 174.9 }] });
      if (day3) await saveDay(s, { trip_id: trip, day_no: 3, status: 'accepted', items: [{ title: day3 }] });
      // In the page's storage the way the page itself writes a whole plan.
      const { page } = loadPage(s, trip), t = fixtureTrips(s)[0]!;
      const docs = page.planToDocs(t.meta, page.normPlan({ trip: t.trip, stops: t.stops, days: t.days }), { [pins['Cathedral Cove']!]: 'must', [pins['Hot Water Beach']!]: 'nice' });
      await docStore(useOf(s), () => '').write({ ops: [{ path: `trips/${trip}`, data: docs.trip }, ...docs.days.map((d: any) => ({ path: page.dayPath(trip, d.day_no), data: d }))] });
    });
    return w;
  } catch (e) { await w.close().catch(() => {}); throw e; }
}

/** A computer has the map open and has copied its pins to the page's storage, which is all a phone can read. */
export async function openAndCopy(w: World): Promise<Page> {
  const desk = await w.open();
  for (let i = 0; i < 100 && !(await w.store((s) => s.listKv('doc:map/pins'))).length; i++) await desk.waitForTimeout(100); // 3 s after a load
  assert.ok((await w.store((s) => s.listKv('doc:map/pins'))).length, 'the pins are copied');
  return desk;
}

/** The page (as in claude.ai) has copied the street map around all pins to its storage. */
export async function mapCopied(p: Page): Promise<void> {
  const copied = () => p.evaluate(`(async () => {
    const s = state.mode === "sql" && !mapCopying ? await state.db.doc("map/tiles").get() : null;
    return !!s && s.exists && copyTiles(state.pins).every((k) => k in s.data().sizes);
  })()`);
  for (let i = 0; i < 90 && !(await copied()); i++) await p.waitForTimeout(1000);
  assert.ok(await copied());
}

export const btn = (p: Page, name: string | RegExp, root = '#panel') => p.locator(root).getByRole('button', { name, exact: typeof name === 'string' }).first();
export const panel = (p: Page) => p.locator('#panel');
export const see = (p: Page, text: string | RegExp) => panel(p).getByText(text).first().waitFor();
export const toast = (p: Page, text: string | RegExp) => p.locator('.toast').getByText(text).first().waitFor();
export const menu = async (p: Page, opener: string, item: string | RegExp) => { await p.locator(opener).click(); await p.locator('#pop').getByText(item).first().click(); };
export async function openPlace(p: Page, name: string) {
  await p.locator('#searchInput').fill(name);
  await p.locator('#searchInput').press('Enter');
  await panel(p).getByRole('heading', { name }).waitFor();
}
/** Nothing sticks out sideways, and every button you can see is on the screen. */
export async function fits(p: Page, where: string) {
  const bad = await p.evaluate(() => {
    const out = document.documentElement.scrollWidth > innerWidth + 1 ? ['the page scrolls sideways'] : [];
    const box = document.querySelector('#panel')!;
    if (!(box as HTMLElement).hidden && box.scrollWidth > box.clientWidth + 1) out.push('the panel scrolls sideways');
    for (const b of document.querySelectorAll('button, input, select, a[href]')) {
      const r = b.getBoundingClientRect();
      if (r.width && !b.closest('.strip, .maplibregl-map, .sr') && (r.left < -1 || r.right > innerWidth + 1)) out.push(`${b.id || b.textContent || b.getAttribute('aria-label')} is off screen`);
    }
    return out;
  });
  assert.deepEqual(bad, [], where);
}
export const pin = (place_name: string, lat: number, lng: number, o: object = {}) =>
  ({ place_name, search: place_name, country: 'NZ', lat, lng, category: 'beach', precision: 'exact', source: 'tag', quote: place_name, blurb: `About ${place_name}`, time_needed: '2 h', ...o });
