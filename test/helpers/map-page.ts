import { randomUUID } from 'node:crypto';
import { saveChanges } from '../../lib/local/map-api.js';
import type { Store } from '../../lib/local/store.js';
import { fixtureTrips } from './plan-fixture.js';
import { plannerPage } from '../../lib/llm/plan-page.js';

/** The files most of the page's code leans on: constants, clean values, countries. */
export const BASICS = ['base/constants.js', 'base/values.js', 'base/countries.js'];
/** The files that check a model's answer about a reel. */
export const ANSWER = ['reels/answer.js', 'geomatch.js', 'evidence.js', 'reels/locate.js'];
/** Every point is in New Zealand. */
export const IN_NZ = { COUNTRIES: { NZ: 1 }, countryAt: () => 'NZ', inCountry: () => true, countryName: (c: string) => c };
/** The model is Claude, as in claude.ai. */
export const CLAUDE = { aiName: () => 'Claude', aiProblem: () => null };

// The Plan tab (artifact/src/plan, plan-screens) keeps trips and plans in the artifact's storage (db). These tests run
// the page's own code against its in-memory store (memDb, the same calls as the artifact's db), seeded with the test
// trips of plan-fixture.ts; reels and pins stay in the local store.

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
