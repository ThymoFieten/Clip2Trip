/**
 * What is drawn on top of the base map: pins, groups, routes.
 * It also sets mapStyled of map/base.js: fine in the page, where all files share one scope, but an
 * import can't be set. So these are named here and not imported.
 */
import { CATS } from "../base/constants.js";
import { reducedMotion } from "../base/browser.js";
import { CAT_PATHS, h } from "../base/elements.js";
import { cssVar, map, mapReady } from "./base.js";
import { PIN_R, PIN_HIT, renderTowns, renderPins } from "./view.js";
import { renderRoute } from "../plan/on-map.js";

// --- overlays: added again after every style change (setStyle drops them) ---
const EMPTY_GEO = { type: "FeatureCollection", features: [] };
function addOverlays() {
  const accent = cssVar("--accent"), panel = cssVar("--panel"), fg = cssVar("--fg");
  const cats = []; for (const c of CATS) cats.push(c, cssVar("--c-" + c));
  map.addSource("ring", { type: "geojson", data: EMPTY_GEO });
  map.addSource("route", { type: "geojson", data: EMPTY_GEO });
  // Pins group into a count at low zoom (clusters, drawn as HTML buttons: renderClusters); the selected pin, its
  // siblings and a pin being moved live in "pins-top", never grouped.
  map.addSource("pins", { type: "geojson", data: EMPTY_GEO, cluster: true, clusterRadius: 30, clusterMaxZoom: 12 });
  map.addSource("pins-top", { type: "geojson", data: EMPTY_GEO });
  map.addLayer({ id: "ring-fill", type: "fill", source: "ring", paint: { "fill-color": accent, "fill-opacity": 0.12 } });
  map.addLayer({ id: "ring-line", type: "line", source: "ring", paint: { "line-color": accent, "line-width": 2, "line-dasharray": [3, 2] } });
  const line = { "line-cap": "round", "line-join": "round" };
  map.addLayer({ id: "route-leg", type: "line", source: "route", filter: ["==", ["get", "kind"], "leg"], layout: line, paint: { "line-color": accent, "line-width": 2.5, "line-opacity": 0.85, "line-dasharray": [3, 2] } });
  map.addLayer({ id: "route-ghost", type: "line", source: "route", filter: ["==", ["get", "kind"], "ghost"], layout: line, paint: { "line-color": accent, "line-width": 2.5, "line-opacity": 0.6, "line-dasharray": [1, 3] } });
  map.addLayer({ id: "route-today", type: "line", source: "route", filter: ["==", ["get", "kind"], "today"], layout: line, paint: { "line-color": accent, "line-width": 5 } });
  const pc = ["match", ["get", "cat"], ...cats, cssVar("--c-other")];
  const single = ["!", ["has", "point_count"]];
  const paint = {
    "circle-radius": ["case", ["get", "sel"], PIN_R + 3, PIN_R], "circle-color": pc,
    "circle-opacity": ["case", ["get", "hint"], 0.45, 1],
    "circle-stroke-color": ["case", ["get", "sel"], panel, ["any", ["get", "hint"], ["get", "approx"], ["get", "sib"], ["get", "shared"], ["get", "moving"]], fg, panel],
    "circle-stroke-width": ["case", ["get", "sel"], 3, ["get", "shared"], 3, ["any", ["get", "sib"], ["get", "moving"]], 2.5, ["get", "hint"], 1.6, ["get", "approx"], 1.2, 2],
  };
  // The selected pin: bigger, a white rim and a dark outer ring, so it stands out whatever its colour.
  map.addLayer({ id: "pins-sel", type: "circle", source: "pins-top", filter: ["==", ["get", "sel"], true], paint: { "circle-radius": PIN_R + 7, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": fg, "circle-stroke-width": 2.5 } });
  map.addLayer({ id: "pins", type: "circle", source: "pins", filter: single, layout: { "circle-sort-key": ["get", "z"] }, paint });
  map.addLayer({ id: "pins-top", type: "circle", source: "pins-top", layout: { "circle-sort-key": ["get", "z"] }, paint });
  // The category glyph inside each dot (images drawn here: no sprite sheet or font needed, so it works on both maps).
  addCatImages();
  const glyph = {
    layout: { "icon-image": ["match", ["get", "cat"], ...CATS.flatMap((c) => [c, "cat-" + c]), "cat-other"], "icon-size": ["case", ["get", "sel"], 1.25, 1],
      "icon-allow-overlap": true, "icon-ignore-placement": true, "symbol-sort-key": ["get", "z"] },
    paint: { "icon-opacity": ["case", ["get", "hint"], 0.6, 1] },
  };
  map.addLayer({ id: "pins-glyph", type: "symbol", source: "pins", filter: single, ...glyph }, "pins-top");
  map.addLayer({ id: "pins-top-glyph", type: "symbol", source: "pins-top", ...glyph });
  // Invisible, larger targets on top: a 14 px dot is too small to tap.
  const hit = { "circle-radius": PIN_HIT, "circle-color": "#000", "circle-opacity": 0 };
  map.addLayer({ id: "pins-hit", type: "circle", source: "pins", filter: single, paint: hit });
  map.addLayer({ id: "pins-top-hit", type: "circle", source: "pins-top", paint: hit });
}
function addCatImages() {
  const dpr = Math.min(3, Math.max(1, Math.round(globalThis.devicePixelRatio || 1))), px = 12 * dpr;
  for (const c of CATS) {
    if (map.hasImage("cat-" + c)) continue;
    let data = null;
    try {
      const cv = document.createElement("canvas"); cv.width = cv.height = px;
      const g = cv.getContext("2d"); g.scale(px / 24, px / 24);
      g.strokeStyle = "#fff"; g.lineWidth = c === "other" ? 7 : 2.6; g.lineCap = g.lineJoin = "round";
      g.stroke(new Path2D(CAT_PATHS[c]));
      data = g.getImageData(0, 0, px, px);
    } catch { /* no canvas (tests): the dots stay plain */ }
    if (data) map.addImage("cat-" + c, { width: px, height: px, data: new Uint8Array(data.data.buffer) }, { pixelRatio: dpr });
  }
}
const PIN_LAYERS = ["pins-top-hit", "pins-hit"];
// The pin under a map event (the nearest when the tap areas overlap).
export function pinAt(e) {
  const fs = map.queryRenderedFeatures(e.point, { layers: PIN_LAYERS }).filter((f) => f.properties && f.properties.id);
  if (!fs.length) return null;
  const d = (f) => { const q = map.project(f.geometry.coordinates); return (q.x - e.point.x) ** 2 + (q.y - e.point.y) ** 2; };
  return fs.sort((a, b) => d(a) - d(b))[0].properties.id;
}
// Group counts as buttons (a tap zooms in until the group splits). Keyed by id + count: ids repeat across data sets.
export const clusterMarkers = new Map();
export function renderClusters() {
  if (!mapReady() || !map.getSource("pins")) return;
  const seen = new Set();
  for (const f of map.querySourceFeatures("pins")) {
    const p = f.properties; if (!p || !p.cluster) continue;
    const key = p.cluster_id + ":" + p.point_count; if (seen.has(key)) continue; seen.add(key);
    let m = clusterMarkers.get(key);
    if (!m) {
      const ll = f.geometry.coordinates;
      const el = h("button", { class: "clu", type: "button", "aria-label": `${p.point_count} places here: zoom in`, text: String(p.point_count) });
      el.addEventListener("click", (ev) => { ev.stopPropagation(); zoomCluster(p.cluster_id, ll); });
      m = new maplibregl.Marker({ element: el }).setLngLat(ll).addTo(map);
      clusterMarkers.set(key, m);
    }
  }
  for (const [key, m] of clusterMarkers) if (!seen.has(key)) { m.remove(); clusterMarkers.delete(key); }
  renderTowns();
}
function clearClusters() { for (const m of clusterMarkers.values()) m.remove(); clusterMarkers.clear(); }
async function zoomCluster(id, ll) {
  let z = null;
  try { z = await map.getSource("pins").getClusterExpansionZoom(id); } catch { /* fall back below */ }
  map.easeTo({ center: ll, zoom: Math.min(18, (z != null ? z : map.getZoom() + 2) + 0.3), duration: reducedMotion() ? 0 : 450 });
}
export function onStyleLoad() {
  clearClusters();
  addOverlays();
  mapStyled = true;
  renderTowns(); renderPins(); renderRoute();
}

