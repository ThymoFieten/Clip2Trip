/** Checking the model's answer about a reel, and saving what holds up. */
import { COUNTRIES } from "../base/geo-data.js";
import { CATS, MAX_PLACES } from "../base/constants.js";
import { clip } from "../base/values.js";
import { countryAt, inCountry, countryName } from "../base/countries.js";
import { pinsChange, statusChange, opInsertPins, opSetStatus } from "../store/pin-changes.js";
import { aiName } from "./ai-messages.js";
import { EVIDENCE, checkEvidence, evidenceScore, EVIDENCE_LABEL } from "../evidence.js";
import { locateAll } from "./locate.js";

// Validate Claude's JSON. Returns {fields, hasCoords, unplaced, reason}.
function validateResult(r) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return { unplaced: true, hasCoords: false, reason: `${aiName()} returned no usable answer`, fields: {} };
  const s = (v, n) => (v == null || v === "" ? null : clip(String(v).trim(), n) || null);
  const lat = r.lat == null || r.lat === "" ? NaN : Number(r.lat), lng = r.lng == null || r.lng === "" ? NaN : Number(r.lng);
  const hasLL = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 85 && Math.abs(lng) <= 180;
  // The point must lie in the country Claude named. Without a (known) code, the country under the point is used.
  let country = String(r.country || "").toUpperCase().trim();
  if (!COUNTRIES[country]) country = hasLL ? countryAt(lat, lng) || "" : "";
  const inBox = hasLL && !!country && inCountry(country, lat, lng);
  let cat = String(r.category || "").toLowerCase().trim(); if (!CATS.includes(cat)) cat = "other";
  let blurb = s(r.blurb, 400);
  if (blurb) { const w = blurb.split(/\s+/); if (w.length > 25) blurb = w.slice(0, 25).join(" ").replace(/[,;:.]?$/, "…"); blurb = clip(blurb, 220); }
  const prec = ["exact", "area", "region"].includes(r.precision) ? r.precision : "area";
  const fields = { place_name: s(r.place_name, 120), search: s(r.search, 120), region: s(r.region, 80), country: country || null, lat, lng, category: cat, blurb, time_needed: s(r.time_needed, 40), precision: prec, manual: false,
    evidence: EVIDENCE.includes(r.source) ? r.source : "visual", evidence_quote: s(r.quote, 200) };
  let reason = s(r.reason, 300);
  const saidUnplaced = r.unplaced === true || r.unplaced === "true";
  if (!inBox && hasLL) reason = reason || (country ? `Suggested location is outside ${countryName(country)}` : "Suggested location is not in any known country");
  if (!reason && (saidUnplaced || !inBox)) reason = "Could not tell where this is";
  return { fields, hasCoords: inBox, unplaced: saidUnplaced || !inBox, reason };
}
// Claude's whole answer: {places: [...]} (or a single place object) or the unplaced form.
// `places`: every place with a point inside its country; `evidenced`: those whose name we could check.
export function validateAnswer(raw, reel, hadImages) {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const list = Array.isArray(raw) ? raw : Array.isArray(obj.places) ? obj.places : obj.unplaced === true || obj.unplaced === "true" || "place_name" in obj || "lat" in obj ? [obj] : [];
  // A model stuck in a loop names one place again and again (Groq's qwen: Kinkaku-ji ten times in one answer): a
  // place with the same name within ~5 km of one already in the answer is left out.
  const seen = [];
  const all = list.slice(0, 50).map(validateResult).filter((v) => {
    const k = String(v.fields.place_name || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
    if (!k || !v.hasCoords) return true;
    const again = seen.some((s) => s.k === k && Math.abs(s.lat - v.fields.lat) < 0.05 && Math.abs(s.lng - v.fields.lng) < 0.07);
    if (!again) seen.push({ k, lat: v.fields.lat, lng: v.fields.lng });
    return !again;
  }).slice(0, MAX_PLACES);
  const places = all.filter((v) => v.hasCoords).map((v) => {
    const ev = checkEvidence(v.fields, reel || {}, hadImages);
    return { ...v.fields, ...ev, place_name: v.fields.place_name || (v.unplaced ? "Possible spot" : "Unnamed place"), said_unplaced: v.unplaced };
  });
  const evidenced = places.filter((f) => !f.said_unplaced && f.evidence !== "visual");
  const reason = (all.find((v) => v.reason) || {}).reason || clip(String(obj.reason || ""), 300) || "Could not tell where this is";
  return { places, evidenced, reason };
}
// A reel is placed when at least one place is named in text we could check (or on screen) AND OpenStreetMap
// finds it. Its pins are then every place with checked evidence (the ones OpenStreetMap missed show dashed,
// "check it"). Otherwise every guess becomes a hint and the reel waits in "Need a spot".
// In a Process run the result joins the run's batch (job.batch, saved every few reels); else it is saved at once.
export function addStats(stats, d) { for (const k of Object.keys(d || {})) stats[k] = (stats[k] || 0) + d[k]; }
async function saveReel(reel, job, list, status, why, stat, trace) {
  // The pins as the model's reading left them: what a person changes later is held against this (npm run reels -- report).
  if (trace) trace.places = list.map((f) => ({ name: clip(f.place_name, 160), country: f.country || null, lat: f.lat, lng: f.lng, evidence: f.evidence }));
  if (job.batch) {
    const w = list.length ? pinsChange(reel, list, status, why) : statusChange(reel, status, why);
    if (trace) w.change.read = trace; // an older server leaves it out
    job.batch.add(reel, w, stat); return;
  }
  await (list.length ? opInsertPins(reel, list, status, why) : opSetStatus(reel, status, why));
  addStats(job.stats, stat);
}
export async function applyResult(reel, raw, job, hadImages = job.hadImages, trace = null) {
  const v = validateAnswer(raw, reel, hadImages);
  // What the model said, kept with the reel: later corrections can then be held against it (npm run reels -- report).
  const located = await locateAll(v.places);
  const found = (f) => f.geo_source === "osm" || f.geo_source === "manual";
  const sure = located.filter((f) => !f.said_unplaced && f.evidence !== "visual");
  const score = (f) => ({ ...f, confidence: evidenceScore(f.evidence, found(f), f.said_unplaced) });
  if (sure.some(found)) {
    const pins = sure.map(score);
    await saveReel(reel, job, pins, "placed", null, { placed: 1, places: pins.length }, trace);
    return;
  }
  const hints = located.map(score).sort((a, b) => b.confidence - a.confidence);
  const miss = sure[0];
  const reason = miss ? `Named in the ${EVIDENCE_LABEL[miss.evidence]}, but "${miss.search || miss.place_name}" wasn't found on OpenStreetMap: check the spot`
    : hints.some((f) => !f.said_unplaced) ? "Only recognised from the images: nothing names the place" : v.reason;
  await saveReel(reel, job, hints, "unplaced", reason, { unplaced: 1 }, trace);
}
