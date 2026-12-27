/**
 * Starting the map, moving around in it, and clicks on it.
 * It also sets baseKey, baseWanted, map, mapStyled of map/base.js: fine in the page, where all files share one scope, but an
 * import can't be set. So these are named here and not imported.
 */
import { COUNTRIES } from "../base/geo-data.js";
import { TOWNS } from "../base/constants.js";
import { $, reducedMotion } from "../base/browser.js";
import { countryBox } from "../base/countries.js";
import { h } from "../base/elements.js";
import { state, curTrip, isHint } from "../base/state.js";
import { viewGroups, leadOf, nameToCheck } from "../store/merged-places.js";
import { hasMap, darkTheme, WORLD_BOUNDS, mapReady, mapEl, topInset, townMarkers } from "./base.js";
import { outlineStyle, applyBaseStyle, isOutline } from "./styles.js";
import { onStyleLoad, pinAt, renderClusters, clusterMarkers } from "./layers.js";
import { renderChips } from "../screens/top-bar.js";
import { closePanel } from "../screens/panel.js";
import { isApprox, openCard } from "../screens/place-card.js";
import { finishPlacing } from "../screens/place-by-hand.js";
import { NOT_COPIED } from "../phone/map-copy.js";
import { toast } from "../screens/toast.js";

