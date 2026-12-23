/**
 * The map's planner (artifact/map.html, the Plan tab) as code that runs outside a browser: the page's own blocks, cut
 * out by their comment markers, with small stand-ins for what they need from the rest of the page. Used by the
 * planning benchmark (lib/llm/plan-bench.ts, npm run try plan) and the Plan tab's tests (test/helpers/map-page.ts), so
 * both run exactly the prompts and checks the published page has. Don't rename the markers.
 */
import { readFileSync } from 'node:fs';

export const pageHtml = () => readFileSync(new URL('../../artifact/map.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

export function cutter(html: string) {
  return (from: string, to: string) => {
    const a = html.indexOf(from), b = html.indexOf(to, a);
    if (!(a > 0 && b > a)) throw new Error(`block "${from}" not found in artifact/map.html`);
    return html.slice(a, b);
  };
}

/** The page's own constants and small helpers (CATS, UUID_RE, CC_RE, str, clip, ...), put before the blocks. */
export const baseCode = (html: string) => {
  const slice = cutter(html);
  return slice('const CATS =', 'const TOWNS =') + slice('const CC_RE =', '\n') + ';' + slice('const str =', '// ---------- Countries');
};

/** What the planner code gives back: every function the tests and the benchmark call. */
const EXPORTS = 'planToDocs, normPlan, loadPlan, planDays, moveItem, swapTimes, checkDay, bookingRows, costTotals, dayTimeline, ' +
  'loadTripsFromDb, memDb, dayPath, pinPlanUses, forgetPinInPlans, checkEstLegs, curPlan, patchTrip, writeDay, ' +
  'dayBrief, nearbyPlaces, draftPrompt, checkProposal, runDraft, draftDay, acceptDraft, stopForDay, startOfDay, ' +
  'routeLegs, routeWarnings, wishAreas, routeBrief, routePrompt, checkRoute, runRoute, draftRoute, useRouteOption, ' +
  'boardStops, editRoute, stepNights, moveStop, removeStop, addStop, saveRoute, checkRouteLegs, estLeg, saveFrame, findPlace, ' +
  'placeAreas, wishEdit, setPick, wishBrief, wishPrompt, checkVerdicts, runVerdicts, suggestArea, tripPlaces, placeRefs, ' +
  'prefDefaults, prefsShown, savePrefs, currencyOf, setBooked, setPhase, bookOrder, ' +
  'daySnap, restoreDay, restoreTrip, timeNewLegs, placeMapUrl, dayMapLinks, dayChanges, noteClaudeError, clearRecheck, unlockForRedraft, addItemByHand, removeItem, estTravelMin, ' +
  'friendChips, itineraryGroups, partialItems, moveItemTo, moveStopTo, routeImpact, routeNight, undoRoute, routeStale, rebuildAsk, placesAlong, longDriveThin, offRoute, savePicks, useClaudePicks, flushWish, queueWishSave, dayRhythm, wishRing, travelDay, dayPrefs, parseDuration, routeLegOfDay, buildDays, openDays, pickRouteOption, queueSave, flushSave, saves, suggestSaved, suggestOsm, osmNote, ' +
  'mustsLeft, travelBefore, outlineDays, outlineFor, moveOn, dayFor, routedLeg, parseAnswer, tripDayCount, dayFaults, distanceKm, PACE_HOURS, DRIVE_MODES, STOPS_ASK, PROMPT_PARTS';

/**
 * The Plan tab's code as the body of `new Function('state', 'sql', 'write', 'curTrip', 'uuid4', 'MOCK', code)`. The
 * stand-ins read from `state`: geocode(q, cc), countryAt(lat, lng), countryBox(c), and the page's own fields (pins,
 * users, trips, db, sample, mcp, mode).
 */
export function planPageCode(html: string): string {
  const slice = cutter(html);
  return baseCode(html) +
    'const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const SERVER = "host:clip2trip";' +
    'const toolValue = (v) => v; const tripById = (id) => state.trips.find((t) => t.id === id); const isHint = () => false; const isApprox = () => false;' +
    'const countryBox = (c) => (state.countryBox ? state.countryBox(c) : null);' +
    'const geocodeRows = async (q, cc) => (state.geocode ? state.geocode(q, cc) : []);' +
    'const userById = (id) => state.users.find((u) => u.id === id);' +
    'const countryAt = (lat, lng) => (state.countryAt ? state.countryAt(lat, lng) : null); const countryName = (c) => c;' +
    slice('// ---------- Place merge', '// ---------- Claude (sample)') +
    slice('// ---------- Geo match', '// ---------- end geo match') +
    slice('// The answer as JSON (same tolerant', 'async function askClaude') +
    slice('function normTrip', 'function igLink') +
    slice('// Where a pin is used in trip plans', 'async function opEditPin') +
    slice('// ---------- Trip plan (Plan tab', '// ---------- Settings') +
    // A fingerprint of the planner's prompts, for the benchmark's results (a prompt change shows as a new stamp).
    ';const PROMPT_PARTS = [draftPrompt, runDraft, routePrompt, outlinePrompt, wishPrompt, checkProposal, checkRoute, checkOutline, outlineFor, placeMusts, finishDraft, finishRoute, dayFaults].map(String).join("\\n");' +
    `; return { ${EXPORTS} };`;
}

/**
 * The country at a point, the page's own way. Without d3 the page has no land shapes, only boxes, and the smallest box
 * wins (Barcelona falls in France's). `prefer`: countries whose box holds the point win first (a trip's own countries),
 * which is what the land shapes say for any place near the trip.
 */
export function countryAtFn(html: string, prefer: string[] = []): (lat: number, lng: number) => string | null {
  const slice = cutter(html);
  const line = (from: string) => slice(from, '\n') + '\n';
  const f = new Function(line('const COUNTRIES = ') + slice('const BOX_PAD', '// The country at a point') + slice('function countryAt(', '\nfunction fmtCoord') + '; return { countryAt, inCountry };')();
  return (lat, lng) => prefer.find((c) => f.inCountry(c, lat, lng)) || f.countryAt(lat, lng);
}
