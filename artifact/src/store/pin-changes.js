/** Saving changes to pins and reels. */
import { COUNTRIES } from "../base/geo-data.js";
import { CATS } from "../base/constants.js";
import { clip, txtOr } from "../base/values.js";
import { CC_RE, countryAt } from "../base/countries.js";
import { uuid4 } from "../base/dates-ids.js";
import { pinsForReel, state, reelById } from "../base/state.js";
import { normPin } from "../base/rows.js";
import { write } from "./server.js";
import { loadData } from "./load.js";
import { nameKey } from "../merge.js";
import { EVIDENCE } from "../evidence.js";
import { KEEP_FRAMES, forgetFrames } from "../reels/media.js";
import { dbTry } from "../plan/store.js";

function pinInput(id, f) {
  const c = f.confidence == null || f.confidence === "" ? NaN : Number(f.confidence);
  return { id, place_name: clip(String(f.place_name || "Unnamed place"), 160), region: txtOr(f.region, 80), lat: Number(f.lat), lng: Number(f.lng),
    category: CATS.includes(f.category) ? f.category : "other", blurb: txtOr(f.blurb, 2000), time_needed: txtOr(f.time_needed, 80),
    confidence: Number.isFinite(c) ? Math.min(1, Math.max(0, c)) : null, manual: !!f.manual, country: CC_RE.test(f.country || "") ? f.country : null,
    geo_source: GEO_SOURCES.includes(f.geo_source) ? f.geo_source : f.manual ? "manual" : "claude", precision: PRECISIONS.includes(f.precision) ? f.precision : f.manual ? "exact" : null,
    evidence: EVIDENCE.includes(f.evidence) ? f.evidence : null, evidence_quote: txtOr(f.evidence_quote, 200) };
}
export const GEO_SOURCES = ["osm", "claude", "manual"], PRECISIONS = ["exact", "area", "region"];
// Which of the reel's current pin ids each new place keeps: its own id when the caller passes one (a pin placed by
// hand again), else a pin of the same name. Trip plans (wishlist verdicts, day items) point at pin ids, so a reel
// that is placed or processed again keeps its places in every plan.
function keptPinIds(reel, list) {
  const free = pinsForReel(reel.id).slice();
  const take = (p) => (free.splice(free.indexOf(p), 1), p.id);
  const ids = list.map((f) => { const p = f.id && free.find((x) => x.id === f.id); return p ? take(p) : null; });
  return list.map((f, i) => { if (ids[i]) return ids[i]; const k = nameKey(f.place_name || ""), p = k && free.find((x) => nameKey(x.place_name || "") === k); return p ? take(p) : uuid4(); });
}
const errOr = (e) => (e == null ? null : clip(String(e), 1000));
// Replaces all of the reel's pins with the given ones and sets the reel status (place_reel). Pins that stay
// (see keptPinIds) are updated in place; only the others are deleted. A placed reel's frames go in the same
// change; an unplaced one keeps them for a retry.
// pinsChange/statusChange give the change and what to change in the page once it is saved (done), so Process can
// save several reels in one write (saveBatch); opInsertPins/opSetStatus save one at once (manual edits).
export function pinsChange(reel, list, status, error) {
  const ids = keptPinIds(reel, list);
  const change = { type: "place_reel", reel_id: reel.id, status, error: errOr(error), pins: list.map((f, i) => pinInput(ids[i], f)) };
  // back: the pin ids the server gave back (null = not checked, sample data).
  const done = async (back) => {
    state.pins = state.pins.filter((p) => p.reel_id !== reel.id);
    reel.status = status; reel.error = error ?? null;
    if (!KEEP_FRAMES.has(status)) forgetFrames(reel);
    if (back && !ids.every((id) => back.has(id))) { await loadData(); throw { code: "no_id", message: "Saved, but the new pins did not come back. Reloaded the map." }; }
    const t = Date.now();
    const pins = list.map((f, i) => normPin({ ...f, id: ids[i], reel_id: reel.id, user_id: reel.user_id, manual: !!f.manual, created_at: new Date(t + i).toISOString() }));
    state.pins.push(...pins);
    return pins;
  };
  return { change, ids, done };
}
export async function opInsertPins(reel, list, status, error) {
  const w = pinsChange(reel, list, status, error);
  const r = await write([w.change]);
  return w.done(new Set(r.pins));
}
export function statusChange(reel, status, error) {
  const drop = !KEEP_FRAMES.has(status);
  const change = { type: "reel_status", reel_id: reel.id, status, error: errOr(error) };
  const done = async () => { reel.status = status; reel.error = error ?? null; if (drop) forgetFrames(reel); };
  return { change, ids: [], done };
}
export async function opSetStatus(reel, status, error) {
  const w = statusChange(reel, status, error);
  await write([w.change]);
  await w.done();
}
// Moves every pin of a merged place in one write (a hint placed this way places its reel).
export async function opMovePins(pins, lat, lng) {
  const round5 = (v) => Math.round(Number(v) * 1e5) / 1e5;
  const cc = countryAt(lat, lng) || pins[0].country;
  await write([{ type: "move_pins", pin_ids: pins.map((p) => p.id), lat: round5(lat), lng: round5(lng), country: cc || null }]);
  for (const pin of pins) {
    pin.lat = lat; pin.lng = lng; pin.manual = true; pin.country = cc; pin.geo_source = "manual"; pin.precision = "exact";
    const r = reelById(pin.reel_id); if (r && r.status === "unplaced") { r.status = "placed"; r.error = null; forgetFrames(r); }
  }
}
// "Looks right" on a pin whose name was only read from the video: it stays where it is and counts as confirmed by hand.
export const opConfirmPin = (pin) => opMovePins([pin], pin.lat, pin.lng);
export async function opAcceptHint(pin) {
  const r = reelById(pin.reel_id); if (!r) return;
  await opSetStatus(r, "placed", null);
}
export async function opDeletePin(pin) {
  // The reel only moves to Skipped when this was its last pin.
  await write([{ type: "delete_pin", pin_id: pin.id }]);
  state.pins = state.pins.filter((p) => p.id !== pin.id);
  const r = reelById(pin.reel_id); if (r && !pinsForReel(r.id).length) { r.status = "skipped"; forgetFrames(r); }
}
// Where a pin is used in trip plans, for the delete warning: lines ["NZ road trip: must-see, day 4", …], and whether
// any trip has a wishlist verdict / a day item for it.
export const VERDICT_LABEL = { must: "must-see", nice: "nice to have", skip: "skipped" };
export async function pinPlanUses(pin) {
  const rows = [];
  if (state.db) for (const t of state.trips) { // trip docs carry the wishlist; day docs the items
    const doc = state.tripDocs && state.tripDocs.get(t.id), verdict = doc && doc.wish ? doc.wish[pin.id] : null;
    if (verdict) rows.push({ trip: t.name, verdict, day_no: null });
    const days = await dbTry(() => state.db.collection(`trips/${t.id}/days`).get());
    for (const d of days.docs) { const b = d.data(); if ((b.variants || []).some((v) => (v.items || []).some((i) => i.pin_id === pin.id))) rows.push({ trip: t.name, verdict: null, day_no: b.day_no }); }
  }
  const by = new Map();
  for (const r of rows || []) {
    const e = by.get(r.trip) || { verdict: null, days: new Set() }; by.set(r.trip, e);
    if (r.verdict) e.verdict = r.verdict;
    if (r.day_no != null) e.days.add(Number(r.day_no));
  }
  const lines = [...by].map(([trip, e]) => `${trip}: ${[e.verdict && VERDICT_LABEL[e.verdict], e.days.size && (e.days.size > 1 ? "days " : "day ") + [...e.days].sort((a, b) => a - b).join(", ")].filter(Boolean).join(", ")}`);
  const all = [...by.values()];
  return { lines, wish: all.some((e) => e.verdict), days: all.some((e) => e.days.size) };
}
export async function opEditPin(pin, f, others = []) {
  if (f.category !== undefined && !CATS.includes(f.category)) throw new Error("Bad category");
  if (f.country != null && !(CC_RE.test(f.country) && COUNTRIES[f.country])) throw new Error("Bad country");
  if (f.country === undefined) f = { ...f, country: pin.country ?? null };
  // others: the place's other pins get the same name, category, region, country and time (not the blurb), in the same write.
  const rest = others.filter((o) => o.id !== pin.id), shared = { place_name: f.place_name, category: f.category, region: f.region || null, country: f.country, time_needed: f.time_needed || null };
  await write([{ type: "edit_pin", pin_id: pin.id, place_name: clip(String(f.place_name ?? pin.place_name ?? ""), 160), category: f.category ?? pin.category,
    blurb: txtOr(f.blurb, 2000), time_needed: txtOr(f.time_needed, 80), region: txtOr(f.region, 80), country: f.country || null, others: rest.map((o) => o.id) }]);
  Object.assign(pin, f);
  for (const o of rest) Object.assign(o, shared);
}