export const PIN_R = 9;
export const PIN_HIT = (() => { try { return matchMedia("(pointer: coarse)").matches ? 22 : 14; } catch { return 14; } })();
export function initMap() {
  if (!hasMap) { toast("The map library could not load, so the map is hidden. The inbox still works."); return; }
  baseKey = baseWanted = "outline-" + (darkTheme() ? "dark" : "light"); // the street map comes once the mode is known
  try { wireMap(); }
  catch (e) { // no WebGL (some phones, blocked GPUs): the rest of the page still works
    try { if (map) map.remove(); } catch { /* half made */ }
    map = null; mapStyled = false;
    toast("This device can't draw the map, so the map is hidden. The inbox and the plan still work.");
  }
}
function wireMap() {
  map = new maplibregl.Map({
    container: "map", style: outlineStyle(), bounds: WORLD_BOUNDS, fitBoundsOptions: { padding: mapPadding(24) },
    attributionControl: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, maxZoom: 18, renderWorldCopies: true,
  });
  map.touchZoomRotate.disableRotation();
  map.on("error", (e) => {
    const msg = String((e.error && e.error.message) || e.error);
    if (!msg.includes(NOT_COPIED)) { console.warn("map:", msg); return; }
    map._sourcesDirty = true; map.triggerRepaint(); // look for the level above now, not at the next move
  });
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left"); // OpenStreetMap credit (street map only)
  map.on("style.load", onStyleLoad);
  map.on("click", onMapClick);
  map.on("mousemove", (e) => { if (!state.placing && mapReady()) map.getCanvas().style.cursor = pinAt(e) ? "pointer" : ""; });
  map.on("moveend", () => { renderTowns(); renderClusters(); });
  map.on("sourcedata", (e) => { if (e.sourceId === "pins" && e.isSourceLoaded) renderClusters(); });
  // Move mode: drag the moving pin (tap-to-move works too, see onMapClick).
  const grab = (e) => {
    const m = state.moving; if (!m || pinAt(e) !== m.pin.id) return;
    e.preventDefault(); map.dragPan.disable();
    const move = (ev) => movePinTo(m.pin, ev.lngLat);
    map.on("mousemove", move); map.on("touchmove", move);
    const done = () => { map.off("mousemove", move); map.off("touchmove", move); map.dragPan.enable(); };
    map.once("mouseup", done); map.once("touchend", done);
  };
  map.on("mousedown", "pins-top-hit", grab); map.on("touchstart", "pins-top-hit", grab);
  new ResizeObserver(() => map.resize()).observe(mapEl());
  const restyle = () => { applyBaseStyle(); };
  new MutationObserver(restyle).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-look"] });
  if (window.matchMedia) matchMedia("(prefers-color-scheme: dark)").addEventListener("change", restyle);
}
// The space the top bar and the panel leave free, as map padding.
function visibleRect() {
  const el = mapEl(), w = el.clientWidth, h = el.clientHeight, top = topInset();
  const panel = $("panel");
  if (panel.hidden) return { x0: 0, x1: w, y0: top, y1: h, w, h };
  const r = panel.getBoundingClientRect();
  return w >= 820 ? { x0: 0, x1: r.left, y0: top, y1: h, w, h } : { x0: 0, x1: w, y0: top, y1: Math.max(top + 80, r.top), w, h };
}
function mapPadding(pad = 0) {
  const v = visibleRect();
  return { top: v.y0 + pad, left: v.x0 + pad, right: Math.max(0, v.w - v.x1) + pad, bottom: Math.max(0, v.h - v.y1) + pad };
}
// NZ town names on the outline map (the street map has its own); the smaller towns once zoomed in.
export function renderTowns() {
  if (!map) return;
  const show = mapReady() && isOutline() && state.country === "NZ";
  const zoomed = show && map.getZoom() >= (state.fitZoom || 0) + 1.1;
  // A label is left out where it would print over a bigger town's label or a pin (bigger towns first).
  // What is drawn: single pins (rendered features) and group counts (their markers).
  const pts = !show ? [] : [
    ...map.queryRenderedFeatures({ layers: ["pins", "pins-top"] }).map((f) => ({ ...map.project(f.geometry.coordinates), r: PIN_R + 2 })),
    ...[...clusterMarkers.values()].map((m) => ({ ...map.project(m.getLngLat()), r: 17 })),
  ];
  const taken = [];
  const order = [...TOWNS].sort((a, b) => a[3] - b[3]);
  for (const [name, lat, lng, tier] of order) {
    let want = show && (tier === 1 || zoomed);
    if (want) {
      const q = map.project([lng, lat]), box = [q.x - 4, q.y - 8, q.x + 10 + name.length * 6.6, q.y + 8];
      const hits = (b) => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1];
      want = !taken.some(hits) && !pts.some((p) => hits([p.x - p.r, p.y - p.r, p.x + p.r, p.y + p.r]));
      if (want) taken.push(box);
    }
    let m = townMarkers.get(name);
    if (want && !m) {
      const el = h("div", { class: "town t" + tier, "aria-hidden": "true" }, h("i"), h("span", { text: name }));
      m = new maplibregl.Marker({ element: el, anchor: "left", offset: [-3, 0] }).setLngLat([lng, lat]);
      townMarkers.set(name, m);
    }
    if (m) { if (want) m.addTo(map); else m.remove(); }
  }
}
// One pin per place: a person's, everyone's or a trip's merged places (the best-known pin of each on show).
export function viewPins() {
  const trip = curTrip(), view = viewGroups();
  state.tripView = trip ? view : null;
  return state.pins.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng) && view.has(p.id));
}
// Category chips filter on top.
export function visiblePins() {
  const { cats } = state.filt;
  return viewPins().filter((p) => !cats.size || cats.has(p.category));
}
export function renderPins() {
  if (!mapReady()) return;
  const data = visiblePins();
  const selPin = state.selected && state.pins.find((p) => p.id === state.selected), selReel = selPin && selPin.reel_id;
  const view = viewGroups(), selLead = leadOf(state.selected);
  const shared = (d) => !!state.tripView && !!(state.tripView.get(d.id) || {}).savedBy && state.tripView.get(d.id).savedBy.length > 1;
  const sibOf = (d) => !!selReel && (view.get(d.id) || { reelIds: [] }).reelIds.includes(selReel);
  const features = data.map((d) => {
    const sel = d.id === selLead, hint = isHint(d);
    return { type: "Feature", geometry: { type: "Point", coordinates: [d.lng, d.lat] }, properties: {
      id: d.id, cat: d.category, sel, hint, approx: !hint && (isApprox(d) || nameToCheck(d.id)), shared: shared(d), sib: !sel && sibOf(d),
      moving: !!state.moving && state.moving.pin.id === d.id, z: (sel ? 4 : 0) + (hint ? 2 : 0) - d.lat / 1000, // hints and the selected pin on top
    } };
  });
  const top = (f) => f.properties.sel || f.properties.sib || f.properties.moving;
  map.getSource("pins").setData({ type: "FeatureCollection", features: features.filter((f) => !top(f)) });
  map.getSource("pins-top").setData({ type: "FeatureCollection", features: features.filter(top) });
  map.once("idle", renderTowns);
  mapEl().setAttribute("aria-label", `Map with ${data.length} saved place${data.length === 1 ? "" : "s"}`);
}
// The world repeats sideways: a longitude back between -180 and 180.
const wrapLng = (lng) => ((((lng + 180) % 360) + 360) % 360) - 180;
const onEarth = (lng, lat) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 85 && Math.abs(lng) <= 180;
function movePinTo(pin, ll) {
  const lng = wrapLng(ll.lng), lat = ll.lat;
  if (!onEarth(lng, lat)) return;
  pin.lat = lat; pin.lng = lng;
  renderPins();
}
function onMapClick(e) {
  if (!mapReady()) return;
  if (state.placing) {
    const lng = wrapLng(e.lngLat.lng), lat = e.lngLat.lat;
    if (!onEarth(lng, lat)) { toast("That spot is off the map. Tap on the land."); return; }
    finishPlacing(lat, lng); return;
  }
  if (state.moving) { movePinTo(state.moving.pin, e.lngLat); return; }
  const id = pinAt(e);
  if (id) { openCard(id, true); return; }
  if (state.panel === "card") closePanel();
}
const fitZoomOf = (bounds) => { try { const c = map.cameraForBounds(bounds, { padding: mapPadding(24) }); return c ? c.zoom : null; } catch { return null; } };
// Zoom to a point ([lng, lat]) in the part of the map the panel leaves free, at least minK times the fitted scale.
export function focusPoint(ll, minK) {
  if (!mapReady() || !ll || !Number.isFinite(ll[0]) || !Number.isFinite(ll[1])) return;
  const zoom = Math.max(map.getZoom(), Math.min(18, (state.fitZoom || 0) + Math.log2(minK || 1)));
  map.easeTo({ center: ll, zoom, padding: mapPadding(), duration: reducedMotion() ? 0 : 450 });
}
// Fit a [lngMin, latMin, lngMax, latMax] box into the part of the map the panel leaves free.
export function fitBox(box, animate) {
  if (!map || !box) return;
  const [x0, y0, x1, y1] = box;
  const bounds = [[Math.max(x0, -180), Math.max(y0, -85)], [Math.min(x1, 180), Math.min(y1, 85)]];
  const z = fitZoomOf(bounds); if (z != null) state.fitZoom = z;
  map.fitBounds(bounds, { padding: mapPadding(24), maxZoom: 16, duration: animate && !reducedMotion() ? 450 : 0 });
}
export function fitCountry(code, animate) { fitBox(countryBox(code), animate); }
// Zoom to one country (null = whole world).
export function setCountry(code, animate = true) {
  state.country = code && COUNTRIES[code] ? code : null;
  if (map) {
    renderTowns();
    const trip = curTrip(), boxes = !state.country && trip ? trip.countries.map(countryBox).filter(Boolean) : [];
    if (state.country) fitCountry(state.country, animate);
    else if (boxes.length) fitBox([Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))], animate); // a trip: all its countries
    else fitBox([WORLD_BOUNDS[0][0], WORLD_BOUNDS[0][1], WORLD_BOUNDS[1][0], WORLD_BOUNDS[1][1]], animate);
  }
  renderChips();
}
// Where an open trip starts: its country; null = all its countries, and the world when no trip is open.
export const tripStart = () => { const t = curTrip(); return t && t.countries.length < 2 ? t.country : null; };
// Country with the most pins in the current view.
export function topCountry() {
  const n = {}; for (const p of visiblePins()) if (p.country) n[p.country] = (n[p.country] || 0) + 1;
  return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || null;
}
export function zoomBy(f) { if (map) map.easeTo({ zoom: map.getZoom() + Math.log2(f), duration: reducedMotion() ? 0 : 250 }); }
export function zoomFit() { setCountry(state.country); }
export function setPlacingCursor(on) { mapEl().classList.toggle("placing", !!on); if (map) map.getCanvas().style.cursor = on ? "crosshair" : ""; }

