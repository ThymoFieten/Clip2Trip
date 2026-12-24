import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { saveChanges } from '../../lib/local/map-api.js';
import type { Store } from '../../lib/local/store.js';
import { fixtureTrips } from './plan-fixture.js';
import { plannerPage } from '../../lib/llm/plan-page.js';

// The Plan tab in artifact/map.html (single-file page) keeps trips and plans in the artifact's storage (db). These
// tests run the page's own code against its in-memory store (memDb, the same calls as the artifact's db), seeded with
// the test trips of plan-fixture.ts; reels and pins stay in the local store.
const html = readFileSync(new URL('../../artifact/map.html', import.meta.url), 'utf8');
// The page's aiName() (which model the texts name) for the blocks cut out of it: Claude, as in claude.ai.
(globalThis as any).aiName ??= () => 'Claude';
(globalThis as any).aiProblem ??= () => null;
export const slice = (from: string, to: string) => {
  const a = html.indexOf(from), b = html.indexOf(to, a);
  assert.ok(a > 0 && b > a, `block "${from}" not found in map.html`);
  return html.slice(a, b);
};

/** The page's own constants and small helpers (CATS, UUID_RE, CC_RE, str, clip, ...), put before the blocks a test cuts out. */
export const BASE = slice('const CATS =', 'const TOWNS =') + slice('const CC_RE =', '\n') + ';' + slice('const str =', '// ---------- Countries');

/** The files most of the page's code leans on: constants, clean values, countries. */
export const BASICS = ['base/constants.js', 'base/values.js', 'base/countries.js'];
/** The files that check a model's answer about a reel. */
export const ANSWER = ['reels/answer.js', 'geomatch.js', 'evidence.js', 'reels/locate.js'];
/** Every point is in New Zealand. */
export const IN_NZ = { COUNTRIES: { NZ: 1 }, countryAt: () => 'NZ', inCountry: () => true, countryName: (c: string) => c };
/** The model is Claude, as in claude.ai. */
export const CLAUDE = { aiName: () => 'Claude', aiProblem: () => null };

export function loadPage(s: Store, tripId: string, mcp: any = null) {
  const state: any = { mode: 'sql', plan: null, planUi: null, pins: [], users: [], trips: [], tripDocs: null, tripView: null, planReadOnly: false, mcp, sample: null, sampleLimits: null };
  const write = (c: any) => saveChanges(s, c);
  const fallback = { id: tripId, name: 'NZ', countries: ['NZ'] };
  const curTrip = () => state.trips.find((t: any) => t.id === tripId) || fallback;
  const page = plannerPage(state, { write, curTrip, uuid4: randomUUID });
  state.db = page.memDb();
  return { state, page };
}

// The page with the fixture trips in its storage (written the way the page writes a whole plan) and the plan loaded.
export async function seededPage(s: Store, tripId: string, mcp: any = null) {
  const r = loadPage(s, tripId, mcp);
  for (const t of fixtureTrips(s)) {
    const docs = r.page.planToDocs(t.meta, r.page.normPlan({ trip: t.trip, stops: t.stops, days: t.days }), t.wish);
    for (const d of docs.days) await r.state.db.doc(r.page.dayPath(t.meta.id, d.day_no)).set(d);
    await r.state.db.doc('trips/' + t.meta.id).set(docs.trip);
  }
  await r.page.loadTripsFromDb();
  await r.page.loadPlan();
  return r;
}
