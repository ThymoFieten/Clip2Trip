/** A day's parts, its travel, and changing their order. */
import { clip } from "../base/values.js";
import { h } from "../base/elements.js";
import { state, curTrip } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { loadTrip } from "../store/merged-places.js";
import { curPlan } from "./model.js";
import { ROUTED, writeDay } from "./sync.js";
import { DRIVE_MODES, toMin, fmtMin } from "../daycheck.js";
import { dayDate, startOfDay, tripTravellers } from "./day-brief.js";
import { hasPt, samePt, estLeg, LEG_KMH, legMode } from "./route-draft.js";
import { dayTimeline } from "./timeline.js";

// A travel day: a long flight, night train, bus or ferry (one leg of 4 h or more that nobody drives), or a day Claude
// marked so. The max-travel preference doesn't apply to it (driving limits still do); it shows as "Travel day".
export const TRAVEL_DAY_MIN = 240;
export const travelDay = (v, prefs) => !!v && (v.travel_day === true || (v.travel || []).some((l) => !DRIVE_MODES.has(String(l.mode).toLowerCase()) && !["walk", "bike"].includes(String(l.mode).toLowerCase()) && (Number(l.minutes) || 0) >= TRAVEL_DAY_MIN));
// What a day is checked against: the preferences, and who travels (so a group that splits up isn't "in two places").
export const dayPrefs = (v, prefs) => ({ ...prefs, travellers: tripTravellers(), ...(travelDay(v, prefs) ? { travel_max_min: null } : {}) });

