/** Following changes from other devices, saving a day, and looking up travel times. */
import { SERVER } from "../base/constants.js";
import { $ } from "../base/browser.js";
import { state, curTrip } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { renderPins } from "../map/view.js";
import { renderAll } from "../screens/top-bar.js";
import { normPlan, curPlan } from "./model.js";
import {
  setTripDocs, planFromDocs, needPlanner, changeDoc, canPlan, dayPath, conflictErr, clone, loadPlan, dayBody,
} from "./store.js";
import { checkDay } from "../daycheck.js";
import { dayPrefs } from "./day.js";
import { dayDate } from "./day-brief.js";
import { LEG_KMH } from "./route-draft.js";
import { rideKind, lookUpRide, applyRide, learnTripHours } from "./facts.js";
import { renderRoute } from "./on-map.js";
import { renderPlan } from "../plan-screens/overview.js";
import { toolValue } from "../screens/update.js";

// Live: the trip list always, the chosen trip's days while it is chosen. Snapshots only update the screen.
let tripsWatch = null, daysWatch = { id: null, stop: null, docs: null };
export function stopWatches() {
  if (tripsWatch) tripsWatch(); tripsWatch = null;
  if (daysWatch.stop) daysWatch.stop(); daysWatch = { id: null, stop: null, docs: null };
}
// A save or another device redraws the panel, which would throw away what is being typed there (and store half a word):
// wait until the field is left.
function whenNotTyping(run) {
  const a = document.activeElement;
  if (!a || !$("panel").contains(a) || !a.matches('textarea, input:not([type="checkbox"], [type="radio"], [type="range"])')) { run(); return; }
  // "Add something" keeps the cursor after each item. With nothing filled in there, someone else's change shows at once.
  const fold = a.closest(".addfold");
  if (fold && ![...fold.querySelectorAll("input")].some((i) => i.value || i.validity.badInput) && !fold.querySelector('[aria-pressed="true"]')) {
    const label = a.getAttribute("aria-label"); run();
    const again = $("panel").querySelector(`.addfold [aria-label="${CSS.escape(label)}"]`);
    if (again && again !== document.activeElement) again.focus({ preventScroll: true });
    return;
  }
  a.addEventListener("blur", () => setTimeout(() => whenNotTyping(run), 300), { once: true });
}
export function watchTrips() {
  if (tripsWatch || !state.db) return;
  tripsWatch = state.db.collection("trips").onSnapshot((snap) => {
    setTripDocs(snap.docs.map((d) => d.data()));
    rebuildPlan(); whenNotTyping(renderAll);
  }, (e) => { console.warn("The trip list stopped updating", e); tripsWatch = null; });
}
export function watchDays() {
  const trip = curTrip(), id = trip && state.db ? trip.id : null;
  if (daysWatch.id === id) return;
  if (daysWatch.stop) daysWatch.stop();
  daysWatch = { id, stop: null, docs: null };
  if (!id) return;
  daysWatch.stop = state.db.collection(`trips/${id}/days`).onSnapshot((snap) => {
    if (daysWatch.id !== id) return;
    daysWatch.docs = snap.docs.map((d) => d.data());
    rebuildPlan();
    whenNotTyping(() => { if (state.panel === "plan") renderPlan(); });
    renderRoute(); renderPins();
  }, (e) => { console.warn("The plan stopped updating", e); if (daysWatch.id === id) daysWatch = { id: null, stop: null, docs: null }; });
}
function rebuildPlan() {
  const trip = curTrip(), t = trip && state.tripDocs && state.tripDocs.get(trip.id);
  if (!t || daysWatch.id !== trip.id || !daysWatch.docs) return;
  const plan = planFromDocs(t, daysWatch.docs);
  if (plan) state.plan = plan;
}

// Trip documents: read fresh, change, write whole (a nested merge can't drop a key, e.g. a wishlist entry).
export async function patchTrip(tripId, change) {
  needPlanner();
  const body = await changeDoc("trips/" + tripId, (b) => {
    if (!b) throw { code: "plain", message: "That trip is gone (deleted on another device)." };
    change(b);
    b.rev = (Number(b.rev) || 0) + 1; b.at = Date.now();
    return b;
  });
  if (state.tripDocs) { state.tripDocs.set(tripId, body); setTripDocs([...state.tripDocs.values()]); }
  return body;
}
// A trip document as a plan (without its days).
export const tripPlan = (body) => normPlan({ trip: { ...body, plan_rev: body.rev }, stops: body.stops, days: [] });
// A deleted pin leaves every wishlist (day items keep its name and point).
export async function forgetPinInPlans(pinId) {
  if (!canPlan()) return;
  for (const [id, t] of state.tripDocs || []) if (t.wish && t.wish[pinId]) await patchTrip(id, (b) => { delete b.wish[pinId]; });
}

