/** Trips and plans in the page's storage: reading, and saving one change at a time. */
import { UUID_RE } from "../base/constants.js";
import { sleep } from "../base/browser.js";
import { uuid4 } from "../base/dates-ids.js";
import { state, curTrip } from "../base/state.js";
import { normTrip } from "../base/rows.js";
import { normPlan, emptyPlan } from "./model.js";
import { planDays } from "./day.js";

// ---------- Plan storage (the artifact's own db) ----------
// Trips and their plans live in this page's storage on claude.ai, not on the computer, so the plan can be opened and
// changed on a phone with the computer off. Reading reels stays on the computer, which copies the pins up.
//   trips/<id>             a trip: name, countries, members, left-out pins, frame, prefs, phase, stops, wishlist, rev
//   trips/<id>/days/d<n>   one day: {day_no, date, rev, variants: [{id, branch, branch_label, stop_id, tips, travel, items}]}
//   pins/<CC>-<k>          the computer's pins, per country in chunks under 256 KB (for phones)
//   map/people, map/pins (hashes of what was copied)
//   locks/<trip id>: empty; who is saving that trip right now (changeDoc)
// The owner writes everything; an Editor (share menu) only trips/ and locks/; everyone else reads. The page's declared rules
// say the same (docs/publish-artifact.md). Every plan save goes through changeDoc, so a change made on
// another device meanwhile is never overwritten. Day items keep their place's name and point: a deleted pin leaves
// the item where it was.
export const dayPath = (tripId, n) => `trips/${tripId}/days/d${Number(n) | 0}`;
export const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
export const canPlan = () => !!state.db && !state.planReadOnly;
// Who is looking (test/map-viewer.test.ts): the owner, an Editor (plans too) or a viewer (looks). A `guest` is on someone
// else's map: it works from the copy in storage and never asks a Clip2Trip server, because one on their computer is their
// own, and its pins would replace the owner's in this storage.
export async function viewerOf(user) {
  if (!user || typeof user.isOwner !== "function") return { guest: false, readOnly: false };
  const ask = async (name, other) => { try { return typeof user[name] === "function" ? await user[name]() : other; } catch { return other; } };
  if ((await ask("isOwner", true)) !== false) return { guest: false, readOnly: false };
  const editor = (await ask("canEdit", false)) === true;
  return { guest: editor || !!(await ask("id", null)), readOnly: !editor };
}
export const pinComputer = () => (state.guest ? "the owner's computer" : "your computer");
// A save refused because the document changed on another device meanwhile (never a silent overwrite).
export const conflictErr = (message) => ({ code: "plain", conflict: true, message });
export async function dbTry(fn) {
  try { return await fn(); }
  catch (e) { if (e && e.code === "unavailable") { await sleep(400 + Math.random() * 800); return fn(); } throw e; }
}
// Change one plan document: read it, change it, write it, with no other device writing it in between. `change` gets a
// copy of what is there now (null = no document) and answers the new body (null = delete), or throws to refuse; it can
// run again when another device was first. claude.ai's storage has no transactions, so the trip is borrowed there for
// the moment of the save (acquire; it ends by itself); `npm start` compares and swaps on the server.
const THIS_TAB = uuid4(), BORROW_MS = 4000;
let planSaves = Promise.resolve(); // one save after another in this tab (it borrows a trip only once)
export function changeDoc(path, change) {
  const run = planSaves.then(async () => {
    const ref = state.db.doc(path);
    for (let i = 0; i < 6; i++) {
      const until = await borrowTrip(path.split("/")[1]);
      let snap = await dbTry(() => ref.get());
      for (let k = 0; k < 3 && snap.metadata && snap.metadata.fromCache; k++) { await sleep(300); snap = await dbTry(() => ref.get()); } // an older copy
      const was = snap.exists ? snap.data() : null, body = change(clone(was));
      if (typeof ref.swap === "function") { if (await ref.swap(was, body)) return body; continue; }
      if (Date.now() > until) continue; // too slow: someone else may have it by now
      await dbTry(() => (body ? ref.set(body) : ref.delete()));
      return body;
    }
    throw conflictErr("Another device is saving this trip too. Try again in a moment.");
  });
  planSaves = run.catch(() => {});
  return run;
}
// Borrow a trip for a save; answers until when. Storage that can't lend (sample data, an old runtime) saves as it is.
async function borrowTrip(id) {
  const lock = state.db.doc("locks/" + id), start = Date.now();
  if (typeof lock.acquire !== "function") return Infinity;
  for (;;) {
    const at = Date.now();
    let r = null;
    try { r = await dbTry(() => lock.acquire({ holder: THIS_TAB, ttlMs: BORROW_MS })); }
    catch (e) { if (!e || e.code !== "resource_exhausted") return Infinity; }
    if (r && r.acquired) return at + BORROW_MS - 500;
    if (at - start > 12000) throw conflictErr("Another device is saving this trip too. Try again in a moment.");
    await sleep(400 + Math.random() * 600);
  }
}
export function needPlanner() {
  if (!state.db) throw { code: "plain", message: "Trips need this page's storage, which isn't available in this view." };
  if (state.planReadOnly) throw { code: "plain", message: "Only the map's owner and its editors change trips." };
}
// A whole plan from its documents (the page works on a flat list of day variants).
export function planFromDocs(t, dayDocs) {
  const days = [];
  for (const d of dayDocs) for (const v of Array.isArray(d && d.variants) ? d.variants : []) days.push({ ...v, day_no: d.day_no, date: d.date, rev: d.rev });
  const plan = normPlan({ trip: { ...t, plan_rev: t.rev }, stops: t.stops, days });
  if (plan) plan.wish = t.wish && typeof t.wish === "object" ? { ...t.wish } : {};
  return plan;
}
export function dayBody(dayNo, variants, rev) {
  const strip = ({ day_no, date, rev, ...v }) => v;
  return { day_no: dayNo, date: (variants[0] && variants[0].date) || null, rev, at: Date.now(), variants: clone(variants.map(strip)) };
}
// The documents of a whole plan (moving a trip from the computer's database; the sample data).
export function planToDocs(meta, plan, wish) {
  const pinOf = (id) => (state.pins || []).find((p) => p.id === id);
  const fill = (it) => { const p = it.pin_id && pinOf(it.pin_id); return p && !Number.isFinite(it.lat) ? { ...it, place_name: it.place_name || p.place_name, lat: p.lat, lng: p.lng } : it; };
  const t = plan.trip;
  const trip = { id: meta.id, name: meta.name, country: meta.country, countries: meta.countries, owner_id: meta.owner_id || null, created_at: meta.created_at || new Date().toISOString(),
    members: meta.members || [], excluded: meta.excluded || [], start_date: t.start_date, end_date: t.end_date, start_place: t.start_place, end_place: t.end_place,
    transport: t.transport, prefs: t.prefs || {}, phase: t.phase, stops: plan.stops, end_leg: t.end_leg || null, wish: wish || plan.wish || {}, rev: 1, at: Date.now() };
  return { trip: clone(trip), days: planDays(plan).map((d) => dayBody(d.day_no, d.variants.map((v) => ({ ...v, date: d.date, items: v.items.map(fill) })), 1)) };
}
export function setTripDocs(list) {
  state.tripDocs = new Map(list.filter((t) => t && UUID_RE.test(String(t.id))).map((t) => [String(t.id), t]));
  state.trips = [...state.tripDocs.values()].map(normTrip).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
}
export async function loadTripsFromDb() {
  const snap = await dbTry(() => state.db.collection("trips").get());
  setTripDocs(snap.docs.map((d) => d.data()));
}
export async function loadPlan() {
  const trip = curTrip();
  if (!trip || !state.db) { state.plan = null; return; }
  try {
    const [t, days] = await Promise.all([dbTry(() => state.db.doc("trips/" + trip.id).get()), dbTry(() => state.db.collection(`trips/${trip.id}/days`).get())]);
    if (!curTrip() || curTrip().id !== trip.id) return; // switched trips meanwhile
    state.plan = (t.exists && planFromDocs(t.data(), days.docs.map((d) => d.data()))) || emptyPlan(trip); state.planError = null;
  } catch (e) { state.planError = e; }
}
