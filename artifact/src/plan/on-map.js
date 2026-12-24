/** The route and the day drawn on the map. */
import { SERVER } from "../base/constants.js";
import { lsGet, lsSet } from "../base/browser.js";
import { h } from "../base/elements.js";
import { state } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { mapReady, map, planMarkers } from "../map/base.js";
import { fitBox } from "../map/view.js";
import { curPlan } from "./model.js";
import { stopById, openDayVariant } from "./day.js";
import { startOfDay } from "./day-brief.js";
import { routeLegs, hasPt } from "./route-draft.js";
import { boardStops, routeEdit, boardEndLeg } from "./route-edit.js";
import { wishEdit, placeAreas } from "./wishlist.js";
import { wishRing } from "../plan-screens/places.js";
import { toolValue } from "../screens/update.js";

// ---------- Plan on the map ----------
// The stops on the map: Claude's picked option while it is on screen, else the board's working copy, else the route.
const shownRouteStops = (plan) => boardStops(plan);
function routeIsDraft(plan) { return !!routeEdit(plan); }
export function routePoints(plan) {
  const pts = [], ok = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
  const sp = plan.trip.start_place, ep = plan.trip.end_place;
  if (ok(sp)) pts.push({ key: "start", lat: sp.lat, lng: sp.lng, label: "Start: " + sp.name, end: true, n: "S" });
  shownRouteStops(plan).forEach((s, i) => { if (ok(s)) pts.push({ key: s.id, lat: s.lat, lng: s.lng, label: `${i + 1}. ${s.place_name}${s.nights ? ` · ${s.nights} night${s.nights === 1 ? "" : "s"}` : ""}`, n: String(i + 1) }); });
  if (ok(ep)) pts.push({ key: "end", lat: ep.lat, lng: ep.lng, label: "End: " + ep.name, end: true, n: "E" });
  return pts;
}
// The open day's line: from the previous night's stop (or the start) through its places to this night's stop.
export function dayLine(plan, v) {
  const prev = startOfDay(plan, v.day_no);
  const pts = [prev, ...v.items.map((it) => (it.pin_id && state.pins.find((p) => p.id === it.pin_id)) || it), stopById(plan, v.stop_id)];
  return pts.filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng)).map((p) => [p.lng, p.lat]);
}
// Road shapes for the route line (route_line at the computer, OpenStreetMap). Kept in this browser; legs without one
// (flights, ferries, a phone before the computer fetched them) are drawn straight.
const LS_LINES = "clip2trip.lines", MAX_LINES = 400, LINE_MODES = new Set(["drive", "transit", "taxi"]);
const lineKey = (a, b) => `${a.lat.toFixed(4)},${a.lng.toFixed(4)};${b.lat.toFixed(4)},${b.lng.toFixed(4)}`;
let roadLines = null, linesBusy = false;
function lineStore() {
  if (!roadLines) { roadLines = new Map(); try { for (const [k, v] of JSON.parse(lsGet(LS_LINES) || "[]")) if (Array.isArray(v)) roadLines.set(k, v); } catch { /* start empty */ } }
  return roadLines;
}
// The line of each leg of the shown route: its road shape when known, else straight. [[lng, lat], ...] per leg.
function routeLegLines(plan) {
  const store = lineStore();
  return routeLegs(plan.trip, shownRouteStops(plan), boardEndLeg(plan)).filter((x) => hasPt(x.leg.from_pt) && hasPt(x.leg.to_pt)).map((x) => {
    const a = x.leg.from_pt, b = x.leg.to_pt, road = LINE_MODES.has(x.leg.mode) ? store.get(lineKey(a, b)) : null;
    return road && road.length > 1 ? road : [[a.lng, a.lat], [b.lng, b.lat]];
  });
}
// At the computer: fetch the road shapes the route still lacks (one leg at a time, OSRM allows 1 a second), then redraw.
async function fetchRoadLines(plan) {
  if (linesBusy || state.mode !== "sql" || !state.mcp || !plan) return;
  const store = lineStore();
  const todo = routeLegs(plan.trip, shownRouteStops(plan), boardEndLeg(plan)).map((x) => x.leg)
    .filter((l) => LINE_MODES.has(l.mode) && hasPt(l.from_pt) && hasPt(l.to_pt) && !store.has(lineKey(l.from_pt, l.to_pt)) && distanceKm(l.from_pt, l.to_pt) < 1500).slice(0, 30);
  if (!todo.length) return;
  linesBusy = true;
  try {
    for (const l of todo) {
      const r = toolValue(await state.mcp.callTool(SERVER, "route_line", { points: [l.from_pt, l.to_pt] }, { cache: false })) || {};
      const line = Array.isArray(r.lines) ? r.lines[0] : null;
      store.set(lineKey(l.from_pt, l.to_pt), Array.isArray(line) ? line : []); // [] = no road (an island, a ferry): straight
      while (store.size > MAX_LINES) store.delete(store.keys().next().value);
      lsSet(LS_LINES, JSON.stringify([...store]));
      renderRoute();
    }
  } catch (e) { console.warn("Road shapes for the route aren't available (an older Clip2Trip server?)", e); }
  finally { linesBusy = false; }
}
export function renderRoute() {
  if (!mapReady()) return;
  const plan = curPlan(), show = !!plan && (state.panel === "plan" || state.cardFromPlan);
  const v = show ? openDayVariant() : null;
  const pts = show ? routePoints(plan) : [];
  const lines = [], ring = [];
  if (pts.length > 1) {
    lines.push({ type: "Feature", properties: { kind: routeIsDraft(plan) ? "ghost" : "leg" }, geometry: { type: "MultiLineString", coordinates: routeLegLines(plan) } });
    fetchRoadLines(plan);
  }
  const ui = state.planUi;
  if (show && ui && ui.view === "wishlist" && ui.day == null) { // the open wishlist area: a ring around its places
    const w = wishEdit(plan), areas = placeAreas(plan), a = areas.find((x) => x.key === w.area) || areas[0], r = a && wishRing(a);
    if (r) ring.push({ type: "Feature", properties: {}, geometry: d3.geoCircle().center([r.lng, r.lat]).radius(r.km / 111.2).precision(2)() });
  }
  const line = v ? dayLine(plan, v) : [];
  if (line.length > 1) lines.push({ type: "Feature", properties: { kind: "today" }, geometry: { type: "LineString", coordinates: line } });
  map.getSource("route").setData({ type: "FeatureCollection", features: lines });
  map.getSource("ring").setData({ type: "FeatureCollection", features: ring });
  // Stops (numbered) and places nobody saved (Claude or the planner added them) for the open day: dashed diamonds.
  const added = v ? v.items.filter((it) => !it.pin_id && Number.isFinite(it.lat) && Number.isFinite(it.lng)).map((it) => ({ key: "i" + it.id, lat: it.lat, lng: it.lng, label: it.title, add: true })) : [];
  const keep = new Set();
  for (const d of [...pts, ...added]) {
    const key = d.add ? d.key : `${d.key}|${d.n}|${d.end ? 1 : 0}`;
    keep.add(key);
    let m = planMarkers.get(key);
    if (!m) {
      const el = d.add ? h("div", { class: "mk addmk" }, h("i")) : h("div", { class: "mk stopmk" + (d.end ? " end" : ""), text: String(d.n ?? "") });
      m = new maplibregl.Marker({ element: el }).setLngLat([d.lng, d.lat]).addTo(map);
      planMarkers.set(key, m);
    } else m.setLngLat([d.lng, d.lat]);
    m.getElement().title = d.label || "";
  }
  for (const [k, m] of planMarkers) if (!keep.has(k)) { m.remove(); planMarkers.delete(k); }
}
export function fitPlanPoints(lnglats) {
  if (!map || !lnglats.length) return;
  const xs = lnglats.map((p) => p[0]), ys = lnglats.map((p) => p[1]), pad = 0.08;
  fitBox([Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad], true);
}