// Save one day from its variants on screen; refused when the day moved on meanwhile (a new day must not exist yet).
// make(variants, next version) answers the document. Gives the variants and the version it saved.
export async function changeDay(plan, dayNo, changed, make) {
  needPlanner();
  const own = plan.days.filter((d) => d.day_no === dayNo), rev = own.length ? own[0].rev : 0;
  try {
    await changeDoc(dayPath(plan.trip.id, dayNo), (doc) => {
      if ((doc ? Number(doc.rev) || 0 : 0) !== rev) throw conflictErr(changed);
      return make(clone(own), rev + 1);
    });
  } catch (e) { if (e && e.conflict) await loadPlan(); throw e; }
  return { own, rev: rev + 1 };
}
export const sortDays = (plan) => plan.days.sort((a, b) => a.day_no - b.day_no || String(a.branch || "").localeCompare(String(b.branch || "")));
// Change one day (changeDay), then put the change into the plan on screen. `edit` works on copies of the day's variants.
export async function writeDay(plan, dayNo, edit) {
  let copies;
  const { own, rev } = await changeDay(plan, dayNo, "That day changed meanwhile (on another device). Showing the latest plan.", (vs, next) => {
    copies = vs; edit(copies);
    return dayBody(dayNo, copies, next);
  });
  own.forEach((v, i) => Object.assign(v, copies[i], { rev }));
  for (const c of copies.slice(own.length)) plan.days.push({ ...c, day_no: dayNo, rev }); // a new day
  sortDays(plan);
}

// At the computer: legs the planner estimated (`est`, with from_pt / to_pt) get routed times from the Clip2Trip server.
// The day takes them (they were guesses, not decisions); a day that no longer fits with them gets the re-check badge.
export const ROUTED = { drive: "drive", driving: "drive", car: "drive", campervan: "drive", van: "drive", rental: "drive", taxi: "taxi", walk: "walk", bike: "bike" };
// A leg's real travel time from the server: { minutes, km (or null) }, or null when it has none.
export async function routedLeg(l, mode) {
  const r = toolValue(await state.mcp.callTool(SERVER, "travel_time", { points: [l.from_pt, l.to_pt], mode }, { cache: false })) || {};
  const leg = Array.isArray(r.legs) ? r.legs[0] : null;
  if (!leg || !Number.isFinite(Number(leg.minutes))) return null;
  const km = Number.isFinite(Number(leg.km)) ? Number(leg.km) : null, line = distanceKm(l.from_pt, l.to_pt);
  // The router puts a point on the nearest path, which can be across a river: 540 m in Lisbon became a 20 km walk round
  // it. A short walk or ride many times its straight line is timed from that line instead (× 1.3 for the streets).
  if ((mode === "walk" || mode === "bike") && km != null && line < 3 && km > Math.max(3, 5 * line)) {
    const near = line * 1.3;
    return { minutes: Math.max(1, Math.round((near / LEG_KMH[mode]) * 60)), km: Math.round(near * 10) / 10 };
  }
  return { minutes: Math.round(Number(leg.minutes)), km };
}
let estChecking = false, estAgain = false;
const legId = (l) => JSON.stringify([l.mode, l.from_pt, l.to_pt, l.depart || null]);
// After a change by hand: time the new legs, once more when the day changed again meanwhile.
export async function timeNewLegs() {
  if (estChecking) { estAgain = true; return; }
  let n = 0;
  do { estAgain = false; n += await checkEstLegs(curPlan()) + await learnTripHours(curPlan()); } while (estAgain);
  // It can take seconds: by then another panel can be open, or the next item half typed.
  if (n) { whenNotTyping(() => { if (state.panel === "plan") renderPlan(); }); renderRoute(); }
}
export async function checkEstLegs(plan) {
  if (estChecking || state.mode !== "sql" || !state.mcp || !plan || !canPlan()) return 0;
  const ok = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
  const byTable = (l) => { const k = ROUTED[String(l.mode).toLowerCase()] ? null : rideKind(l.mode); return k === "flight" || l.booked ? null : k; };
  const open = (l) => l.est && (ROUTED[String(l.mode).toLowerCase()] || byTable(l)) && ok(l.from_pt) && ok(l.to_pt);
  const byDay = new Map();
  for (const v of plan.days) if (v.travel.some(open)) byDay.set(v.day_no, true);
  if (!byDay.size) return 0;
  estChecking = true;
  let n = 0;
  try {
    for (const dayNo of byDay.keys()) {
      const found = new Map(); // "variant index:which leg" -> {minutes, km}
      const vs = plan.days.filter((d) => d.day_no === dayNo);
      for (const [vi, v] of vs.entries()) for (const l of [...v.travel]) {
        if (!open(l)) continue;
        const kind = byTable(l), r = kind ? await lookUpRide(l, kind, dayDate(plan, dayNo)) : await routedLeg(l, ROUTED[String(l.mode).toLowerCase()]);
        if (r) found.set(vi + ":" + legId(l), r);
      }
      if (!found.size) continue;
      const pr = plan.trip.prefs || {};
      await writeDay(plan, dayNo, (copies) => {
        const was = copies.map((c) => checkDay(c.items, c.travel, dayPrefs(c, pr)));
        // By what the leg is, not by its place in the list: the day can have changed while the legs were timed.
        const odd = copies.map(() => null);
        copies.forEach((c, vi) => c.travel.filter(open).forEach((l) => {
          const x = found.get(vi + ":" + legId(l));
          if (x && x.options) { const text = applyRide(l, x, true); if (text) { odd[vi] ||= text; l.est = false; } }
          else if (x) { l.minutes = x.minutes; if (x.km != null) l.km = x.km; l.est = false; }
        }));
        // A day that fitted with the estimates but not with the real times gets the re-check badge.
        copies.forEach((c, i) => { const now = checkDay(c.items, c.travel, dayPrefs(c, pr)).filter((w) => !was[i].includes(w)); if (odd[i] || now.length) c.recheck = odd[i] ? odd[i] + "." : "With real travel times: " + now[0]; });
      });
      n += found.size;
    }
  } catch (e) { console.warn("Checking estimated travel times failed", e); }
  finally { estChecking = false; }
  return n;
}

