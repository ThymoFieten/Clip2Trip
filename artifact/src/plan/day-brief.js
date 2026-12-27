/** What the model gets to know about a day. */
import { clip } from "../base/values.js";
import { curTrip, userById, state } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { loadTrip } from "../store/merged-places.js";
import { toMin, PACE_HOURS } from "../daycheck.js";
import { tripNights, stopById, planDays, shownVariant, busyMin, driveMin, TRAVEL_DAY_MIN } from "./day.js";
import { hasPt } from "./route-draft.js";
import { routeNight } from "./route-save.js";
import { bookingRows, costTotals } from "../plan-screens/bookings.js";
import { samePlaceName } from "../plan-screens/timeline.js";

// ---------- Day builder: Claude drafts one day, the planner tweaks and accepts ----------
// Ask → Claude drafts in one question (the day's frame and the saved places nearby are in it) → the page checks the answer (answer checks + checkDay) → ghost timeline and line on the map →
// tweak chips / "ask for a change" (Claude reworks its own draft) → Accept = one day write. Uses the viewer's plan.
export const DRAFT_TIER = "default", MAX_DRAFT_ITEMS = 16, MAX_DRAFT_LEGS = 8;
// A day that is mostly a drive: at least 2 h behind the wheel and under 1.5 h of planned activities.
const LONG_DRIVE_MIN = 120, THIN_BUSY_MIN = 90;
export const STOPS_ASK = "This day is mostly a drive. Add stops on the way, about every 1.5 to 2 h: viewpoints, short walks, small towns, " +
  "a good café or lunch. First the saved places along the drive, then well-known ones. Keep where the day starts, where " +
  "they sleep and the planned items that still fit."; // under 300 characters, where a wish is cut
