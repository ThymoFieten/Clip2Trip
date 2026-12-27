/** Changing the route by hand: stops, nights, dates. */
import { clip } from "../base/values.js";
import { uuid4 } from "../base/dates-ids.js";
import { state } from "../base/state.js";
import { geocodeRows } from "../reels/locate.js";
import { PHASES, curPlan } from "./model.js";
import { canPlan, clone, loadPlan } from "./store.js";
import { checkEstLegs, routedLeg, patchTrip, tripPlan, writeDay } from "./sync.js";
import { tripPlaces, dayDate } from "./day-brief.js";
import { hasPt, samePt, MAX_STOP_NIGHTS, MAX_STOPS } from "./route-draft.js";
import { stopsKey } from "./route-save.js";
import { learnTripHours } from "./facts.js";
import { samePlaceName } from "../plan-screens/timeline.js";
import { renderAll } from "../screens/top-bar.js";

// At the computer: time the route's estimated driving legs (saved on a phone) and write them in one trip write.
let routeChecking = false;
export async function checkRouteLegs(plan) {
  if (routeChecking || state.mode !== "sql" || !state.mcp || !plan || !canPlan()) return 0;
  const open = (l) => l && l.est && l.mode === "drive" && hasPt(l.from_pt) && hasPt(l.to_pt);
  const legs = plan.stops.filter((s) => !s.arrive_by).map((s) => s.leg).concat([plan.trip.end_leg]).filter(open);
  if (!legs.length) return 0;
  routeChecking = true;
  try {
    const found = [];
    for (const l of legs) {
      const r = await routedLeg(l, "drive");
      if (r) found.push({ l, minutes: r.minutes, km: r.km == null ? l.km : Math.round(r.km) });
    }
    if (!found.length) return 0;
    const fix = (leg) => { const f = leg && found.find((y) => samePt(y.l.from_pt, leg.from_pt) && samePt(y.l.to_pt, leg.to_pt)); if (f) Object.assign(leg, { minutes: f.minutes, km: f.km, est: false }); };
    const body = await patchTrip(plan.trip.id, (b) => { for (const s of b.stops || []) fix(s.leg); fix(b.end_leg); });
    const fresh = tripPlan(body);
    plan.stops = fresh.stops; plan.trip.end_leg = fresh.trip.end_leg;
    return found.length;
  } catch (e) { console.warn("Checking the route's travel times failed", e); return 0; }
  finally { routeChecking = false; }
}
// Load the open trip's plan and show it; then time what is still an estimate and look up opening days, and show that too.
export async function openTripPlan() {
  await loadPlan(); renderAll();
  const days = await checkEstLegs(curPlan()), route = await checkRouteLegs(curPlan()), hours = await learnTripHours(curPlan());
  if (days + route + hours) renderAll();
}
// The board's working copy for the open trip (null while nothing is changed).
export function routeEdit(plan) { const r = state.planUi && state.planUi.route; return r && r.tripId === plan.trip.id ? r : null; }
export function boardStops(plan) { const r = routeEdit(plan); return r ? r.stops : plan.stops; }
export function boardEndLeg(plan) { const r = routeEdit(plan); return r ? r.endLeg : plan.trip.end_leg; }
export function editRoute(plan, change) {
  const ui = state.planUi;
  if (!routeEdit(plan)) ui.route = { tripId: plan.trip.id, stops: clone(plan.stops), endLeg: plan.trip.end_leg ? clone(plan.trip.end_leg) : null, ask: null, base: stopsKey(plan.stops) };
  change(ui.route);
}
export function stepNights(plan, i, d) { editRoute(plan, (r) => { const s = r.stops[i]; if (s) s.nights = Math.max(0, Math.min(MAX_STOP_NIGHTS, (s.nights || 0) + d)); }); }
export function moveStop(plan, i, d) { editRoute(plan, (r) => { const j = i + d; if (j < 0 || j >= r.stops.length) return; [r.stops[i], r.stops[j]] = [r.stops[j], r.stops[i]]; }); }
export function removeStop(plan, i) { editRoute(plan, (r) => { r.stops.splice(i, 1); }); }
// A place by name: one of the trip's saved places, else (at the computer) OpenStreetMap. {place_name, lat, lng, country}
async function findPlace(plan, name) {
  const hit = tripPlaces(plan).map((x) => x.p).find((p) => samePlaceName(p.place_name, name) && hasPt(p));
  if (hit) return { place_name: hit.place_name, lat: hit.lat, lng: hit.lng, country: hit.country };
  if (state.mode === "sql" && state.mcp) {
    const cc = (plan.trip.countries || [])[0] || "";
    const c = (await geocodeRows(name, cc)).find((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng));
    if (c) return { place_name: name, lat: c.lat, lng: c.lng, country: c.cc || cc || null };
  }
  throw { code: "plain", message: state.mode === "sql" ? `Couldn't find “${name}” on the map.` : `“${name}” isn't one of the trip's saved places. Looking up other places needs the computer.` };
}
// Add a stop by name (see findPlace).
export async function addStop(plan, q) {
  const name = String(q || "").trim();
  if (!name) return null;
  if (boardStops(plan).length >= MAX_STOPS) throw { code: "plain", message: `A route has at most ${MAX_STOPS} stops.` };
  const at = await findPlace(plan, name);
  const st = { id: uuid4(), ...at, nights: 1, sleep: null, sleep_kind: null, arrive_by: null, note: null, leg: null };
  editRoute(plan, (r) => r.stops.push(st));
  return st;
}
// The trip frame: dates, where it starts and ends, how they get around. f = {start_date, end_date, start, end, transport}
// (start/end: a place name; "" clears it; unchanged names keep their point). One trip write; phase frame → prefs.
export const TRANSPORTS = ["campervan", "car", "public", "mixed"], MAX_TRIP_NIGHTS = 120;
export async function saveFrame(plan, f) {
  const t = plan.trip, ymd = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !Number.isNaN(Date.parse(v)) ? String(v) : null);
  const sd = ymd(f.start_date), ed = ymd(f.end_date);
  if ((f.start_date && !sd) || (f.end_date && !ed)) throw { code: "plain", message: "Dates need the form YYYY-MM-DD." };
  if (!!sd !== !!ed) throw { code: "plain", message: "Give both dates, or neither." };
  if (sd && !(Date.parse(ed) > Date.parse(sd))) throw { code: "plain", message: "The last day comes after the first." };
  if (sd && (Date.parse(ed) - Date.parse(sd)) / 86400000 > MAX_TRIP_NIGHTS) throw { code: "plain", message: `A trip has at most ${MAX_TRIP_NIGHTS} nights.` };
  const planned = plan.days.reduce((m, d) => (d.items.length ? Math.max(m, d.day_no) : m), 0), shifted = !!t.start_date && !!sd && t.start_date !== sd;
  if (sd && planned > (Date.parse(ed) - Date.parse(sd)) / 86400000 + 1) throw { code: "plain", message: `Day ${planned} is already planned; the dates must cover it.` };
  const place = async (q, had) => {
    if (q && typeof q === "object") { // a picked suggestion: its own point, no lookup
      const name = clip(String(q.name || "").trim(), 120);
      if (!name) return null;
      if (hasPt(q)) return { name, lat: q.lat, lng: q.lng, country: q.country || null };
      q = name;
    }
    const name = String(q || "").trim();
    if (!name) return null;
    if (had && samePlaceName(had.name, name) && hasPt(had)) return had;
    const p = await findPlace(plan, name);
    return { name: p.place_name, lat: p.lat, lng: p.lng, country: p.country };
  };
  const sp = await place(f.start, t.start_place), ep = await place(f.end, t.end_place);
  const tr = TRANSPORTS.includes(f.transport) ? f.transport : null;
  const body = await patchTrip(t.id, (b) => {
    b.start_date = sd; b.end_date = ed; b.start_place = sp; b.end_place = ep; b.transport = tr;
    if (b.phase === "frame" || !PHASES.includes(b.phase)) b.phase = "prefs";
  });
  const fresh = tripPlan(body);
  const latest = curPlan(); // another save's snapshot can have replaced the plan meanwhile
  for (const p of latest && latest !== plan && latest.trip.id === t.id ? [plan, latest] : [plan]) Object.assign(p.trip, { start_date: fresh.trip.start_date, end_date: fresh.trip.end_date, start_place: fresh.trip.start_place, end_place: fresh.trip.end_place, transport: fresh.trip.transport, phase: fresh.trip.phase });
  if (shifted) await recheckDates(latest && latest.trip.id === t.id ? latest : plan);
  return plan.trip;
}
// The trip starts on another day: every planned day falls on another date and often another weekday. The plan stays, the
// day asks for a look. A day that already asks for something else keeps that question.
async function recheckDates(plan) {
  for (const n of [...new Set(plan.days.filter((d) => d.items.length).map((d) => d.day_no))]) {
    try {
      await writeDay(plan, n, (copies) => { for (const c of copies) { c.date = dayDate(plan, n); if (!c.recheck) c.recheck = "The trip's dates changed, so this day is on another date. Check opening days, bookings and timetables."; } });
    } catch (e) { console.warn(`Marking day ${n} for a re-check failed`, e); }
  }
}
