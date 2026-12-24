/** Countries: names, boxes, and which country a point is in. */
import { COUNTRIES, WORLD_GEO } from "./geo-data.js";

// ---------- Countries (ISO 3166-1 alpha-2) ----------
export const CC_RE = /^[A-Z]{2}$/;
const BOX_PAD = 0.5; // degrees around each box, for coastal spots and rounding
export const countryName = (c) => (COUNTRIES[c] && COUNTRIES[c][0]) || c || "Unknown country";
const countryBoxes = (c) => (COUNTRIES[c] && COUNTRIES[c][1]) || [];
// Main land mass of the country: [lngMin, latMin, lngMax, latMax] (lngMax may pass 180 for countries on the date line).
export const countryBox = (c) => countryBoxes(c)[0] || null;
export function inCountry(c, lat, lng) {
  return countryBoxes(c).some(([x0, y0, x1, y1]) => lat >= y0 - BOX_PAD && lat <= y1 + BOX_PAD &&
    [lng, lng + 360, lng - 360].some((x) => x >= x0 - BOX_PAD && x <= x1 + BOX_PAD));
}
// The country at a point: its land shape first, else the smallest box that holds it.
export function countryAt(lat, lng) {
  if (typeof d3 !== "undefined") {
    const f = WORLD_GEO.features.find((f) => f.properties.c && d3.geoContains(f, [lng, lat]));
    if (f) return f.properties.c;
  }
  let best = null, size = Infinity;
  for (const [c, [, boxes]] of Object.entries(COUNTRIES)) {
    if (!inCountry(c, lat, lng)) continue;
    const a = Math.min(...boxes.map(([x0, y0, x1, y1]) => (x1 - x0) * (y1 - y0)));
    if (a < size) { size = a; best = c; }
  }
  return best;
}
export function fmtCoord(lat, lng) {
  return `${Math.abs(lat).toFixed(4)}°${lat < 0 ? "S" : "N"} ${Math.abs(lng).toFixed(4)}°${lng < 0 ? "W" : "E"}`;
}