export const dayDate = (plan, n) => (plan.trip.start_date ? new Date(Date.parse(plan.trip.start_date) + (n - 1) * 86400000).toISOString().slice(0, 10) : null);
export function tripDayCount(plan) {
  const nights = tripNights(plan.trip), last = plan.days.reduce((m, d) => Math.max(m, d.day_no), 0);
  return Math.max(nights != null ? nights + 1 : 0, last);
}
// Where the travellers sleep on night n: that day's own stop, else the route's stops by their nights, in order.
export function stopForDay(plan, n) {
  const own = plan.days.find((d) => d.day_no === n && d.stop_id);
  if (own) return stopById(plan, own.stop_id);
  let acc = 0;
  for (const s of plan.stops) { acc += s.nights || 0; if (n <= acc) return s; }
  return null;
}
// Where day n starts: last night's stop (planned, else by the route); past the route's end, the last night known;
// else the trip's start.
export function startOfDay(plan, n) {
  const days = planDays(plan);
  for (let k = n - 1; k >= 1; k--) {
    const d = days.find((x) => x.day_no === k), s = (d && stopById(plan, shownVariant(d).stop_id)) || stopForDay(plan, k);
    if (s) return s;
  }
  return plan.trip.start_place;
}
const briefPlace = (p) => (!p ? null : { name: p.place_name || p.name || "", ...(Number.isFinite(p.lat) && Number.isFinite(p.lng) ? { lat: +p.lat.toFixed(4), lng: +p.lng.toFixed(4) } : {}) });
// The preferences' rhythm as averages, plus how the planned days before day n went (easy days, long days, early starts).
function dayRhythm(plan, n) {
  const pr = plan.trip.prefs || {}, wake = toMin(pr.wake || "07:30"), long = pr.drive_normal_min || pr.travel_max_min || null;
  const before = planDays(plan).filter((d) => d.day_no < n).map((d) => ({ n: d.day_no, v: shownVariant(d) }));
  const travel = (v) => v.travel.reduce((s, l) => s + (Number(l.minutes) || 0), 0);
  const easy = before.filter(({ v }) => busyMin(v) <= 120 && travel(v) <= 90).map((x) => x.n);
  const week = before.filter((x) => x.n > n - 8);
  const start = (v) => Math.min(...v.items.map((i) => toMin(i.start_time)).concat(v.travel.map((l) => toMin(l.depart))).filter((m) => m != null));
  return { note: "averages over the trip, not rules",
    easy_day_about_every_days: pr.rest_every_days ?? null, early_start_about_every_days: pr.early_ok_every_days ?? null, long_days_per_week_about: pr.long_days_per_week ?? null,
    days_since_easy_day: easy.length ? n - Math.max(...easy) : before.length ? n - 1 : null,
    long_days_last_7: long ? week.filter(({ v }) => (pr.drive_normal_min ? driveMin(v) : travel(v)) > long).length : null,
    early_starts_last_7: week.filter(({ v }) => start(v) < wake).length };
}
// The route's move on day n (from last night's stop to tonight's): {mode, minutes, how, travel_day_likely}, else null.
function routeLegOfDay(plan, n) {
  const nights = tripNights(plan.trip);
  const from = n > 1 ? routeNight(plan.stops, n - 1) : "start", to = nights == null || n <= nights ? routeNight(plan.stops, n) : "end";
  if (!from || !to || from === to) return null;
  const leg = to === "end" ? plan.trip.end_leg : to.leg;
  if (!leg) return null;
  const how = to !== "end" ? to.arrive_by : null, max = (plan.trip.prefs || {}).travel_max_min;
  return { mode: leg.mode, minutes: leg.minutes, ...(how ? { how } : {}), travel_day_likely: leg.mode !== "drive" && (leg.minutes >= TRAVEL_DAY_MIN || (!!max && leg.minutes > max)) };
}
// What the other days leave of the budget, and for how many days: a day alone can't see that the trip is over it.
function budgetLeft(plan, n, total) {
  const pr = plan.trip.prefs || {}, cur = String(pr.currency || "").toUpperCase();
  if (!pr.budget_pp) return {};
  const others = plan.days.filter((v) => v.day_no !== n), planned = new Set(others.map((v) => v.day_no)).size;
  return { budget_left_pp: Math.round(pr.budget_pp - (costTotals(bookingRows({ ...plan, days: others }), cur)[cur] || 0)), budget_left_days: Math.max(1, total - planned) };
}
// The frame of day n, as Claude gets it in the prompt.
export function dayBrief(plan, n) {
  const t = plan.trip, pr = t.prefs || {}, total = tripDayCount(plan), nights = tripNights(t);
  const tonight = nights == null || n <= nights ? stopForDay(plan, n) : null;
  const sum = (k) => {
    const d = planDays(plan).find((x) => x.day_no === k); if (!d) return null;
    const v = shownVariant(d);
    return { day_no: k, sleeps_at: (stopById(plan, v.stop_id) || {}).place_name || null, items: v.items.map((i) => (i.start_time ? i.start_time + " " : "") + i.title) };
  };
  const used = {}, ref = placeRefs(plan);
  // By name: the list of saved places leaves them out (see notForDay), so an id would say nothing.
  for (const v of plan.days) if (v.day_no !== n) for (const i of v.items) if (i.pin_id) { const x = ref.places.find((y) => y.pinIds.includes(i.pin_id)); used[x ? x.p.place_name : i.title] = v.day_no; }
  return {
    trip: t.name, countries: t.countries, transport: t.transport || "not set", day_no: n, of_days: total || null, date: dayDate(plan, n),
    weekday: dayDate(plan, n) ? new Date(dayDate(plan, n) + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" }) : null,
    travellers: tripTravellers(), notes: pr.notes || null, sleep_preference: pr.sleep || null, skip_categories: pr.skip_categories || [],
    pace: pr.pace || "medium", activity_hours: PACE_HOURS[pr.pace || "medium"], wake: pr.wake || "07:30",
    drive_normal_min: pr.drive_normal_min ?? null, drive_max_min: pr.drive_max_min ?? null, travel_max_min: pr.travel_max_min ?? null,
    rhythm: dayRhythm(plan, n), budget_pp: pr.budget_pp ?? null, ...budgetLeft(plan, n, total), currency: pr.currency || null,
    starts_at: briefPlace(startOfDay(plan, n)),
    sleeps_at: tonight ? { ...briefPlace(tonight), sleep: tonight.sleep || null, kind: tonight.sleep_kind || null } : total && n === total && t.end_place ? { ...briefPlace(t.end_place), trip_ends: true } : null,
    route_leg: routeLegOfDay(plan, n),
    day_before: sum(n - 1), day_after: sum(n + 1), places_used_on_other_days: used,
  };
}
// Who travels: the trip's people by name.
export function tripTravellers() {
  const t = curTrip();
  return t ? t.members.map((u) => (userById(u) || {}).name).filter(Boolean) : [];
}
// The trip's places (one per merged place) with their wishlist verdict.
export function tripPlaces(plan) {
  const trip = curTrip(); if (!trip) return [];
  const view = state.tripView || loadTrip(trip), wish = plan.wish || {};
  const out = [], byId = new Map(state.pins.map((p) => [p.id, p]));
  for (const [id, g] of view) {
    const p = byId.get(id); if (!p) continue;
    out.push({ id, pinIds: g.pinIds, p, verdict: g.pinIds.map((x) => wish[x]).find(Boolean) || null, savedBy: g.savedBy });
  }
  return out;
}
// Short ids for Claude: 8 characters, longer where two of the trip's places share a prefix. Any pin of a merged
// place maps to its short id; ref.find(id) turns Claude's id back into the place.
export function placeRefs(plan) {
  const places = tripPlaces(plan), short = new Map(), byPin = new Map();
  for (const x of places) {
    let n = 8;
    while (n < x.id.length && places.some((y) => y !== x && y.id.startsWith(x.id.slice(0, n)))) n++;
    short.set(x.id, x.id.slice(0, n));
    for (const id of x.pinIds) byPin.set(id, x);
  }
  return {
    places, short: (x) => short.get(x.id),
    pin: (pinId) => { const x = byPin.get(pinId); return x ? short.get(x.id) : String(pinId || "").slice(0, 8); },
    find: (id) => { const k = String(id || "").toLowerCase().trim(); if (k.length < 6) return null; const m = places.filter((x) => x.id.startsWith(k) && short.get(x.id).length <= Math.max(k.length, 8)); return m.length === 1 ? m[0] : null; },
  };
}
// One saved place as the model gets it; far = how far off it is.
export const placeRow = (ref, x, far) => ({ id: ref.short(x), name: x.p.place_name, lat: +x.p.lat.toFixed(4), lng: +x.p.lng.toFixed(4), ...far, category: x.p.category,
  verdict: x.verdict, time_needed: x.p.time_needed || null, saved_by: x.savedBy.map((u) => (userById(u) || {}).name || "someone"), note: x.p.blurb ? clip(x.p.blurb, 140) : null });
// The saved places (short ids) that day n is not to be offered: on another day already (unless this day has it too), of a
// category they skip (unless somebody marked it must or nice), or kept for another day by the outline (taken: place ids).
export function notForDay(plan, n, own, taken) {
  const ref = placeRefs(plan), skips = (plan.trip.prefs || {}).skip_categories || [];
  const has = (v, x) => !!v && v.items.some((i) => i.pin_id && x.pinIds.includes(i.pin_id));
  return new Set(ref.places.filter((x) => !has(own, x) && ((taken && taken.has(x.id)) || (!x.verdict && skips.includes(x.p.category)) || plan.days.some((v) => v.day_no !== n && has(v, x)))).map(ref.short));
}
export function nearbyPlaces(plan, lat, lng, km = 40, limit = 40, without = new Set()) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
  const ref = placeRefs(plan);
  // Musts first, so a crowded area never pushes one out; skip ones never (the model must not plan them).
  return ref.places.filter((x) => x.verdict !== "skip" && !without.has(ref.short(x))).map((x) => ({ x, d: distanceKm({ lat, lng }, x.p) })).filter((o) => o.d <= km)
    .sort((a, b) => Number(b.x.verdict === "must") - Number(a.x.verdict === "must") || a.d - b.d).slice(0, limit)
    .map(({ x, d }) => placeRow(ref, x, { km: Math.round(d) }));
}
// The day's drive as straight segments: its legs' points, else from where it starts to where they sleep.
export function daySegments(plan, n, v) {
  const segs = ((v && v.travel) || []).filter((l) => hasPt(l.from_pt) && hasPt(l.to_pt)).map((l) => [l.from_pt, l.to_pt]);
  if (segs.length) return segs;
  const b = dayBrief(plan, n), a = b.starts_at, z = b.sleeps_at;
  return a && z && hasPt(a) && hasPt(z) ? [[a, z]] : [];
}
// Distance (km) from p to segment a-b, and how far along the whole drive it lies (0..1 per segment, + segment index).
export function offRoute(p, segs) {
  let best = { km: Infinity, at: 0 };
  segs.forEach(([a, b], i) => {
    const kx = 111.32 * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180), ky = 110.57;
    const ax = a.lng * kx, ay = a.lat * ky, bx = b.lng * kx - ax, by = b.lat * ky - ay, px = p.lng * kx - ax, py = p.lat * ky - ay;
    const len = bx * bx + by * by, t = len ? Math.max(0, Math.min(1, (px * bx + py * by) / len)) : 0;
    const km = Math.hypot(px - t * bx, py - t * by);
    if (km < best.km) best = { km, at: i + t };
  });
  return best;
}
// The travellers' saved places along the day's drive (within km of it), in driving order; skip verdicts left out.
export function placesAlong(plan, n, v, km = 20, limit = 30, without = new Set()) {
  const segs = daySegments(plan, n, v);
  if (!segs.length) return [];
  const ref = placeRefs(plan);
  return ref.places.filter((x) => hasPt(x.p) && x.verdict !== "skip" && !without.has(ref.short(x))).map((x) => ({ x, o: offRoute(x.p, segs) })).filter(({ o }) => o.km <= km)
    .sort((a, b) => a.o.at - b.o.at).slice(0, limit)
    .map(({ x, o }) => placeRow(ref, x, { km_off_route: Math.round(o.km) }));
}
export const longDriveThin = (v) => !!v && driveMin(v) >= LONG_DRIVE_MIN && busyMin(v) < THIN_BUSY_MIN;
// A planned day as the model gets it back, in the shape it answers in: what is empty is left out, and so is a leg's point
// that is an item's own.
const filled = (o) => Object.fromEntries(Object.entries(o).filter(([, x]) => x != null && x !== false && x !== ""));
export const compactVariant = (v, ref) => {
  const known = (name, p) => v.items.some((i) => hasPt(i) && distanceKm(i, p) < 0.05 && (samePlaceName(i.title, name) || samePlaceName(i.place_name, name)));
  const pt = (name, p) => (hasPt(p) && !known(name, p) ? p : null);
  return {
    items: v.items.map((i) => filled({ start_time: i.start_time, minutes: i.minutes, title: i.title, kind: i.kind, ...(i.pin_id ? { place_id: ref ? ref.pin(i.pin_id) : i.pin_id } : { place_name: i.place_name, lat: i.lat, lng: i.lng }),
      optional: i.optional, ...(i.cost != null ? { cost: i.cost, currency: i.currency } : {}), ...(i.book_ahead ? { book_ahead: true, book_note: i.book_note } : {}), booked: i.booked })),
    travel: v.travel.map((l) => filled({ from: l.from, to: l.to, mode: l.mode, minutes: l.minutes, ...(l.depart ? { depart: l.depart, arrive: l.arrive, line: l.line } : {}),
      ...(l.cost != null ? { cost: l.cost, currency: l.currency } : {}), ...(l.book_ahead ? { book_ahead: true, book_note: l.book_note } : {}), booked: l.booked, from_pt: pt(l.from, l.from_pt), to_pt: pt(l.to, l.to_pt) })),
    tips: v.tips,
  };
};
