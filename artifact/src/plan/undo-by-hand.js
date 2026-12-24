/** Undo, days to check again, and planning without the model. */
import { LS_CLAUDE } from "../base/constants.js";
import { lsGet } from "../base/browser.js";
import { countryAt } from "../base/countries.js";
import { uuid4 } from "../base/dates-ids.js";
import { state } from "../base/state.js";
import { clone, dayBody, conflictErr, loadPlan } from "./store.js";
import { changeDay, sortDays, patchTrip, writeDay, ROUTED } from "./sync.js";
import { toMin } from "../daycheck.js";
import { planDays, shownVariant, dayLegs, relinkDay, optionIndex } from "./day.js";
import { tripPlaces, stopForDay, dayDate } from "./day-brief.js";
import { routeLegs, hasPt } from "./route-draft.js";
import { routeNight } from "./route-save.js";
import { placeKey } from "../plan-screens/timeline.js";
import { bookOrder, bookingRows } from "../plan-screens/bookings.js";

// ---------- Planner states: undo, other devices, re-check, planning by hand ----------
// Undo: a big save (Accept a day, Save route, Save area, taking an item out) can be taken back for UNDO_MS. Undo puts
// the documents back as they were, but only while nobody changed them since (rev check): never a silent overwrite.
export const UNDO_MS = 10000;
export const daySnap = (plan, dayNo) => clone(plan.days.filter((d) => d.day_no === dayNo));
// Put a day back as it was (before = daySnap; [] = the day didn't exist, so it goes again).
export async function restoreDay(plan, dayNo, before) {
  const { rev } = await changeDay(plan, dayNo, `Day ${dayNo} changed meanwhile (on another device), so it can't be undone.`,
    (_, next) => (before.length ? dayBody(dayNo, before, next) : null));
  plan.days = plan.days.filter((d) => d.day_no !== dayNo).concat(before.map((v) => ({ ...clone(v), day_no: dayNo, rev })));
  sortDays(plan);
}
// Put trip fields back (fields: their values before the save) while the trip is still at rev.
export async function restoreTrip(plan, rev, fields) {
  await patchTrip(plan.trip.id, (b) => {
    if ((Number(b.rev) || 0) !== rev) throw conflictErr("The trip changed meanwhile (on another device), so this can't be undone.");
    for (const [k, v] of Object.entries(fields || {})) { if (v == null) delete b[k]; else b[k] = clone(v); }
  });
  await loadPlan();
}
// What another device changed in a day, in words (was = the day when drafting began, now = the latest).
export function dayChanges(was, now) {
  if (!now) return was ? ["The day was cleared there."] : ["The day was planned there meanwhile."];
  if (!was) return ["The day was planned there meanwhile: " + (now.items.map((i) => i.title).join(", ") || "no items yet") + "."];
  const a = was.items.map((i) => i.title), b = now.items.map((i) => i.title), out = [];
  const added = b.filter((x) => !a.includes(x)), gone = a.filter((x) => !b.includes(x));
  if (added.length) out.push("Added there: " + added.join(", ") + ".");
  if (gone.length) out.push("Taken out there: " + gone.join(", ") + ".");
  if (!out.length) out.push("Times or details changed there.");
  return out;
}
// Claude declined for this page (or switched off): the planner carries on by hand, with no Claude buttons.
const CLAUDE_OFF = new Set(["not_granted", "sampling_disabled", "not_declared", "capability_disabled", "capability_removed"]);
// Errors after which asking again now is pointless (the plan's limit, the key, the model): no fix round, no next day.
export const PLAN_STOP = new Set(["cancelled", "rate_limited", "quota_exhausted", "no_key", "plan_unavailable", "provider_auth", "provider_config", "session_expired", "timeout", ...CLAUDE_OFF]);
// The model is there, works and was said yes to (the first time is asked, claudeGate).
export const claudeOn = () => !!state.sample && !state.claudeOff && lsGet(LS_CLAUDE) === "ok";
export function noteClaudeError(e) { if (e && CLAUDE_OFF.has(e.code)) state.claudeOff = e.code; }
// The re-check badge: "Looks fine" / "Keep it as planned" clear it; a hand edit or a new draft does too.
export async function clearRecheck(plan, dayNo) {
  await writeDay(plan, dayNo, (copies) => copies.forEach((c) => { delete c.recheck; }));
}
// A planned day the route no longer fits: move a single-option day to the route's stop for the night (a fork keeps
// its options' stops) and clear the badge, ready for a new draft.
export async function unlockForRedraft(plan, dayNo) {
  const to = routeNight(plan.stops, dayNo);
  await writeDay(plan, dayNo, (copies) => copies.forEach((c) => { delete c.recheck; if (copies.length === 1 && to) c.stop_id = to.id; }));
}
// Planning by hand (no Claude): add an item to the shown option of a day. f = {title, time (HH:MM or ""), minutes}.
// A title that is one of the trip's saved places links that place. A day that isn't planned yet starts with it.
export async function addItemByHand(plan, dayNo, f) {
  const bad = (m) => { throw { code: "plain", message: m }; };
  const title = String((f && f.title) || "").trim().slice(0, 120) || bad("Name the item: a saved place or anything else.");
  const time = f.time ? (/^([01]\d|2[0-3]):[0-5]\d$/.test(f.time) ? f.time : bad("Time needs the form HH:MM.")) : null;
  const m = f.minutes === "" || f.minutes == null ? null : Math.round(Number(f.minutes));
  if (m != null && !(Number.isFinite(m) && m >= 0 && m <= 1440)) bad("Minutes: between 0 and 1440.");
  const key = placeKey(title), x = key ? tripPlaces(plan).find((y) => placeKey(y.p.place_name) === key) : null;
  const item = { id: uuid4(), seq: 0, start_time: time, minutes: m, kind: "activity", title: x ? x.p.place_name : title, pin_id: x ? x.id : null, source: x ? "reel" : "manual",
    place_name: x ? x.p.place_name : null, lat: x ? x.p.lat : null, lng: x ? x.p.lng : null, optional: false, cost: null, currency: null, book_ahead: false, book_note: null };
  const day = planDays(plan).find((d) => d.day_no === dayNo), shown = day ? shownVariant(day) : null;
  const k = shown ? plan.days.filter((d) => d.day_no === dayNo).indexOf(shown) : 0;
  await writeDay(plan, dayNo, (copies) => {
    if (!copies[k]) { const st = stopForDay(plan, dayNo); copies.push({ id: uuid4(), day_no: dayNo, date: dayDate(plan, dayNo), branch: null, branch_label: null, stop_id: st ? st.id : null, tips: null, travel: [], items: [] }); }
    const its = copies[k].items, t = toMin(time), was = dayLegs(plan, copies[k]);
    const at = t == null ? its.length : (() => { const i = its.findIndex((it) => toMin(it.start_time) != null && toMin(it.start_time) > t); return i < 0 ? its.length : i; })();
    its.splice(at, 0, item);
    its.forEach((it, i) => { it.seq = i; });
    delete copies[k].recheck;
    relinkDay(plan, copies[k], was);
  });
  return item;
}
// Take item k out of a day option. Returns the day as it was (for Undo).
export async function removeItem(plan, variant, k) {
  const title = (variant.items[k] || {}).title, before = daySnap(plan, variant.day_no), vi = optionIndex(plan, variant);
  await writeDay(plan, variant.day_no, (copies) => {
    const v = copies[vi];
    if (!v || !v.items[k] || v.items[k].title !== title) throw { code: "plain", message: "That day changed meanwhile. Showing the latest plan." };
    const was = dayLegs(plan, v);
    v.items.splice(k, 1); v.items.forEach((it, i) => { it.seq = i; });
    delete v.recheck;
    relinkDay(plan, v, was);
  });
  return before;
}
// Away from the computer: minutes of travel in the plan that are still estimates (days and route).
export function estTravelMin(plan) {
  let m = 0;
  for (const v of plan.days) for (const l of v.travel) if (l.est && ROUTED[String(l.mode).toLowerCase()]) m += l.minutes || 0;
  for (const x of routeLegs(plan.trip, plan.stops, plan.trip.end_leg)) if (x.leg.est && x.leg.mode === "drive" && !x.by) m += x.leg.minutes || 0;
  return m;
}
// Today's date where the trip is: people at home read the plan too, and in New Zealand it is tomorrow for half their day.
// The browser knows a country's time zones; of several, the one that fits the spot's longitude best.
function tripToday(plan) {
  const t = plan.trip, now = Date.now(), k = Math.floor((now - Date.parse(t.start_date)) / 86400000) + 1;
  const at = [stopForDay(plan, k), ...plan.stops, t.start_place].find(hasPt);
  if (!at) return new Date(now - new Date(now).getTimezoneOffset() * 60000).toISOString().slice(0, 10); // nothing known: the date here
  const sun = now + (at.lng / 15) * 3600000;
  let clocks = [];
  try {
    const l = new Intl.Locale("und-" + (at.country || countryAt(at.lat, at.lng) || t.countries[0]));
    clocks = ((l.getTimeZones ? l.getTimeZones() : l.timeZones) || []).map((timeZone) => Date.parse(new Date(now).toLocaleString("sv-SE", { timeZone }).replace(" ", "T") + "Z")).filter(Number.isFinite);
  } catch { /* an older browser: by the sun, at most a few hours off */ }
  return new Date(clocks.sort((a, b) => Math.abs(a - sun) - Math.abs(b - sun))[0] ?? sun).toISOString().slice(0, 10);
}
// A friend's summary line: where the trip is today (or when it starts) and how much is left to book.
export function friendChips(plan, today) {
  const t = plan.trip, out = [], ymd = today || tripToday(plan);
  if (t.start_date && t.end_date) {
    const k = Math.round((Date.parse(ymd) - Date.parse(t.start_date)) / 86400000);
    if (k < 0) out.push(`Starts in ${-k} day${k === -1 ? "" : "s"}`);
    else if (ymd <= t.end_date) { const st = stopForDay(plan, k + 1); out.push(`Today: day ${k + 1}${st ? " · " + st.place_name : ""}`); }
  }
  const left = bookOrder(bookingRows(plan)).filter((r) => !r.booked).length;
  if (left) out.push(`${left} to book`);
  return out;
}

