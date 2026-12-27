/**
 * The base maps: streets, outlines, and which one a view gets.
 * It also sets baseWanted, osmOff, osmWhy, osmNoted, baseKey, mapStyled of map/base.js: fine in the page, where all files share one scope, but an
 * import can't be set. So these are named here and not imported.
 */
import { WORLD_GEO } from "../base/geo-data.js";
import { sleep } from "../base/browser.js";
import { clip } from "../base/values.js";
import { state } from "../base/state.js";
import { noteProblem } from "../store/problems.js";
import { OSM_STYLE, cssVar, darkTheme, map } from "./base.js";
import { askPiece, toLocal } from "./pieces.js";
import { dbTry } from "../plan/store.js";
import { tell } from "../base/tell.js";

// --- base styles ---
const osmStyles = new Map();
export async function osmStyle(dark) {
  const name = OSM_STYLE[dark ? "dark" : "light"];
  if (!osmStyles.has(name)) {
    const s = JSON.parse(new TextDecoder().decode(await askPiece(name)));
    delete s.sources.ne2_shaded; s.layers = s.layers.filter((l) => l.source !== "ne2_shaded"); // relief: extra calls for little use
    s.glyphs = toLocal(s.glyphs); s.sprite = toLocal(s.sprite);
    for (const src of Object.values(s.sources)) { if (src.url) src.url = toLocal(src.url); if (src.tiles) src.tiles = src.tiles.map(toLocal); }
    osmStyles.set(name, s);
  }
  return JSON.parse(JSON.stringify(osmStyles.get(name)));
}
// d3 shapes may jump across the date line (Russia, Fiji) or go round a pole (Antarctica); MapLibre draws straight
// lines, so rings get continuous longitudes (beyond ±180 is fine) and a pole ring is closed along the pole.
function unwrapRing(ring) {
  const out = [];
  let shift = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i];
    if (i) { const d = x + shift - out[i - 1][0]; if (d > 180) shift -= 360; else if (d < -180) shift += 360; }
    out.push([x + shift, y]);
  }
  const a = out[0], b = out[out.length - 1];
  if (Math.abs(b[0] - a[0]) > 180) { const pole = out.reduce((t, p) => t + p[1], 0) < 0 ? -85 : 85; out.push([b[0], pole], [a[0], pole], a); }
  return out;
}
function unwrapGeo(g) {
  const geom = (x) => x.type === "Polygon" ? { ...x, coordinates: x.coordinates.map(unwrapRing) }
    : x.type === "MultiPolygon" ? { ...x, coordinates: x.coordinates.map((p) => p.map(unwrapRing)) } : x;
  if (g.type === "FeatureCollection") return { ...g, features: g.features.map(unwrapGeo) };
  if (g.type === "Feature") return { ...g, geometry: geom(g.geometry) };
  return geom(g);
}
let worldGeo = null;
// The outline map: the world at low detail.
export function outlineStyle() {
  worldGeo ??= unwrapGeo(WORLD_GEO);
  return {
    version: 8,
    sources: {
      world: { type: "geojson", data: worldGeo },
      grat: { type: "geojson", data: typeof d3 !== "undefined" ? d3.geoGraticule().step([10, 10])() : { type: "FeatureCollection", features: [] } },
    },
    layers: [
      { id: "sea", type: "background", paint: { "background-color": cssVar("--sea") } },
      { id: "grat", type: "line", source: "grat", paint: { "line-color": cssVar("--grid"), "line-width": 1 } },
      { id: "land", type: "fill", source: "world", paint: { "fill-color": cssVar("--land") } },
      { id: "coast", type: "line", source: "world", paint: { "line-color": cssVar("--coast"), "line-width": 0.8 } },
    ],
  };
}
export const isOutline = () => baseKey.startsWith("outline");
// Which base map this view gets: the street map on the computer, its copy on a phone, else the outlines.
function wantedBase() {
  const street = state.mode === "sql" && state.host === "up" && !osmOff;
  const copy = state.mode === "cloud" && state.mapCopy; // a phone: the part of it the computer copied to storage
  return (street ? "osm-" : copy ? "copy-" : "outline-") + (darkTheme() ? "dark" : "light");
}
export async function applyBaseStyle() {
  if (!map) return;
  const key = wantedBase();
  if (key === baseWanted) return;
  baseWanted = key; // also when it is on screen already: another one may still be loading
  if (key === baseKey) return;
  let style;
  if (key.startsWith("copy")) {
    try { style = JSON.parse((await dbTry(() => state.db.doc("map/style-" + (key.endsWith("dark") ? "dark" : "light")).get())).data().json); }
    catch (e) { state.mapCopy = null; baseWanted = ""; noteProblem("map copy", e); return applyBaseStyle(); } // the outlines; the street map can still come
  } else if (key.startsWith("osm")) {
    // One more try after a pause: right after the app starts, its local servers may still be connecting.
    try { style = await osmStyle(key.endsWith("dark")).catch(async (e) => { console.warn("street map, first try:", e); await sleep(3000); return osmStyle(key.endsWith("dark")); }); }
    catch (e) {
      osmOff = true; baseWanted = "";
      const why = String((e && (e.message || e.code)) || e);
      osmWhy = clip(why, 200); noteProblem("street map", why);
      console.warn("street map:", e);
      if (!osmNoted) { osmNoted = true; tell("toast", /map_files|not.?(found|allowed|declared)|unknown/i.test(why) ? "The street map needs the newest server: quit the Claude app from the tray and open it again." : "The street map couldn't load (" + clip(why, 140) + "), so the map shows outlines."); }
      return applyBaseStyle();
    }
  } else style = outlineStyle();
  if (baseWanted !== key) return; // changed again while the style loaded
  baseKey = key; mapStyled = false;
  map.setStyle(style, { diff: false });
}

