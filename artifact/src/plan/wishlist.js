/** The wishlist: places per area, and the model's advice on them. */
import { clip, jsonObj, TXT, listOf, withSchema } from "../base/values.js";
import { state, userById } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { aiName } from "../reels/ai-messages.js";
import { renderPins } from "../map/view.js";
import { curPlan, PHASES } from "./model.js";
import { canPlan, clone } from "./store.js";
import { patchTrip } from "./sync.js";
import { tripNights } from "./day.js";
import { tripPlaces, placeRefs } from "./day-brief.js";
import { askJson } from "./day-draft.js";
import { hasPt } from "./route-draft.js";
import { noteClaudeError } from "./undo-by-hand.js";
import { tell } from "../base/tell.js";

// ---------- Wishlist triage ----------
// The trip's places in areas of ~35 km, north to south, one area card at a time. The planner marks each place must /
// nice / skip (or leaves it open) on a working copy (ui.wish.picks); Claude (quick tier, no tools: the area fits the
// prompt) proposes a verdict and a reason per place of the open area, filled in for undecided places only. "Save
// area" writes the area's verdicts in one trip write (every pin of a merged place gets the verdict).
// Not the quick tier: seasons, closures and reachability are advice, and the quick model is for sorting only.
export const WISH_TIER = "default", WISH_AREA_KM = 35, MAX_WISH_PLACES = 40, VERDICTS = ["must", "nice", "skip"];
export const VERDICT_BTN = { must: "Must", nice: "Nice", skip: "Skip" };
// Areas: [{key, name, lat, lng, places}], key = the id of the area's first (northernmost) place. Stable while
// verdicts change, so the open card never jumps.
export function placeAreas(plan) {
  const places = tripPlaces(plan).filter((x) => hasPt(x.p)).sort((a, b) => b.p.lat - a.p.lat || a.id.localeCompare(b.id)), areas = [];
  for (const x of places) {
    let a = areas.find((y) => distanceKm(y, x.p) <= WISH_AREA_KM);
    if (!a) areas.push(a = { key: x.id, lat: x.p.lat, lng: x.p.lng, places: [] });
    a.places.push(x);
  }
  for (const a of areas) { // named after its most common region, else its first place
    const n = new Map();
    for (const x of a.places) if (x.p.region) n.set(x.p.region, (n.get(x.p.region) || 0) + 1);
    const top = [...n].sort((p, q) => q[1] - p[1])[0];
    a.name = top && top[1] > 1 ? top[0] : a.places[0].p.place_name;
  }
  return areas;
}
// The planner's working copy for the open trip: {tripId, area, picks: {placeId: verdict|null}, claude: {placeId: {verdict, why}}, draft}.
export function wishEdit(plan) {
  const ui = state.planUi;
  if (!ui.wish || ui.wish.tripId !== plan.trip.id) ui.wish = { tripId: plan.trip.id, area: null, picks: {}, claude: {}, draft: null };
  return ui.wish;
}
export const pickOf = (w, x) => (Object.prototype.hasOwnProperty.call(w.picks, x.id) ? w.picks[x.id] : x.verdict);

