/** What the model says about a trip, held against sources: timetables for rides, OpenStreetMap for opening days. */
import { SERVER } from "../base/constants.js";
import { countryAt } from "../base/countries.js";
import { state } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { toMin, fmtMin, checkDay } from "../daycheck.js";
import { fold, pickCandidate } from "../geomatch.js";
import { geocodeRows } from "../reels/locate.js";
import { toolValue } from "../screens/update.js";
import { fmtDay, dayPrefs } from "./day.js";
import { tripPlaces, dayDate } from "./day-brief.js";
import { hasPt } from "./route-draft.js";
import { openOn } from "./hours.js";

// ---------- Rides: trains, buses and ferries by their timetable, flights by the distance ----------
const RIDES = [["train", /\b(train|rail|railway|shinkansen|metro|subway|underground|tram)\b/], ["bus", /\b(bus|coach)\b/], ["ferry", /\b(ferry|boat)\b/], ["transit", /\b(transit|public transport)\b/], ["flight", /\b(flight|plane|fly)\b/]];
const IS = { train: /rail|train|long_distance|suburban|subway|metro|tram|funicular/, bus: /bus|coach/, ferry: /ferry/, transit: /./ };
// What kind of ride a leg is ("train", "bus", "ferry", "transit", "flight"), or null: nothing with a timetable.
export const rideKind = (mode) => (RIDES.find(([, re]) => re.test(String(mode || "").toLowerCase())) || [null])[0];
// The longest ride of an option says what it is: a metro to the pier doesn't make it a train.
const mainRide = (o) => (o.legs || []).filter((l) => l.mode !== "walk").sort((a, b) => b.minutes - a.minutes)[0];
const clockOf = (t) => String(t || "").slice(11, 16);
const LOOK_FROM = 5, NEAR_MIN = 90, STATION_WALK = 15; // minutes: from how long before the planned departure to look, how far off a ride may leave, and a walk that is only the way to the platform
const hhmm = (m) => fmtMin(((m % 1440) + 1440) % 1440);
// An option as the plan writes it: it departs when the ride does, not when they leave for the platform.
function rideOf(o) {
  const at = toMin(clockOf(o.depart)), first = o.legs.find((l) => l.mode !== "walk"), wait = (((toMin(first.depart) ?? at) - at) + 1440) % 1440;
  const walk = wait <= STATION_WALK ? wait : 0;
  return { depart: hhmm(at + walk), arrive: clockOf(o.arrive), minutes: Math.round(Number(o.minutes)) - walk, line: mainRide(o).line || null };
}
const offBy = (o, at) => { const d = toMin(o.depart) - at; return d < 0 ? -2 * d : d; }; // rather later than earlier
// The timetable for a leg on a date: { options: [{ depart, arrive, minutes, line }], sample }, or null when there is none for it.
// sample: that date's timetable isn't out, these are from the same weekday soon. Asked once per leg.
export async function lookUpRide(l, kind, date) {
  if (!IS[kind] || !date || state.mode !== "sql" || !state.mcp || !hasPt(l.from_pt) || !hasPt(l.to_pt)) return null;
  const at = toMin(l.depart), from = at == null ? 9 * 60 : Math.max(0, at - LOOK_FROM);
  const known = (state.rides ||= new Map()), key = JSON.stringify([kind, l.from_pt, l.to_pt, date, from]);
  if (known.has(key)) return known.get(key);
  const ask = async (min) => {
    const r = toolValue(await state.mcp.callTool(SERVER, "travel_time", { points: [l.from_pt, l.to_pt], mode: "transit", time: `${date}T${fmtMin(min)}` }, { cache: false })) || {};
    const leg = (Array.isArray(r.legs) && r.legs[0]) || {}, day = leg.date || date;
    const options = (leg.options || []).filter((o) => o && Number(o.minutes) > 0 && mainRide(o) && IS[kind].test(mainRide(o).mode) && String(o.depart).startsWith(day)).map(rideOf);
    return { options, sample: leg.sample === true };
  };
  let { options, sample } = await ask(from);
  // None soon after: maybe one left shortly before. Then the list has both, so what it says about the day is right.
  if (at != null && !sample && !options.some((o) => offBy(o, at) <= NEAR_MIN)) options = (await ask(Math.max(0, at - 2 * NEAR_MIN))).options.concat(options).filter((o, i, all) => all.findIndex((x) => x.depart === o.depart) === i);
  const found = options.length ? { options, sample } : null;
  known.set(key, found);
  return found;
}
const quickest = (options) => options.reduce((a, b) => (b.minutes < a.minutes ? b : a));
const later = (clock, min) => hhmm(toMin(clock) + min);
// How long after its departure a ride arrives by the clocks there: not its minutes when the time zone changes on the way.
const byClock = (o) => toMin(o.arrive) - toMin(o.depart);
// Puts the timetable's ride into the leg. Gives what doesn't fit, in words, or null. keepTime (a day they accepted): the
// departure they planned with stays, also when the timetable has another one.
export function applyRide(l, ride, keepTime) {
  const at = toMin(l.depart), take = (o) => { l.minutes = o.minutes; l.est = false; l.timetable = ride.sample ? "sample" : "exact"; };
  if (at == null) { take(quickest(ride.options)); return null; }
  if (ride.sample) { // how long it takes is known, when it leaves on their date isn't
    const o = quickest(ride.options);
    take(o); l.arrive = later(l.depart, byClock(o));
    return null;
  }
  const o = ride.options.reduce((a, b) => (offBy(b, at) < offBy(a, at) ? b : a)), name = `The ${l.mode}${l.to ? " to " + l.to : ""}`;
  if (offBy(o, at) > NEAR_MIN) { l.timetable = "odd"; return `${name} doesn't leave around ${l.depart}: the timetable has ${ride.options.slice(0, 3).map((x) => x.depart).join(", ")}`; }
  if (keepTime && Math.abs(toMin(o.depart) - at) > 10) { take(o); l.timetable = "odd"; l.arrive = later(l.depart, byClock(o)); return `${name} leaves at ${o.depart} by the timetable, not at ${l.depart}`; }
  take(o); l.depart = o.depart; l.arrive = o.arrive; if (o.line) l.line = o.line;
  return null;
}
// The route's rides between stops: how long they take by the timetable of the day they leave. Changes x.leg of routeLegs' rows; gives those.
export async function timeRouteRides(t, stops, legs) {
  const done = [];
  for (const x of legs) {
    const by = rideKind(x.by);
    if (x.leg.mode !== "transit" || !x.leg.est || by === "flight" || !t.start_date) continue;
    const nights = stops.slice(0, x.stop ? stops.indexOf(x.stop) : stops.length).reduce((n, s) => n + (s.nights || 0), 0);
    try {
      const ride = await lookUpRide({ ...x.leg, depart: null }, by || "transit", new Date(Date.parse(t.start_date) + nights * 86400000).toISOString().slice(0, 10));
      if (ride) { x.leg = { ...x.leg }; applyRide(x.leg, ride); done.push(x); }
    } catch (e) { console.warn("Looking up a timetable failed; the leg stays an estimate", e); }
  }
  return done;
}
// No free source has flight schedules. The distance does say what can't be: a flight shorter than the way takes in the air.
export function fixFlight(l) {
  if (!hasPt(l.from_pt) || !hasPt(l.to_pt)) return null;
  const air = Math.round((distanceKm(l.from_pt, l.to_pt) / 800 * 60 + 30) / 5) * 5; // as flightEstimate in lib/local/plan.ts
  if (!(l.minutes < air * 0.75)) return null;
  const was = l.minutes;
  l.minutes = air;
  if (toMin(l.arrive) != null) l.arrive = later(l.arrive, air - was);
  return `The flight${l.to ? " to " + l.to : ""} takes about ${air} min in the air, not ${was}`;
}
// What a ride's time rests on, for its row. Nothing for what is booked: that is on their ticket.
export function rideNote(l) {
  const kind = rideKind(l.mode);
  if (!kind || l.booked) return null;
  return l.timetable === "exact" ? "by the timetable" : l.timetable === "sample" ? "usual timetable: check your date" : l.timetable === "odd" ? "not in the timetable: check the time" : l.est ? (kind === "flight" ? "estimate: check the flight" : "estimate: check the timetable") : null;
}

