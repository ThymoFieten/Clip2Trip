/** The model drafts a route: legs, the question and the checks. */
import { SERVER } from "../base/constants.js";
import { clip, num } from "../base/values.js";
import { countryAt } from "../base/countries.js";
import { uuid4 } from "../base/dates-ids.js";
import { state } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { aiName } from "../reels/ai-messages.js";
import { pickCandidate } from "../geomatch.js";
import { geocodeRows } from "../reels/locate.js";
import { tripNights, fmtDur, planDays, shownVariant } from "./day.js";
import { tripPlaces, tripTravellers } from "./day-brief.js";
import { askJson } from "./day-draft.js";
import { routeImpact } from "./route-save.js";
import { timeRouteRides } from "./facts.js";
import { samePlaceName, placeKey } from "../plan-screens/timeline.js";
import { toolValue } from "../screens/update.js";

// ---------- Route board ----------
// The route = stops in order (where the travellers sleep, nights each) between the trip's start and end. Each stop
// carries `leg`, getting there from the point before; the trip carries `end_leg`. A leg is routed (est: false) when
// the computer timed it, else estimated from the straight line. Edits happen on a working copy (ui.route) and are
// saved in one write; Claude proposes a route plus at most two alternatives, which load into the working copy.
export const ROUTE_TIER = "default", MAX_STOPS = 30, MAX_ROUTE_OPTIONS = 3, MAX_STOP_NIGHTS = 30;
export const LEG_KMH = { drive: 65, transit: 45, bike: 15, walk: 4.5, flight: 500 };
export const legMode = (t) => (t === "public" ? "transit" : "drive");
export const hasPt = (p) => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
export const samePt = (a, b) => hasPt(a) && hasPt(b) && distanceKm(a, b) < 0.5;
// Straight line × 1.3 at a mode's speed, plus 10 minutes; flights door to door (+3 h).
export function estLeg(a, b, mode) {
  const km = Math.round(distanceKm(a, b) * 1.3), m = LEG_KMH[mode] ? mode : "drive";
  return { mode: m, km, minutes: Math.max(5, Math.round((km / LEG_KMH[m]) * 60) + (m === "flight" ? 180 : 10)), est: true, from_pt: { lat: a.lat, lng: a.lng }, to_pt: { lat: b.lat, lng: b.lng } };
}
// The route's legs as shown: a stored leg while its two ends are unchanged, else an estimate. [{from, to, leg, stop}]
// (stop = the stop the leg arrives at, null for the end; by = the stop's "getting there" note: a ferry, train or
// flight described in words, which no driving estimate or check replaces).
export function routeLegs(trip, stops, endLeg) {
  const pts = [];
  if (hasPt(trip.start_place)) pts.push({ name: trip.start_place.name, lat: trip.start_place.lat, lng: trip.start_place.lng, stop: null, start: true });
  for (const s of stops) if (hasPt(s)) pts.push({ name: s.place_name, lat: s.lat, lng: s.lng, stop: s });
  if (hasPt(trip.end_place)) pts.push({ name: trip.end_place.name, lat: trip.end_place.lat, lng: trip.end_place.lng, stop: null, end: true });
  const out = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], had = b.end ? endLeg : b.stop.leg;
    if (samePt(a, b) && !had) continue; // starting and ending in the same town: no leg
    const ok = had && samePt(had.from_pt, a) && samePt(had.to_pt, b);
    out.push({ from: a.name, to: b.name, leg: ok ? had : estLeg(a, b, legMode(trip.transport)), stop: b.stop, by: (b.stop && b.stop.arrive_by) || null });
  }
  return out;
}
// What doesn't fit: nights vs the dates, long drives, planned days losing their stop, musts far from the route.
export function routeWarnings(plan, stops, endLeg) {
  const out = [], t = plan.trip, pr = t.prefs || {}, nights = tripNights(t);
  const used = stops.reduce((n, s) => n + (s.nights || 0), 0);
  if (nights != null && used < nights) out.push(`${nights - used} night${nights - used === 1 ? "" : "s"} not placed yet (${used} of ${nights}).`);
  if (nights != null && used > nights) out.push(`${used - nights} night${used - nights === 1 ? "" : "s"} too many (${used} of ${nights}).`);
  for (const r of routeLegs(t, stops, endLeg)) {
    if (r.leg.mode !== "drive" || (r.by && r.leg.est)) continue;
    if (pr.drive_max_min && r.leg.minutes > pr.drive_max_min) out.push(`${r.from} → ${r.to}: ${r.leg.est ? "~" : ""}${fmtDur(r.leg.minutes)} driving, over your long-day limit (${fmtDur(pr.drive_max_min)}).`);
    else if (pr.drive_normal_min && r.leg.minutes > pr.drive_normal_min) out.push(`${r.from} → ${r.to}: ${r.leg.est ? "~" : ""}${fmtDur(r.leg.minutes)} driving, more than a normal day (${fmtDur(pr.drive_normal_min)}).`);
  }
  const ids = new Set(stops.map((s) => s.id)), lost = new Set();
  for (const d of plan.days) if (d.stop_id && !ids.has(d.stop_id) && d.items.length) lost.add(d.day_no);
  if (lost.size) out.push(`Day${lost.size > 1 ? "s" : ""} ${[...lost].sort((a, b) => a - b).join(", ")} slept at a stop that is gone; ${lost.size > 1 ? "they keep their plans" : "it keeps its plan"} but no stop for the night.`);
  const moved = routeImpact(plan, plan.stops, stops);
  if (moved.length) out.push(`Planned day${moved.length > 1 ? "s" : ""} ${moved.map((x) => x.day_no).join(", ")} no longer fit${moved.length > 1 ? "" : "s"} the route: ${moved.length > 1 ? "they keep their plans" : "it keeps its plan"} and ${moved.length > 1 ? "ask" : "asks"} you after saving.`);
  const pts = stops.filter(hasPt);
  if (pts.length) for (const x of tripPlaces(plan)) {
    if (x.verdict !== "must" || !hasPt(x.p)) continue;
    const km = Math.min(...pts.map((s) => distanceKm(s, x.p)));
    if (km > 60) out.push(`${x.p.place_name} (must) is ${Math.round(km)} km from the nearest stop.`);
  }
  return out;
}
// The trip's places grouped into areas (~35 km), musts first: what the route has to reach.
function wishAreas(plan, limit = 40) {
  const rank = { must: 0, nice: 1 }, areas = [];
  const places = tripPlaces(plan).filter((x) => hasPt(x.p)).sort((a, b) => (rank[a.verdict] ?? 2) - (rank[b.verdict] ?? 2));
  for (const x of places) {
    let a = areas.find((y) => distanceKm(y, x.p) <= 35);
    if (!a) areas.push(a = { name: x.p.place_name, lat: x.p.lat, lng: x.p.lng, must: [], nice: [], open: [], skip: 0 });
    if (x.verdict === "skip") a.skip++; else a[x.verdict === "must" ? "must" : x.verdict === "nice" ? "nice" : "open"].push(x.p.place_name);
  }
  return areas.filter((a) => a.must.length + a.nice.length + a.open.length).sort((a, b) => b.must.length - a.must.length || b.nice.length + b.open.length - a.nice.length - a.open.length).slice(0, limit)
    .map((a) => ({ area: a.name, lat: +a.lat.toFixed(4), lng: +a.lng.toFixed(4), must: a.must.slice(0, 6), nice: a.nice.slice(0, 6), undecided: a.open.length, ...(a.skip ? { skip: a.skip } : {}) }));
}
const briefStop = (s) => ({ place_name: s.place_name, lat: s.lat, lng: s.lng, nights: s.nights, ...(s.sleep ? { sleep: s.sleep } : {}), ...(s.leg ? { leg_minutes: s.leg.minutes, leg_mode: s.leg.mode } : {}) });
function routeBrief(plan) {
  const t = plan.trip, pr = t.prefs || {}, at = (id) => (plan.stops.find((s) => s.id === id) || {}).place_name;
  const planned = planDays(plan).filter((d) => shownVariant(d).items.length).map((d) => ({ day_no: d.day_no, sleeps_at: at(shownVariant(d).stop_id) || null,  }));
  return { trip: t.name, countries: t.countries, start_date: t.start_date, end_date: t.end_date, nights_available: tripNights(t),
    start_place: t.start_place, end_place: t.end_place, transport: t.transport, pace: pr.pace || "medium", drive_normal_min: pr.drive_normal_min || null, drive_max_min: pr.drive_max_min || null, long_days_per_week_about: pr.long_days_per_week ?? null,
    skip_categories: pr.skip_categories || [], sleep_preference: pr.sleep || null, budget_pp: pr.budget_pp ?? null, currency: pr.currency || null,
    travellers: tripTravellers(), notes: pr.notes || null, current_route: plan.stops.map(briefStop), days_planned: planned };
}
const compactRoute = (o) => ({ label: o.label, stops: o.stops.map(briefStop) });
// The prompt (the route rules). o: {routed, previous: [options], asks, inline: {brief, areas}}.
function routePrompt(o) {
  const L = ["You plan the route of a trip for travellers who saved places from Instagram reels: the order of the areas and the nights per stop (where they sleep). One person plans; you propose, they decide.",
    "Trip: " + JSON.stringify(o.inline.brief), "Areas with saved places: " + JSON.stringify(o.inline.areas)];
  L.push("Rules:",
    "- Start at start_place and end at end_place. The nights of all stops add up to nights_available exactly (when known). A stop with 0 nights is a place passed on the way; use it rarely.",
    "- Reach the areas with musts; add nice ones when the route passes; never route for a 'skip'. Two or more nights where there is a lot to do or after a long drive.",
    "- Driving: keep legs under drive_normal_min; longer ones (up to drive_max_min) about long_days_per_week_about times a week on average: two close together is fine when the route needs it, with shorter legs around them. Over drive_max_min only when there is no other way, and say so in the trade-off.",
    "- Public transport: pick stops near stations, plan around few departures on rural routes, estimate and say so. Long distances: compare with a flight (door to door) and say which wins.",
    "- Keep the stops where planned days sleep (same name) unless asked otherwise.",
    "- Give the best route, plus at most two alternatives only when there is a real choice (loop direction, which region first, fly or go overland, skip an area to gain nights), each with its trade-off in one line.",
    "- leg_mode and leg_minutes = getting to that stop from the point before (end_leg: from the last stop to end_place), estimated by you." + (o.routed ? " The map times the driving legs: give those only leg_mode, no minutes, unless arrive_by says how they get there." : ""),
    "- sleep_preference and notes are the travellers' own words: follow them.",
    "- sleep: where they sleep (campsite, hostel, town); sleep_kind one of camp, hut, hostel, hotel, motel, bnb, apartment, freedom; arrive_by e.g. \"train 08:10 → 11:55\" or \"flight, ~4 h door to door\". Say \"check\" for anything that may be out of date.");
  if (o.previous) L.push("Your previous proposal: " + JSON.stringify(o.previous.map(compactRoute)));
  const asks = (o.asks || []).filter(Boolean).map((a) => clip(a, 300));
  if (asks.length > 1 && o.previous) L.push("Earlier wishes for the route, which still apply: " + asks.slice(0, -1).join(" / "));
  if (asks.length) L.push(o.previous ? "Change it as asked now: " + asks[asks.length - 1] : "The planner's wishes for the route: " + asks.join(" / "));
  L.push('Reply with ONLY one JSON object on one line, leaving out each field that doesn\'t apply (never write null or ""): {"summary":"one line","options":[{"label":"short name","tradeoff":"one line","stops":[{"place_name":"...","lat":0,"lng":0,"country":"<two-letter code>","nights":2,"sleep":"...","sleep_kind":"camp","arrive_by":"...","note":"...","leg_mode":"drive|transit|bike|walk|flight","leg_minutes":0}],"end_leg":{"mode":"drive","minutes":0}}]}. The first option is your pick.');
  return L.join("\n");
}
// Claude sometimes writes the word "null" instead of null: such text counts as empty.
export const NULLISH = /^\s*(null|undefined|none|n\/a)?\s*$/i;
export const ctext = (v, max) => (v == null || NULLISH.test(String(v)) ? null : clip(String(v).trim(), max));
const SLEEP_KINDS = ["camp", "hut", "hostel", "hotel", "motel", "bnb", "apartment", "freedom"];
// Claude's answer → route options the board can load. Stops keep the id of the stop they replace (same name, or
// within 5 km), so planned days stay linked. Returns {options:[{label, tradeoff, stops, endLeg, warnings}], problems, summary}.
function checkRoute(plan, raw, routed) {
  const problems = [], options = [], cur = plan.stops, t = plan.trip;
  const list = raw && typeof raw === "object" && Array.isArray(raw.options) ? raw.options : [];
  if (!list.length) return { options, problems: [`${aiName()}'s answer had no route.`], summary: null };
  const mkLeg = (minutes, km, mode, est, a, b) => {
    const m = num(minutes);
    // Only how, not how long: an estimate, which finishRoute replaces when the computer can time it.
    if (!(m > 0) && LEG_KMH[String(mode || "").toLowerCase()] && hasPt(a) && hasPt(b) && !samePt(a, b)) return estLeg(a, b, String(mode).toLowerCase());
    if (!(m > 0) || !hasPt(a) || !hasPt(b)) return null;
    const md = ["drive", "transit", "bike", "walk", "flight"].includes(String(mode || "").toLowerCase()) ? String(mode).toLowerCase() : legMode(t.transport);
    return { mode: md, minutes: Math.round(m), km: num(km) != null ? Math.round(num(km)) : null, est: routed ? est !== false : true, from_pt: { lat: a.lat, lng: a.lng }, to_pt: { lat: b.lat, lng: b.lng } };
  };
  for (const [oi, o] of list.slice(0, MAX_ROUTE_OPTIONS).entries()) {
    if (!o || typeof o !== "object" || !Array.isArray(o.stops)) { problems.push(`Option ${oi + 1} had no stops.`); continue; }
    const taken = new Set(), stops = [];
    let prev = hasPt(t.start_place) ? t.start_place : null;
    for (const s of o.stops.slice(0, MAX_STOPS)) {
      const name = ctext(s && s.place_name, 120) || "", lat = num(s && s.lat), lng = num(s && s.lng);
      if (!name || lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) { problems.push(`${name || "A stop"} had no point on the map; left out.`); continue; }
      let nights = num(s.nights);
      if (nights == null || nights < 0) nights = 1;
      if (nights !== Math.round(nights) || nights > MAX_STOP_NIGHTS) { nights = Math.min(MAX_STOP_NIGHTS, Math.round(nights)); problems.push(`${name}: nights rounded to ${nights}.`); }
      const pt = { lat, lng };
      const same = cur.find((c) => !taken.has(c.id) && (samePlaceName(c.place_name, name) || (hasPt(c) && distanceKm(c, pt) <= 5)));
      if (same) taken.add(same.id);
      const st = { id: same ? same.id : uuid4(), place_name: name, lat, lng, country: s.country ? clip(String(s.country).toUpperCase(), 2) : (same && same.country) || null, nights,
        sleep: ctext(s.sleep, 160) || (same ? same.sleep : null), sleep_kind: SLEEP_KINDS.includes(String(s.sleep_kind || "").toLowerCase()) ? String(s.sleep_kind).toLowerCase() : same ? same.sleep_kind : null,
        arrive_by: ctext(s.arrive_by, 160), note: ctext(s.note, 300), leg: null };
      if (prev) st.leg = mkLeg(s.leg_minutes, s.leg_km, s.leg_mode, s.est, prev, pt);
      stops.push(st); prev = pt;
    }
    if (o.stops.length > MAX_STOPS) problems.push(`Option ${oi + 1}: only the first ${MAX_STOPS} stops kept.`);
    if (!stops.length) { problems.push(`Option ${oi + 1} had no usable stops.`); continue; }
    const e = o.end_leg && typeof o.end_leg === "object" ? o.end_leg : {};
    const endLeg = hasPt(t.end_place) ? mkLeg(e.minutes, e.km, e.mode, e.est, prev, t.end_place) : null;
    options.push({ label: ctext(o.label, 60) || (oi ? `Alternative ${oi}` : `${aiName()}'s pick`), tradeoff: ctext(o.tradeoff, 240),
      stops, endLeg, warnings: routeWarnings(plan, stops, endLeg) });
  }
  return { options, problems, summary: raw.summary ? clip(String(raw.summary), 240) : null };
}
export async function runRoute(plan, o) {
  const t0 = Date.now(), routed = state.mode === "sql" && !!state.mcp;
  const inline = { brief: routeBrief(plan), areas: wishAreas(plan) };
  const opts = { modelTier: ROUTE_TIER, signal: o.signal, onText: ({ text }) => o.onText && o.onText(text) };
  const { res, raw, calls } = await askJson(routePrompt({ ...o, routed, inline }), opts);
  const out = checkRoute(plan, raw, false);
  await finishRoute(plan, out);
  return { ...out, calls, seconds: Math.round((Date.now() - t0) / 1000), tier: res.modelTierApplied || ROUTE_TIER };
}
// After the model, at the computer: each stop's spot from OpenStreetMap (a stop that isn't found says so), then the
// driving legs timed in one call per option, then the warnings again with the real times.
async function finishRoute(plan, out) {
  if (state.mode !== "sql" || !state.mcp) return;
  const t = plan.trip, found = new Map();
  for (const o of out.options) {
    for (const [i, s] of o.stops.entries()) {
      if (plan.stops.some((c) => c.id === s.id && samePt(c, s))) continue; // a stop that was there already
      const k = placeKey(s.place_name) || s.place_name;
      if (!found.has(k)) {
        let m = null;
        try {
          const cc = s.country || countryAt(s.lat, s.lng) || (t.countries || [])[0] || "";
          m = pickCandidate({ name: s.place_name, country: cc, lat: s.lat, lng: s.lng, category: "town" }, await geocodeRows(s.place_name, cc));
        } catch (e) { console.warn("Looking up a route stop failed", e); }
        found.set(k, m);
      }
      const m = found.get(k);
      if (m) {
        s.lat = m.lat; s.lng = m.lng;
        // Its legs move along: one that no longer fits its ends would be shown as an estimated drive.
        const next = i + 1 < o.stops.length ? o.stops[i + 1].leg : o.endLeg;
        if (s.leg) s.leg.to_pt = { lat: m.lat, lng: m.lng };
        if (next) next.from_pt = { lat: m.lat, lng: m.lng };
      } else o.approx = (o.approx || []).concat(s.place_name);
    }
    // One call per option: the route's points in order (its legs follow each other), driving times for the driving legs.
    const all = routeLegs(t, o.stops, o.endLeg).slice(0, 25), drive = (x) => x.leg.mode === "drive" && x.leg.est && !x.by;
    const chained = all.every((x, i) => i === 0 || samePt(x.leg.from_pt, all[i - 1].leg.to_pt));
    if (chained && all.some(drive)) {
      try {
        const r = toolValue(await state.mcp.callTool(SERVER, "travel_time", { points: [all[0].leg.from_pt, ...all.map((x) => x.leg.to_pt)], mode: "drive" }, { cache: false })) || {};
        (Array.isArray(r.legs) ? r.legs : []).forEach((g, i) => {
          const x = all[i];
          if (!x || !drive(x) || !g || !Number.isFinite(Number(g.minutes))) return;
          const leg = { ...x.leg, minutes: Math.round(Number(g.minutes)), km: Number.isFinite(Number(g.km)) ? Math.round(Number(g.km)) : x.leg.km, est: false };
          if (x.stop) x.stop.leg = leg; else o.endLeg = leg;
        });
      } catch (e) { console.warn("Timing the route failed; the legs stay estimates", e); }
    }
    for (const x of await timeRouteRides(t, o.stops, all)) if (x.stop) x.stop.leg = x.leg; else o.endLeg = x.leg;
    o.warnings = routeWarnings(plan, o.stops, o.endLeg).concat(o.approx ? [`Not found on the map, so the spot is ${aiName()}'s guess: ${o.approx.join(", ")}.`] : []);
  }
}
