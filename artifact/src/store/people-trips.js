/** Saving people who join, and trips. */
import { LS_TRIP } from "../base/constants.js";
import { lsSet } from "../base/browser.js";
import { clip } from "../base/values.js";
import { CC_RE } from "../base/countries.js";
import { uuid4 } from "../base/dates-ids.js";
import { state, tripById } from "../base/state.js";
import { IGSID_RE } from "../base/rows.js";
import { write } from "./server.js";
import { emptyPlan } from "../plan/model.js";
import { needPlanner, planToDocs, dbTry, setTripDocs, dayPath } from "../plan/store.js";
import { patchTrip, watchDays } from "../plan/sync.js";

// People: someone who DMed the bot joins (Accept) or is never reported again (Ignore).
// Accept also forgets which chats were read, so the next Update stores the reels they already sent.
export async function acceptRequest(req, name) {
  const nm = clip(String(name || "").trim(), 40);
  if (!nm) throw { code: "plain", message: "Give them a name first." };
  if (!IGSID_RE.test(req.igsid)) throw new Error("Bad id");
  if (state.users.length >= 10) throw { code: "plain", message: "The map has room for 10 people." };
  const id = uuid4();
  await write([{ type: "accept_join", user_id: id, igsid: req.igsid, name: nm, username: req.username || null }]);
  state.users.push({ id, name: nm, slot: Math.max(0, ...state.users.map((u) => u.slot)) + 1 });
  state.requests = state.requests.filter((r) => r.igsid !== req.igsid);
}
// The same person as someone already on the map (their Telegram next to their Instagram, say). Only the owner says so; a
// matching name never does.
export async function linkRequest(req, userId) {
  if (!IGSID_RE.test(req.igsid) || !state.users.some((u) => u.id === userId)) throw new Error("Bad request");
  await write([{ type: "link_join", user_id: userId, igsid: req.igsid, username: req.username || null }]);
  state.requests = state.requests.filter((r) => r.igsid !== req.igsid);
}
export async function setRequestStatus(req, status) {
  if (!IGSID_RE.test(req.igsid) || !["new", "ignored"].includes(status)) throw new Error("Bad request");
  await write([{ type: "join_status", igsid: req.igsid, status }]);
  req.status = status;
}

// Trips: a trip follows its members' lists live; only the trip and its left-out pins are stored (in the page's storage).
export async function createTrip(name, country, userIds) {
  needPlanner();
  const id = uuid4(), owner = userIds.includes(state.person) ? state.person : userIds[0];
  if (!CC_RE.test(country)) throw new Error("Bad country");
  const meta = { id, name: clip(name, 80), country, countries: [country], owner_id: owner, created_at: new Date().toISOString(), members: userIds.slice(), excluded: [] };
  const body = planToDocs(meta, emptyPlan(meta)).trip;
  await dbTry(() => state.db.doc("trips/" + id).set(body));
  state.tripDocs = state.tripDocs || new Map(); state.tripDocs.set(id, body); setTripDocs([...state.tripDocs.values()]);
  return tripById(id);
}
// Leaves pins out of one trip. They stay in their owners' lists.
export async function excludePin(trip, pinIds) {
  await patchTrip(trip.id, (b) => { b.excluded = [...new Set([...(b.excluded || []), ...pinIds])]; });
}
export async function includePins(trip, pinIds) {
  await patchTrip(trip.id, (b) => { b.excluded = (b.excluded || []).filter((p) => !pinIds.includes(p)); });
}
export async function includeAllPins(trip) {
  await patchTrip(trip.id, (b) => { b.excluded = []; });
}
export async function deleteTrip(trip) {
  needPlanner();
  const days = await dbTry(() => state.db.collection(`trips/${trip.id}/days`).get());
  for (const d of days.docs) await dbTry(() => state.db.doc(dayPath(trip.id, d.data().day_no)).delete());
  await dbTry(() => state.db.doc("trips/" + trip.id).delete());
  if (state.tripDocs) { state.tripDocs.delete(trip.id); setTripDocs([...state.tripDocs.values()]); }
  if (state.trip === trip.id) { state.trip = null; lsSet(LS_TRIP, null); watchDays(); }
}

