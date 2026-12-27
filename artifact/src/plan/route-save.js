/** Saving a route, and what that does to the days already planned. */
import { SERVER } from "../base/constants.js";
import { state } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { normPlan, PHASES, curPlan } from "./model.js";
import { conflictErr, clone, canPlan } from "./store.js";
import { patchTrip, tripPlan, writeDay } from "./sync.js";
import { planDays, tripNights } from "./day.js";
import { tripPlaces } from "./day-brief.js";
import { routeLegs, hasPt, samePt, runRoute } from "./route-draft.js";
import { routeEdit } from "./route-edit.js";
import { daySnap, restoreTrip, restoreDay, noteClaudeError } from "./undo-by-hand.js";
import { renderRoute } from "./on-map.js";
import { renderPlan } from "../plan-screens/overview.js";
import { timeRouteRides } from "./facts.js";
import { samePlaceName } from "../plan-screens/timeline.js";
import { toolValue } from "../screens/update.js";

// Save the working copy: time the changed legs at the computer (estimates elsewhere), one write of the trip doc.
// Refused (conflict) when the route changed on another device since editing began, unless force ("Save mine over it").
// Planned days the new route moves (where they start or sleep) keep their plan and stop and get `recheck`: the day
// asks (redraft onto the route, or keep it). Returns what Undo needs.
export const stopsKey = (stops) => JSON.stringify((stops || []).map((s) => [s.id, s.nights ?? 1]));
export async function saveRoute(plan, force) {
  const r = routeEdit(plan);
  if (!r) return null;
  const sent = JSON.stringify([r.stops, r.endLeg]); // edits made while this saves stay for the next save
  const legs = routeLegs(plan.trip, r.stops, r.endLeg);
  const open = legs.filter((x) => x.leg.est && x.leg.mode === "drive" && !x.by);
  if (open.length && state.mode === "sql" && state.mcp) {
    for (const x of open) {
      try {
        const res = toolValue(await state.mcp.callTool(SERVER, "travel_time", { points: [x.leg.from_pt, x.leg.to_pt], mode: "drive" }, { cache: false })) || {};
        const l = Array.isArray(res.legs) ? res.legs[0] : null;
        if (l && Number.isFinite(Number(l.minutes))) x.leg = { ...x.leg, minutes: Math.round(Number(l.minutes)), km: Number.isFinite(Number(l.km)) ? Math.round(Number(l.km)) : x.leg.km, est: false };
      } catch (e) { console.warn("travel_time failed; the leg stays an estimate", e); }
    }
  }
  await timeRouteRides(plan.trip, r.stops, legs);
  const stops = r.stops.map((s, i) => ({ ...s, seq: i + 1, leg: (legs.find((x) => x.stop && x.stop.id === s.id) || {}).leg || null }));
  const end = legs.find((x) => !x.stop), endLeg = end ? end.leg : null;
  const lost = [...new Set(plan.days.filter((d) => d.stop_id && !stops.some((s) => s.id === d.stop_id)).map((d) => d.day_no))];
  let was = null, oldStops = plan.stops;
  const body = await patchTrip(plan.trip.id, (b) => {
    const there = (normPlan({ trip: { ...b }, stops: b.stops, days: [] }) || { stops: [] }).stops;
    if (!force && r.base != null && stopsKey(there) !== r.base) throw conflictErr("The route changed on your other device since you started editing it.");
    oldStops = there;
    was = { stops: clone(b.stops ?? null), end_leg: clone(b.end_leg ?? null), phase: b.phase, route_basis: clone(b.route_basis ?? null) };
    b.stops = stops; b.end_leg = endLeg;
    b.route_basis = { start: (b.start_place && b.start_place.name) || null, end: (b.end_place && b.end_place.name) || null }; // what the route was made for (routeStale)
    if (PHASES.indexOf(b.phase) < PHASES.indexOf("days")) b.phase = "days";
  });
  const fresh = tripPlan(body);
  plan.stops = fresh.stops; plan.trip.end_leg = fresh.trip.end_leg; plan.trip.phase = fresh.trip.phase; plan.trip.route_basis = fresh.trip.route_basis;
  const ur = state.planUi.route;
  if (ur === r && JSON.stringify([ur.stops, ur.endLeg]) === sent) state.planUi.route = null;
  else if (ur) ur.base = stopsKey(plan.stops);
  const impact = routeImpact(plan, oldStops, plan.stops), days = [];
  for (const x of impact) {
    try {
      const before = daySnap(plan, x.day_no);
      await writeDay(plan, x.day_no, (copies) => {
        for (const c of copies) { c.recheck = x.why; if (!c.stop_id && x.oldStop) c.stop_id = x.oldStop; }
      });
      days.push({ day_no: x.day_no, before });
    } catch (e) { console.warn(`Marking day ${x.day_no} for a re-check failed`, e); }
  }
  return { stops: stops.length, unlinked_days: lost.sort((a, b) => a - b), impact, undo: { rev: body.rev, fields: was, days } };
}
// Where the travellers sleep on night n by the route's nights alone (no day's own stop).
export function routeNight(stops, n) {
  if (n < 1) return null;
  let acc = 0;
  for (const s of stops) { acc += s.nights || 0; if (n <= acc) return s; }
  return null;
}
// Planned days a route change moves: last night (where the day starts) or tonight is at another stop now.
// [{day_no, why, oldStop, newStop}] (stop ids of tonight's stop before / after).
export function routeImpact(plan, oldStops, newStops) {
  const out = [], id = (s) => (s ? s.id : null), name = (s) => (s ? s.place_name : "no stop");
  for (const day of planDays(plan)) {
    const n = day.day_no, a0 = routeNight(oldStops, n - 1), a1 = routeNight(newStops, n - 1), b0 = routeNight(oldStops, n), b1 = routeNight(newStops, n);
    const why = [];
    if (n > 1 && id(a0) !== id(a1)) why.push(`starts from ${name(a1)} instead of ${name(a0)}`);
    if (id(b0) !== id(b1)) why.push(`sleeps at ${name(b1)} instead of ${name(b0)}`);
    if (why.length) out.push({ day_no: n, why: `With the new route, day ${n} ${why.join(" and ")}.`, oldStop: id(b0), newStop: id(b1) });
  }
  return out;
}
// Why the saved route no longer fits the trip (dates, start or end, wishlist changed since): [] = it fits, or no route.
// Nothing changes by itself: the plan shows the reasons with "Rebuild route" (Claude, on a tap) or "Fix by hand".
export function routeStale(plan) {
  const t = plan.trip, stops = plan.stops, out = [];
  if (!stops.length) return out;
  const nights = tripNights(t), used = stops.reduce((n, s) => n + (s.nights || 0), 0);
  if (nights != null && used !== nights) out.push(`The trip is ${nights} night${nights === 1 ? "" : "s"} now; the route has ${used}.`);
  const b = t.route_basis, first = stops[0].leg, sp = t.start_place, ep = t.end_place;
  const moved = (now, was, leg, end) => (was !== undefined ? !!now !== !!was || (now && was && !samePlaceName(now.name, was)) : false) ||
    (!!leg && hasPt(now) && !samePt(end ? leg.to_pt : leg.from_pt, now));
  if (moved(sp, b ? b.start : undefined, first, false)) out.push(sp ? `The trip starts in ${sp.name} now.` : "The trip has no start place now.");
  if (moved(ep, b ? b.end : undefined, t.end_leg, true)) out.push(ep ? `The trip ends in ${ep.name} now.` : "The trip has no end place now.");
  const places = tripPlaces(plan), pts = stops.filter(hasPt);
  const far = pts.length ? places.filter((x) => x.verdict === "must" && hasPt(x.p) && Math.min(...pts.map((s) => distanceKm(s, x.p))) > 60) : [];
  if (far.length) out.push(`${far.length === 1 ? "A must place is" : `${far.length} must places are`} over 60 km from every stop: ${far.slice(0, 4).map((x) => x.p.place_name).join(", ")}${far.length > 4 ? ", …" : ""}.`);
  const skipped = stops.filter((s) => places.some((x) => x.verdict === "skip" && samePlaceName(x.p.place_name, s.place_name)));
  if (skipped.length) out.push(`Marked skip on the wishlist but still a stop: ${skipped.map((s) => s.place_name).join(", ")}.`);
  return out;
}
export const rebuildAsk = (reasons) => "Rebuild the route so it fits the trip again. " + reasons.join(" ") + " Keep the stops where planned days sleep where you can.";
// Undo a route save: the trip's route back as it was, then the days it marked (each only while nobody changed it since).
export async function undoRoute(plan, u) {
  await restoreTrip(plan, u.rev, u.fields);
  for (const d of u.days) { const p = curPlan(); if (p) await restoreDay(p, d.day_no, d.before); }
}
export async function draftRoute(ask, keep) {
  const plan = curPlan(), ui = state.planUi;
  if (!plan || !ui || !state.sample || !canPlan()) return;
  const prev = keep && ui.routeDraft && ui.routeDraft.result && ui.routeDraft.result.options.length ? ui.routeDraft : null;
  if (ui.routeDraft && ui.routeDraft.ctl) ui.routeDraft.ctl.abort();
  const d = ui.routeDraft = { status: "thinking", text: "", ctl: new AbortController(), asks: (prev ? prev.asks : []).concat(ask ? [ask] : []), before: prev, pick: 0 };
  const show = () => { if (state.planUi === ui && ui.routeDraft === d && state.panel === "plan" && ui.view === "route" && ui.day == null) { renderPlan(); renderRoute(); } };
  show();
  try {
    const r = await runRoute(plan, { previous: prev ? prev.result.options : null, asks: d.asks, signal: d.ctl.signal,
      onText: (t) => { d.text = t; const el = ui.routeDraft === d && state.panel === "plan" && document.getElementById("routeStream"); if (el) el.textContent = t.slice(-300); } });
    if (ui.routeDraft !== d) return;
    d.result = r; d.status = r.options.length ? "ready" : "error"; d.error = r.options.length ? null : { code: "plain", message: r.problems.join(" ") };
    if (r.options.length) pickRouteOption(plan, 0);
  } catch (e) {
    if (ui.routeDraft !== d) return;
    noteClaudeError(e);
    if (e && e.code === "cancelled" && prev) { ui.routeDraft = prev; prev.status = "ready"; }
    else if (e && e.code === "cancelled") ui.routeDraft = null;
    else { d.status = "error"; d.error = e; }
  }
  d.ctl = null;
  if (ui.routeDraft === d || ui.routeDraft === prev) show();
}
// Claude's options sit on the board like your own route: the picked one is the working copy (edits change that option,
// switching keeps them per option). "Use this route" saves it; until then nothing changes.
export function pickRouteOption(plan, i) {
  const ui = state.planUi, d = ui && ui.routeDraft, o = d && d.result && d.result.options[i];
  if (!o) return;
  d.pick = i;
  ui.route = { tripId: plan.trip.id, stops: o.stops, endLeg: o.endLeg || null, from: o.label, claude: true, base: stopsKey(plan.stops) };
}
// Keep the picked option as the working copy and close Claude's box (the caller saves it).
export function useRouteOption(plan) {
  const ui = state.planUi, d = ui && ui.routeDraft;
  if (!d || !d.result || !d.result.options[d.pick]) return;
  pickRouteOption(plan, d.pick);
  ui.route.stops = clone(ui.route.stops); ui.route.endLeg = ui.route.endLeg ? clone(ui.route.endLeg) : null; ui.route.claude = false;
  ui.routeDraft = null;
}

