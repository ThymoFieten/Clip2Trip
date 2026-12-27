/**
 * The map's planner (the Plan tab) as code that runs outside a browser: the page's own files from artifact/src, with
 * small stand-ins for what they need from the rest of the page. Used by the planning benchmark (bench/plan.ts,
 * npm run test-model) and the Plan tab's tests (test/helpers/map-page.ts), so both run exactly the prompts and checks the
 * published page has.
 */
import { pageFiles } from '../artifact/tools/build-page.mjs';
import { loadSrc } from '../artifact/tools/load-src.mjs';
import { countryAt, inCountry } from '../artifact/src/base/countries.js';

const FILES = ['base/constants.js', 'base/values.js', 'base/countries.js', 'base/rows.js', 'store/pin-changes.js', 'merge.js', 'store/merged-places.js',
  'geomatch.js', 'evidence.js', 'reels/read.js', 'plan/', 'plan-screens/', 'phone/', 'daycheck.js'];

/**
 * A page of its own, with its own `state`. The stand-ins read from it: geocode(q, cc), countryAt(lat, lng),
 * countryBox(c), and the page's own fields (pins, users, trips, db, sample, mcp, mode). `standIns`: write, curTrip,
 * uuid4, and what else a caller wants to replace. `src`: another version of artifact/src (npm run test-model against).
 */
export function plannerPage(state: any, standIns: Record<string, unknown>, src?: string) {
  const tell = pageFiles(src).filter((f) => f === 'base/tell.js'); // an older version of the page doesn't have it
  return loadSrc([...FILES, ...tell], {
    state,
    sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
    aiName: () => 'Claude', aiProblem: () => null,
    toolValue: (v: unknown) => v,
    tripById: (id: string) => state.trips.find((t: any) => t.id === id),
    userById: (id: string) => state.users.find((u: any) => u.id === id),
    isHint: () => false, isApprox: () => false,
    countryBox: (c: string) => (state.countryBox ? state.countryBox(c) : null),
    countryAt: (lat: number, lng: number) => (state.countryAt ? state.countryAt(lat, lng) : null),
    countryName: (c: string) => c,
    geocodeRows: async (q: string, cc: string, hours?: boolean) => (state.geocode ? state.geocode(q, cc, hours) : []),
    ...standIns,
  }, src);
}

/** The planner's prompts and checks as text: a change to them shows as a new stamp in the benchmark's results. */
export const promptParts = (page: any) => ['draftPrompt', 'runDraft', 'routePrompt', 'outlinePrompt', 'wishPrompt', 'checkProposal', 'checkRoute',
  'checkOutline', 'outlineFor', 'placeMusts', 'finishDraft', 'finishRoute', 'lookUpRide', 'applyRide', 'openOn', 'dayFaults', 'travelBefore', 'easeTimes'].map((name) => String(page[name])).join('\n');

/**
 * The country at a point, the page's own way. Without d3 the page has no land shapes, only boxes, and the smallest box
 * wins (Barcelona falls in France's). `prefer`: countries whose box holds the point win first (a trip's own countries),
 * which is what the land shapes say for any place near the trip.
 */
export const countryAtFn = (prefer: string[] = []) => (lat: number, lng: number): string | null =>
  prefer.find((c) => inCountry(c, lat, lng)) || countryAt(lat, lng);
