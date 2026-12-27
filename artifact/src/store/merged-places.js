/** One pin per place on every view, on top of merge.js. */
import { isHint, state, curTrip } from "../base/state.js";
import { mergePins } from "../merge.js";
import { onlyOnScreen } from "../evidence.js";
import { isApprox } from "../screens/place-card.js";

// Merged places as Map(shown pin id -> {savedBy, pinIds, reelIds}). Kept for the last few inputs: every render asks.
const groupMemo = new Map();
function groupMap(list, keepHints) {
  const rows = list.map((p) => ({ id: p.id, userId: p.user_id, reelId: p.reel_id || null, name: p.place_name, category: p.category, lat: p.lat, lng: p.lng,
    confidence: p.confidence == null ? 1 : p.confidence, hint: isHint(p), approx: isApprox(p) }));
  const key = (keepHints ? "h" : "") + JSON.stringify(rows);
  const had = groupMemo.get(key); if (had) return had;
  const m = new Map(mergePins(rows, keepHints).map((g) => [g.id, { savedBy: g.savedBy, pinIds: g.pinIds, reelIds: g.reelIds }]));
  groupMemo.set(key, m); if (groupMemo.size > 24) groupMemo.delete(groupMemo.keys().next().value);
  return m;
}
// The trip's pins: members' confirmed pins in the trip's countries, minus left-out ones, merged.
export function loadTrip(trip) {
  const members = new Set(trip.members), out = new Set(trip.excluded), cc = new Set(trip.countries || [trip.country]);
  return groupMap(state.pins.filter((p) => cc.has(p.country) && members.has(p.user_id) && !out.has(p.id)), false);
}
// One person's list (null: everyone's), merged the same way; unconfirmed guesses stay, each on its own.
export function loadList(person) {
  return groupMap(state.pins.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && (!person || p.user_id === person)), true);
}
// The current view's places (a trip, a person or everyone).
export function viewGroups() { const trip = curTrip(); return trip ? loadTrip(trip) : loadList(state.person); }
// The pin on show for any pin of a merged place (null: not in this view).
export function leadOf(pinId) {
  if (!pinId) return null;
  const view = viewGroups();
  if (view.has(pinId)) return pinId;
  for (const [id, g] of view) if (g.pinIds.includes(pinId)) return id;
  return null;
}
// The merged place a pin belongs to in this view: {lead, savedBy, pinIds, reelIds}, or the pin on its own.
export function placeOf(pinId) {
  const lead = leadOf(pinId), g = lead && viewGroups().get(lead);
  return g ? { lead, ...g } : { lead: pinId, savedBy: [], pinIds: [pinId], reelIds: [] };
}
// A place whose name was only read from the video: shown as one to check, until somebody says it is right.
export function nameToCheck(pinId) {
  const ids = placeOf(pinId).pinIds;
  return onlyOnScreen(state.pins.filter((p) => ids.includes(p.id)));
}
