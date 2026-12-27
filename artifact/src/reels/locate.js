/** Finding the spot of a place on OpenStreetMap. */
import { SERVER } from "../base/constants.js";
import { clip } from "../base/values.js";
import { state } from "../base/state.js";
import { coreWords, fold, kmBetween, MAX_KM, PEAK_TYPE, peakName, pickCandidate, plainName } from "../geomatch.js";
import { EVIDENCE_LABEL } from "../evidence.js";
import { toolValue } from "../screens/update.js";

export function evidenceText(p) {
  if (!p.evidence) return "";
  if (p.evidence === "visual") return "recognised from the images only";
  const q = p.evidence_quote ? ` “${clip(p.evidence_quote, 80)}”` : "";
  return (p.evidence === "voiceover" ? "said in the voiceover" : p.evidence === "on_screen" ? "shown on screen" : `named in the ${EVIDENCE_LABEL[p.evidence]}`) + q;
}
// ---------- end evidence ----------

// Coordinates: Claude names the place, the point comes from (C) the same place already on the map
// (matched in OSM or placed by hand), else (A) OpenStreetMap via the geocode() SQL function, else Claude's estimate.
function samePlaceOnMap(f) {
  // A name in another script has no core words: without the filter it equalled every other such name nearby.
  const keys = [f.search, f.place_name].filter(Boolean).map((n) => coreWords(n).join(" ")).filter(Boolean);
  const hasLL = Number.isFinite(f.lat) && Number.isFinite(f.lng);
  return state.pins.find((p) => p.country === f.country && (p.geo_source === "osm" || p.geo_source === "manual") &&
    keys.includes(coreWords(p.place_name).join(" ")) && (!hasLL || kmBetween(f.lat, f.lng, p.lat, p.lng) <= MAX_KM)) || null;
}
// hours: the opening hours matter, so an old answer without them is refreshed.
export async function geocodeRows(q, cc, hours) {
  const list = toolValue(await state.mcp.callTool(SERVER, "geocode", { q: clip(q, 200), cc: (cc || "").toLowerCase(), ...(hours ? { hours: true } : {}) }, { cache: false }));
  return Array.isArray(list) ? list.map((c) => ({ ...c, lat: Number(c.lat), lng: Number(c.lng) })) : [];
}
// Nothing that fits under the name itself. A name that many places share needs its region with it (six answers, all of them in
// another city), and a mountain can be on the map without "Mount".
export async function lookAgain(f) {
  const place = { name: f.place_name, search: f.search, country: f.country, lat: f.lat, lng: f.lng, category: f.category };
  if (f.place_name && f.region && !fold(f.place_name).includes(fold(f.region))) {
    const m = pickCandidate(place, await geocodeRows(`${f.place_name}, ${f.region}`, f.country));
    if (m) return m;
  }
  const peak = f.category === "town" ? null : peakName(f.place_name) || peakName(f.search);
  return peak ? pickCandidate(place, (await geocodeRows(peak, f.country)).filter((c) => PEAK_TYPE.test(c.type || ""))) : null;
}
async function locatePlace(f) {
  if (!f.country) return { ...f, geo_source: "claude" };
  const same = samePlaceOnMap(f);
  if (same) return { ...f, lat: same.lat, lng: same.lng, geo_source: same.geo_source, precision: same.precision || "exact" };
  if (state.mode === "sql") {
    try {
      for (const q of [...new Set([f.search, f.place_name].filter(Boolean))]) {
        const m = pickCandidate({ name: f.place_name, search: f.search, country: f.country, lat: f.lat, lng: f.lng, category: f.category }, await geocodeRows(q, f.country));
        if (m) return { ...f, lat: m.lat, lng: m.lng, geo_source: "osm", precision: m.precision };
      }
      const again = await lookAgain(f).catch(() => null);
      if (again) return { ...f, lat: again.lat, lng: again.lng, geo_source: "osm", precision: again.precision };
      // Nothing under the full name: the name without its brackets is often near, so it only improves the estimate.
      const plain = plainName(f.place_name);
      const near = plain && pickCandidate({ name: plain, country: f.country, lat: f.lat, lng: f.lng, category: f.category }, await geocodeRows(plain, f.country));
      if (near) return { ...f, lat: near.lat, lng: near.lng, geo_source: "claude", precision: "area" };
    } catch (e) { console.warn("Lookup failed; keeping Claude's estimate", e); }
  }
  return { ...f, geo_source: "claude" };
}
export async function locateAll(list) {
  const out = [];
  for (const f of list) out.push(await locatePlace(f)); // one at a time: OpenStreetMap allows 1 request per second
  return out;
}