// ---------- Opening days ----------
// A walk, a beach or a town has no opening hours worth a question.
const HAS_HOURS = new Set(["activity", "food", "viewpoint", "other"]), HERE_KM = 1, MAX_HOURS_ASKS = 40;
const spotKey = (p) => `${fold(p.place_name) || p.place_name}|${Number(p.lat).toFixed(3)},${Number(p.lng).toFixed(3)}`;
// The opening hours in a lookup's answer for this place. A café inside the museum has hours of its own: the row has to be the
// one the place itself was matched to, or have exactly the same name.
export function hoursIn(p, rows) {
  const place = { name: p.place_name, country: p.country, lat: p.lat, lng: p.lng, category: p.category };
  const best = pickCandidate(place, rows, HERE_KM), own = pickCandidate(place, rows.filter((r) => r.hours), HERE_KM);
  if (!best || !own) return null;
  const names = (r) => [r.name, ...(r.names || [])].map(fold).filter(Boolean);
  return own.hours === best.hours || names(own).some((n) => n === fold(p.place_name) || names(best).includes(n)) ? own.hours : null;
}
export const keepHours = (p, hours) => { (state.hours ||= new Map()).set(spotKey(p), hours || null); };
// undefined: never looked up; null: looked up, not on OpenStreetMap.
export const hoursOf = (p) => (state.hours && hasPt(p) && p.place_name ? state.hours.get(spotKey(p)) : undefined);
// Looks up the opening hours of these places (pins), one after the other; each is asked once.
export async function learnHours(pins, signal) {
  if (state.mode !== "sql" || !state.mcp) return 0;
  let asked = 0;
  for (const p of pins) {
    if (asked >= MAX_HOURS_ASKS || (signal && signal.aborted)) break;
    if (!hasPt(p) || !p.place_name || !HAS_HOURS.has(p.category) || hoursOf(p) !== undefined) continue;
    asked++;
    const cc = p.country || countryAt(p.lat, p.lng) || "";
    try { keepHours(p, hoursIn({ ...p, country: cc }, await geocodeRows(p.place_name, cc, true))); }
    catch (e) { console.warn("Looking up opening hours failed", e); }
  }
  return asked;
}
// true: shut all that day; false: open; null: not known.
export function shutOn(p, date) {
  const hours = date ? hoursOf(p) : null, open = hours ? openOn(hours, date) : null;
  return open == null ? null : !open;
}
const pinOf = (it) => (it.pin_id && state.pins.find((p) => p.id === it.pin_id)) || it;
// The items of a day that are shut on its date, as text.
export const shutItems = (v, date) => v.items.filter((it) => !it.booked && shutOn(pinOf(it), date) === true)
  .map((it) => `"${it.title}" is closed on ${fmtDay(date)} (opening hours on OpenStreetMap)`);
// Everything to check about a planned day: does it fit, and is what is on it open.
export const dayWarnings = (plan, v) => checkDay(v.items, v.travel, dayPrefs(v, plan.trip.prefs || {})).concat(shutItems(v, dayDate(plan, v.day_no)));
// A saved place on a day whose opening days could not be found: its row says so.
export const hoursUnknown = (it) => !!it.pin_id && hoursOf(pinOf(it)) === null && ["activity", "food"].includes(pinOf(it).category);
// The trip's places, those on a day and the musts first: for days made earlier or changed by hand, and so that Build days needn't wait.
export async function learnTripHours(plan) {
  if (!plan) return 0;
  const on = new Set(plan.days.flatMap((v) => v.items.map((i) => i.pin_id).filter(Boolean)));
  const first = (x) => (x.pinIds.some((id) => on.has(id)) ? 0 : x.verdict === "must" ? 1 : 2);
  return learnHours(tripPlaces(plan).filter((x) => x.verdict !== "skip").sort((a, b) => first(a) - first(b)).map((x) => x.p));
}
