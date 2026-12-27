/** The page's one shared state, and the small lookups in it. */
import { LS_PERSON, LS_TRIP } from "./constants.js";
import { lsGet, EVERYONE } from "./browser.js";

// ---------- State ----------
export const state = {
  mode: "pending", // pending | mock | sql | cloud | none
  host: null, // the computer's server: null = not tried yet, "up", "late" (no answer yet, asked again), "none" (a phone)
  mcp: null, sample: null, sampleLimits: null, imagesOff: false, capsResolved: false,
  reels: [], pins: [], frames: new Map(), users: [], trips: [], requests: [], bots: [], botReady: null, // requests: people who DMed the bot and want to join; bots: where to find it
  person: lsGet(LS_PERSON) === EVERYONE ? null : lsGet(LS_PERSON), trip: lsGet(LS_TRIP), // one person's list (null = everyone), or one trip (then person is ignored)
  country: null, fitted: false, // the country the map is zoomed to (null = whole world)
  filt: { cats: new Set() },
  selected: null, panel: null, placing: null, moving: null, job: null,
  loadError: null, loading: false, lastJob: null, updating: null,
  plan: null, planError: null, planUi: null, cardFromPlan: false, // the current trip's itinerary (Plan tab)
  db: null, realDb: null, tripDocs: null, planReadOnly: false, guest: false, // guest: on someone else's map (viewerOf); trips + plans live in the page's storage (db); mock mode uses an in-memory copy
};
// Asked for every pin on every render, so reels are looked up in an index, made once per list. That works because
// state.reels is always replaced as a whole: never push to it or splice it.
const reelIndex = new WeakMap();
export function reelById(id) {
  if (!reelIndex.has(state.reels)) reelIndex.set(state.reels, new Map(state.reels.map((r) => [r.id, r])));
  return reelIndex.get(state.reels).get(id);
}
export const userById = (id) => state.users.find((u) => u.id === id);
export const tripById = (id) => state.trips.find((t) => t.id === id);
export const curTrip = () => (state.trip && tripById(state.trip)) || null;
export const senderName = (r) => (r && r.user_id && userById(r.user_id) ? userById(r.user_id).name : (r && r.sender_name) || "Unknown");
export const pinsForReel = (id) => state.pins.filter((p) => p.reel_id === id);
export const pinForReel = (id) => state.pins.find((p) => p.reel_id === id);
export const isHint = (p) => { const r = reelById(p.reel_id); return !!r && r.status === "unplaced"; };
export const isApprox = (p) => !p.manual && p.geo_source !== "osm" && p.geo_source !== "manual";
export const inboxReels = () => state.reels.filter((r) => r.kind === "unsupported" ? r.status === "unsupported" :
  r.kind === "note" ? !["placed", "skipped"].includes(r.status) : ["new", "unplaced", "error", "processing"].includes(r.status));
// Process takes new reels and the ones Claude failed on before (not refusals: those fail the same way again).
// `processing` is Update's: the reel's video is still being downloaded.
export const canProcess = (r) => (r.kind === "ig_reel" || r.kind === "ig_post") && (r.status === "new" ||
  (r.status === "error" && /^Processing failed \((?!refused|prompt_too_large|image_rejected|invalid_request)/.test(r.error || "")));
export const toProcess = () => state.reels.filter(canProcess);