export const driveMin = (v) => v.travel.filter((l) => DRIVE_MODES.has(String(l.mode).toLowerCase())).reduce((s, l) => s + l.minutes, 0);
export const busyMin = (v) => v.items.filter((it) => !it.optional && it.kind === "activity").reduce((s, it) => s + (it.minutes || 0), 0);
export const fmtDur = (m) => { m = Math.round(m || 0); const hh = Math.floor(m / 60), mm = m % 60; return hh ? (mm ? `${hh} h ${String(mm).padStart(2, "0")}` : `${hh} h`) : `${mm} min`; };
export function fmtDay(ymd, long) {
  if (!ymd) return "";
  const d = new Date(ymd + "T00:00:00Z");
  if (isNaN(d)) return ymd;
  try { return d.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", ...(long ? { year: "numeric" } : {}) }); } catch { return ymd; }
}
export const fmtMoney = (v, cur) => { const c = (cur || "").toUpperCase(); const x = Math.round(v * 100) / 100; return (c ? c + " " : "") + (Number.isInteger(x) ? String(x) : x.toFixed(2)); };
// A collapsible note: one summary line, the rest on a tap.
const foldBox = (cls, summary, ...content) => h("details", { class: "fold " + (cls || "") }, h("summary", {}, h("span", { class: "sum", text: summary })), h("div", {}, ...content));
// "Book ahead" with its note folded away (the note can be long).
// Booked (ticked, or the note says so): "Booked", without repeating the word from the note.
export const bookFold = (note, booked) => {
  const done = !!booked || /^booked\b/i.test(note || ""), rest = (note || "").replace(/^(booked|book ahead|book)\b:?\s*/i, "");
  const label = done ? "Booked" : "Book ahead";
  return rest ? foldBox("book", `${label}: ${rest}`, rest) : h("span", { class: "pill " + (done ? "done" : "warn"), text: label });
};
// Warnings: one stays a line; more fold into "N things to check" with the first one shown.
export function warnBox(list) {
  if (!list.length) return null;
  if (list.length === 1) return h("ul", { class: "warns" }, h("li", { text: list[0] }));
  return h("details", { class: "fold warn warnbox" }, h("summary", {}, h("span", { class: "sum", text: `${list.length} things to check: ${list[0]}` })),
    h("div", {}, h("ul", {}, list.map((w) => h("li", { text: w })))));
}
// Tips: short ones as they are, long ones (older drafts) folded after their first sentence.
export function tipsBox(tips) {
  if (!tips) return null;
  if (tips.length <= 220) return h("div", { class: "quote" }, h("b", { text: "Tips" }), tips);
  const first = (/^.{20,200}?[.!?](\s|$)/.exec(tips) || [clip(tips, 140)])[0].trim();
  return h("div", { class: "quote" }, h("b", { text: "Tips" }), foldBox("", first, tips));
}
export const tripNights = (t) => (t.start_date && t.end_date ? Math.round((Date.parse(t.end_date) - Date.parse(t.start_date)) / 86400000) : null);
// Days grouped by day_no: [{day_no, date, variants: [row, ...]}] (a fork has two variants, A and B). The date follows from
// the trip's first day, never from the date stored with the day: that one is as old as the day's last save.
export function planDays(plan) {
  const map = new Map();
  for (const d of plan.days) { if (!map.has(d.day_no)) map.set(d.day_no, { day_no: d.day_no, date: dayDate(plan, d.day_no), variants: [] }); map.get(d.day_no).variants.push(d); }
  return [...map.values()].sort((a, b) => a.day_no - b.day_no);
}
export const stopById = (plan, id) => plan.stops.find((s) => s.id === id) || null;
// The variant on show for a day (forks remember the chosen branch per day).
export function shownVariant(day) {
  const ui = state.planUi || {}, want = (ui.branch || {})[day.day_no];
  return day.variants.find((v) => v.branch === want) || day.variants[0];
}
// The trip map shows one pin per merged place: map any pin of the group to the one on show.
export function shownPinId(pinId) {
  if (!pinId) return null;
  const view = state.tripView || (curTrip() ? loadTrip(curTrip()) : null);
  if (view) { if (view.has(pinId)) return pinId; for (const [id, g] of view) if (g.pinIds.includes(pinId)) return id; }
  return null;
}
export function openDayVariant() {
  const plan = curPlan(), ui = state.planUi;
  if (!plan || !ui || ui.day == null) return null;
  const dr = ui.draft; // Claude's draft on screen shows on the map instead
  if (dr && dr.day === ui.day && dr.status === "ready" && dr.result && dr.result.variant) return dr.result.variant;
  const day = planDays(plan).find((d) => d.day_no === ui.day);
  return day ? shownVariant(day) : null;
}

// Writes: one day document each (see writeDay).
// Swap an item with its neighbour. The pair keeps its time window: the later one moves into the earlier one's start,
// the other follows after it with the same gap as before. Untimed items only change order.
export function swapTimes(first, second) {
  const a = toMin(first.start_time), b = toMin(second.start_time);
  if (a == null || b == null) return [first.start_time, second.start_time];
  const gap = Math.max(0, b - (a + (first.minutes || 0)));
  return [fmtMin(a + (second.minutes || 0) + gap), fmtMin(a)];
}
// Travel after a change by hand. A day's way runs from last night's stop past its places to tonight's stop (or the trip's
// end); its legs belong to the two points they join. dayLegs reads that before the change, relinkDay puts it right after:
// legs whose two points still follow each other stay, the others make way for an estimate (timed at the computer after).
// A booked or timetabled ride is never replaced: then the day's travel stays as it was and the day asks for a look.
const TRAVEL_CHECK = "The travel around your change was left as it was (a booked or timetabled ride, or one from an unknown spot): check that it still fits.";
export const WALK_KM = 1.2, NO_LEG_KM = 0.15;
export function dayNodes(plan, v) {
  const s = startOfDay(plan, v.day_no), nights = tripNights(plan.trip);
  const e = stopById(plan, v.stop_id) || (nights != null && v.day_no === nights + 1 ? plan.trip.end_place : null);
  const node = (key, p, name) => (hasPt(p) ? { key, name, lat: p.lat, lng: p.lng } : null);
  return [node("start", s, s && (s.place_name || s.name)),
    ...v.items.map((it) => node(it, (it.pin_id && state.pins.find((p) => p.id === it.pin_id)) || it, it.place_name || it.title)),
    node("end", e, e && (e.place_name || e.name))].filter(Boolean);
}
const nodePairs = (nodes) => nodes.slice(1).map((b, i) => ({ a: nodes[i], b, legs: [] }));
const samePair = (x, y) => x.a.key === y.a.key && x.b.key === y.b.key;
export function dayLegs(plan, v) {
  const nodes = dayNodes(plan, v), pairs = nodePairs(nodes), loose = []; // loose: legs before the first or after the last known point
  let at = nodes.length && nodes[0].key === "start" ? 0 : -1;
  for (const e of dayTimeline(plan, v)) {
    if (e.item) { const i = nodes.findIndex((n) => n.key === e.item); if (i >= 0) at = i; continue; }
    const exact = pairs.map((p, i) => i).filter((i) => samePt(e.leg.from_pt, pairs[i].a) && samePt(e.leg.to_pt, pairs[i].b)).sort((x, y) => Math.abs(x - at) - Math.abs(y - at))[0];
    const p = pairs[exact ?? at];
    if (p) p.legs.push(e.leg); else loose.push({ leg: e.leg, last: at >= 0 });
  }
  return { nodes, pairs, loose };
}
export const legKind = (l) => { const m = String(l.mode || "").toLowerCase(); return ROUTED[m] || (m === "transit" ? m : null); };
const fixedLeg = (l) => l.booked || l.book_ahead || !!l.line || !legKind(l); // no kind: a flight, a ferry
function handLeg(a, b, mode) {
  const km = distanceKm(a, b);
  if (km < NO_LEG_KM) return null;
  const l = estLeg(a, b, km <= WALK_KM ? "walk" : mode);
  if (l.mode === "walk") { l.km = Math.round(km * 13) / 10; l.minutes = Math.max(2, Math.round((l.km / LEG_KMH.walk) * 60)); }
  return { from: a.name, to: b.name, ...l, depart: null, arrive: null, line: null, cost: null, currency: null, book_ahead: false, book_note: null, booked: false };
}
export function relinkDay(plan, v, was) {
  const nodes = dayNodes(plan, v), pairs = nodePairs(nodes), bare = !v.travel.length;
  const gone = was.pairs.filter((x) => !pairs.some((y) => samePair(x, y))), left = gone.flatMap((x) => x.legs);
  if (!gone.length && pairs.length === was.pairs.length) return; // the way is the same (something without a place, say)
  const edge = (list, last) => (list.length ? list[last ? list.length - 1 : 0].key : null);
  if (left.some(fixedLeg) || was.loose.some((x) => edge(nodes, x.last) !== edge(was.nodes, x.last))) { v.recheck = TRAVEL_CHECK; return; }
  const ride = left.concat(v.travel).map(legKind).find((m) => m && m !== "walk") || legMode(plan.trip.transport);
  const between = pairs.flatMap((x) => { const old = bare ? null : was.pairs.find((y) => samePair(x, y)); return old ? old.legs : [handLeg(x.a, x.b, ride)].filter(Boolean); });
  v.travel = [...was.loose.filter((x) => !x.last).map((x) => x.leg), ...between, ...was.loose.filter((x) => x.last).map((x) => x.leg)];
}
// Which of the day's options `variant` is. By id: a live update can have replaced the plan's objects while it was on screen.
export function optionIndex(plan, variant) {
  const own = plan.days.filter((d) => d.day_no === variant.day_no);
  return variant.id ? own.findIndex((d) => d.id === variant.id) : own.indexOf(variant);
}
// Move an item to another place in its day at once (a drag): one write, the same result as moving it step by step
// (each step keeps the pair's time slot, see swapTimes).
export async function moveItemTo(variant, from, to) {
  const plan = curPlan(), n = variant.items.length;
  if (!plan || from === to || from < 0 || to < 0 || from >= n || to >= n) return;
  const k = optionIndex(plan, variant), seen = variant.items.map((i) => i.id || i.title).join();
  await writeDay(plan, variant.day_no, (vs) => {
    // Other items than on screen: the row that was grabbed may be another one now.
    if (!vs[k] || vs[k].items.map((i) => i.id || i.title).join() !== seen) throw { code: "plain", message: "That day changed meanwhile. Showing the latest plan." };
    const its = vs[k].items, dir = to > from ? 1 : -1, was = dayLegs(plan, vs[k]);
    for (let i = from; i !== to; i += dir) {
      const a = Math.min(i, i + dir), b = Math.max(i, i + dir), [tFirst, tSecond] = swapTimes(its[a], its[b]), x = its[a], y = its[b];
      x.start_time = tFirst; y.start_time = tSecond; its[a] = y; its[b] = x;
    }
    its.forEach((it, i) => { it.seq = i; });
    relinkDay(plan, vs[k], was);
  });
}
export const moveItem = (variant, idx, dir) => moveItemTo(variant, idx, idx + dir);