export function setPick(plan, placeId, verdict) {
  const w = wishEdit(plan), x = tripPlaces(plan).find((y) => y.id === placeId);
  if (!x) return;
  const v = VERDICTS.includes(verdict) ? verdict : null;
  if (v === x.verdict) delete w.picks[placeId]; else w.picks[placeId] = v;
}
// What Claude sees: the trip frame, the area's places (short ids), the other areas in a line each.
function wishBrief(plan, area, places = area.places) {
  const t = plan.trip, pr = t.prefs || {}, ref = placeRefs(plan), w = wishEdit(plan);
  const people = new Set(tripPlaces(plan).flatMap((x) => x.savedBy));
  return {
    trip: { name: t.name, countries: t.countries, start_date: t.start_date, end_date: t.end_date, nights: tripNights(t), transport: t.transport || "not set",
      travellers: people.size || null, notes: pr.notes || null, pace: pr.pace || "medium", skip_categories: pr.skip_categories || [], start_place: t.start_place ? t.start_place.name : null, end_place: t.end_place ? t.end_place.name : null,
      route: plan.stops.map((s) => s.place_name) },
    area: { name: area.name, lat: +area.lat.toFixed(3), lng: +area.lng.toFixed(3) },
    places: places.slice(0, MAX_WISH_PLACES).map((x) => ({ id: ref.short(x), name: x.p.place_name, category: x.p.category, ...(x.p.region ? { region: x.p.region } : {}),
      km_from_centre: Math.round(distanceKm(area, x.p)), time_needed: x.p.time_needed || null, saved_by: x.savedBy.map((u) => (userById(u) || {}).name || "someone"),
      ...(x.p.geo_source === "claude" ? { approx: true } : {}), note: x.p.blurb ? clip(x.p.blurb, 160) : null, verdict: pickOf(w, x) || null })),
    other_areas: placeAreas(plan).filter((a) => a.key !== area.key).slice(0, 30).map((a) => `${a.name} (${a.places.length}, ${Math.round(distanceKm(area, a))} km)`),
  };
}
const wishSchema = () => ({ name: "verdicts", schema: jsonObj({ summary: TXT, places: listOf({ id: TXT, verdict: { type: "string", enum: VERDICTS }, why: TXT }) }) });
function wishPrompt(brief, asks) {
  const a = (asks || []).filter(Boolean); // with a wish the places of a category they skip are in the list too (skipByCategory)
  const L = ["You help travellers sort the places they saved from Instagram reels into a wishlist, one area at a time. One person plans; you propose, they decide.",
    "The trip and this area's places: " + JSON.stringify(brief),
    "Give every place of this area a verdict and one short reason (under 15 words):",
    "- must: saved by 2 or more people, or clearly a highlight of the trip. Tickets to book, a closed weekday or a trip across town don't make it less.",
    "- nice: worth it if the route passes.",
    "- skip: " + (a.length ? "its category is in skip_categories, " : "") + "out of season or closed on the trip dates, a duplicate of another place here, far off any sensible route, or hard to reach with the trip's transport (say so: e.g. no bus to the trailhead, a tour or taxi would do).",
    "- approx: true means the location is only a guess; say \"check where\" in the reason.",
    "- A verdict the planner already gave is a hint, not a rule: keep it unless there is a clear reason.",
    "- notes are the travellers' own words (interests, who travels): weigh them.",
    "Say \"check\" for anything that may be out of date (seasons, opening, prices)."];
  if (a.length) L.push("The planner asks: " + a.join(" / "));
  L.push('Reply with ONLY one JSON object: {"summary":"one line about the area","places":[{"id":"...","verdict":"must","why":"..."}]}, on one line.');
  return L.join("\n");
}
// Claude's answer → {verdicts: {placeId: {verdict, why}}, problems, summary}. Unknown ids and verdicts are dropped.
// A place 2 or more people saved is not skipped on Claude's word alone (its reason stays readable), unless they skip its
// category, said skip themselves, or gave a wish for the area (asked).
function checkVerdicts(plan, area, raw, asked = false) {
  const out = {}, problems = [], ref = placeRefs(plan), w = wishEdit(plan), skips = (plan.trip.prefs || {}).skip_categories || [], inArea = new Set(area.places.map((x) => x.id));
  const list = raw && typeof raw === "object" && Array.isArray(raw.places) ? raw.places : [];
  if (!list.length) return { verdicts: out, problems: [`${aiName()}'s answer had no verdicts.`], summary: null };
  for (const r of list) {
    const x = r && ref.find(r.id), v = String((r && r.verdict) || "").toLowerCase().trim();
    if (!x || !inArea.has(x.id)) { problems.push(`${aiName()} named a place that isn't in this area (${clip(String((r && (r.name || r.id)) || "?"), 40)}); left out.`); continue; }
    if (!VERDICTS.includes(v)) { problems.push(`${x.p.place_name}: “${clip(v, 20)}” isn't a verdict; left open.`); continue; }
    const keep = v === "skip" && !asked && x.savedBy.length > 1 && !skips.includes(x.p.category) && pickOf(w, x) !== "skip";
    if (keep) problems.push(`${aiName()} would skip ${x.p.place_name}, but ${x.savedBy.length} of you saved it: marked nice.`);
    out[x.id] = { verdict: keep ? "nice" : v, why: r.why ? clip(String(r.why), 160) : null };
  }
  const missed = area.places.slice(0, MAX_WISH_PLACES).filter((x) => !out[x.id]).length;
  if (missed) problems.push(`${missed} place${missed === 1 ? "" : "s"} got no verdict from ${aiName()}.`);
  return { verdicts: out, problems, summary: raw.summary ? clip(String(raw.summary), 240) : null };
}
// A category they skip needs no model: those places are skip, unless somebody marked one must or nice, or there is a wish for
// the area (it may be about them).
function skipByCategory(plan, area, asked) {
  const w = wishEdit(plan), skips = (plan.trip.prefs || {}).skip_categories || [], out = {};
  if (!asked) for (const x of area.places) if (skips.includes(x.p.category) && !["must", "nice"].includes(pickOf(w, x))) out[x.id] = { verdict: "skip", why: "A category you skip" };
  return out;
}
async function runVerdicts(plan, area, o) {
  const t0 = Date.now(), asked = (o.asks || []).some(Boolean), own = skipByCategory(plan, area, asked), left = area.places.filter((x) => !own[x.id]);
  if (!left.length) return { verdicts: own, problems: [], summary: null, seconds: 0, tier: null };
  const prompt = wishPrompt(wishBrief(plan, area, left), o.asks);
  const opts = withSchema({ modelTier: WISH_TIER, signal: o.signal, onText: ({ text }) => o.onText && o.onText(text) }, wishSchema);
  const { res, raw } = await askJson(prompt, opts);
  const r = checkVerdicts(plan, { ...area, places: left }, raw, asked);
  return { ...r, verdicts: { ...own, ...r.verdicts }, seconds: Math.round((Date.now() - t0) / 1000), tier: res.modelTierApplied || WISH_TIER };
}
// Ask Claude about the open area. Its verdicts go into the working copy for places still undecided (saved or picked
// by the planner: shown next to them only).
export async function suggestArea(ask) {
  const plan = curPlan(), ui = state.planUi;
  if (!plan || !ui || !state.sample || !canPlan()) return;
  const w = wishEdit(plan), areas = placeAreas(plan), area = areas.find((a) => a.key === w.area) || areas[0];
  if (!area) return;
  if (w.draft && w.draft.ctl) w.draft.ctl.abort();
  const d = w.draft = { area: area.key, status: "thinking", text: "", ctl: new AbortController() };
  const show = () => { if (state.planUi === ui && ui.wish === w && w.draft === d && state.panel === "plan" && ui.view === "wishlist" && ui.day == null) tell("plan"); };
  show();
  try {
    const r = await runVerdicts(plan, area, { asks: [ask], signal: d.ctl.signal,
      onText: (t) => { d.text = t; const el = w.draft === d && state.panel === "plan" && document.getElementById("wishStream"); if (el) el.textContent = t.slice(-300); } });
    if (w.draft !== d) return;
    const n = Object.keys(r.verdicts).length;
    for (const x of area.places) { const s = r.verdicts[x.id]; if (s) w.claude[x.id] = s; } // shown beside each place; "Use Claude's picks" applies them
    d.result = r; d.status = n ? "ready" : "error"; d.error = n ? null : { code: "plain", message: r.problems.join(" ") };
  } catch (e) {
    if (w.draft !== d) return;
    noteClaudeError(e);
    if (e && e.code === "cancelled") w.draft = null;
    else { d.status = "error"; d.error = e; }
  }
  d.ctl = null;
  show();
}
// Save the open area's picks: one trip write. The phase moves on to the wishlist (from prefs), and to the route once
// every place is decided. Returns {saved, open, next}: next = the key of the next area with open places.
// Write the picks of `places` (one trip write; every pin of a merged place gets the verdict; cleared = removed). A pick
// changed again while the write ran stays in the working copy for the next save. Returns {saved, open, undo}.
async function writePicks(plan, places) {
  const w = wishEdit(plan), all = placeAreas(plan).flatMap((a) => a.places);
  const change = places.filter((x) => Object.prototype.hasOwnProperty.call(w.picks, x.id) && w.picks[x.id] !== x.verdict);
  const sent = new Map(change.map((x) => [x.id, w.picks[x.id]]));
  const after = (x) => (sent.has(x.id) ? sent.get(x.id) : x.verdict);
  const open = all.filter((x) => !after(x)).length;
  let undo = null;
  if (change.length) {
    let was = null;
    const body = await patchTrip(plan.trip.id, (b) => {
      was = { wish: clone(b.wish ?? null), phase: b.phase };
      if (!b.wish || typeof b.wish !== "object") b.wish = {};
      for (const x of change) for (const id of x.pinIds) { if (sent.get(x.id)) b.wish[id] = sent.get(x.id); else delete b.wish[id]; }
      if (b.phase === "prefs") b.phase = "wishlist";
      if (b.phase === "wishlist" && !open) b.phase = "route";
    });
    plan.wish = { ...(body.wish || {}) }; plan.trip.phase = PHASES.includes(body.phase) ? body.phase : plan.trip.phase; plan.trip.plan_rev = body.rev;
    undo = { rev: body.rev, fields: was };
  }
  for (const [id, v] of sent) if (w.picks[id] === v) delete w.picks[id];
  for (const x of places) if (!sent.has(x.id) && Object.prototype.hasOwnProperty.call(w.picks, x.id) && w.picks[x.id] === x.verdict) delete w.picks[x.id];
  return { saved: change.length, open, undo };
}
// Every pick not saved yet, all areas (the wishlist saves by itself: a moment after a tap, and when the area changes).
const savePicks = (plan) => writePicks(plan, placeAreas(plan).flatMap((a) => a.places));
// Claude's suggestions for the open area's undecided places become picks (saved like any tap).
export function useClaudePicks(plan, area) {
  const w = wishEdit(plan); let n = 0;
  for (const x of area.places) { const c = w.claude[x.id]; if (c && !pickOf(w, x)) { w.picks[x.id] = c.verdict; n++; } }
  return n;
}
// Auto-save: one write a moment after the last tap; flushWish() saves now (area change, leaving the list).
let wishTimer = null, wishSaving = null;
export function queueWishSave(plan) { clearTimeout(wishTimer); wishTimer = setTimeout(() => flushWish(plan), 900); }
export async function flushWish(plan) {
  clearTimeout(wishTimer); wishTimer = null;
  if (wishSaving) { await wishSaving.catch(() => {}); }
  if (!state.planUi) return null; // the Plan tab was never opened: nothing picked
  const w = wishEdit(plan);
  if (!Object.keys(w.picks).length) return null;
  w.save = { state: "saving" };
  if (state.panel === "plan") tell("wishStatus");
  wishSaving = savePicks(plan);
  try {
    const r = await wishSaving;
    w.save = { state: "saved", at: Date.now() };
    if (state.panel === "plan") { if (r.saved && !r.open) tell("toast", "Every place is decided. Next: the route."); renderPins(); }
    return r;
  } catch (e) { w.save = { state: "error", error: e }; return null; }
  finally { wishSaving = null; if (state.panel === "plan") { if (Object.keys(w.picks).length && w.save.state === "saved") queueWishSave(plan); tell("plan"); } }
}
// The open area on the map: a ring around its places (renderRoute draws it).
export function wishRing(area) {
  const pts = area.places.map((x) => x.p).filter(hasPt);
  if (!pts.length) return null;
  const c = { lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length, lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length };
  return { ...c, km: Math.max(4, Math.max(...pts.map((p) => distanceKm(c, p))) + 3) };
}
