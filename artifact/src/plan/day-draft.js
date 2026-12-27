/** The model drafts one day: the question, the checks, and accepting it. */
import { sleep } from "../base/browser.js";
import { clip, num } from "../base/values.js";
import { countryAt, countryName } from "../base/countries.js";
import { uuid4 } from "../base/dates-ids.js";
import { state } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { aiName, sampleCopy } from "../reels/ai-messages.js";
import { pickCandidate } from "../geomatch.js";
import { geocodeRows } from "../reels/locate.js";
import { parseAnswer } from "../reels/read.js";
import { renderPins } from "../map/view.js";
import { curPlan } from "./model.js";
import { clone, canPlan } from "./store.js";
import { ROUTED, routedLeg, writeDay } from "./sync.js";
import { toMin, fmtMin, checkDay, dayFaults, easeTimes } from "../daycheck.js";
import { dayPrefs, stopById, planDays, shownVariant } from "./day.js";
import {
  placeRefs, compactVariant, MAX_DRAFT_ITEMS, MAX_DRAFT_LEGS, stopForDay, startOfDay, dayDate, dayBrief, nearbyPlaces,
  placesAlong, notForDay, DRAFT_TIER, daySegments, offRoute,
} from "./day-brief.js";
import { samePt, NULLISH, hasPt } from "./route-draft.js";
import { rideKind, lookUpRide, applyRide, fixFlight, learnHours, keepHours, hoursIn, shutItems, shutOn } from "./facts.js";
import { PLAN_STOP, noteClaudeError, daySnap, dayChanges } from "./undo-by-hand.js";
import { renderRoute } from "./on-map.js";
import { renderPlan } from "../plan-screens/overview.js";
import { paintDraftRows } from "../plan-screens/day.js";
import { placeKey, samePlaceName, isPlaceName } from "../plan-screens/timeline.js";

// Items in time order; an untimed item stays after the item it followed.
function timeOrder(items) {
  let last = -1;
  return items.map((it, i) => ({ it, i, k: it.start_time ? (last = toMin(it.start_time)) : last })).sort((a, b) => a.k - b.k || a.i - b.i).map((x, i) => Object.assign(x.it, { seq: i }));
}
// What is booked in `from` (the day as planned) is fixed: in `v`, a new version of that day, it keeps its tick, its time and
// its booking details, and it comes back when the model left it out. Returns what that changed, in words.
function keepBooked(plan, from, v) {
  const notes = [], ref = placeRefs(plan), same = (a, b) => !!a && !!b && placeKey(a) !== "" && placeKey(a) === placeKey(b);
  for (const x of v.items.concat(v.travel)) delete x.booked;
  const taken = new Set(), pick = (list, tests) => { for (const t of tests) { const k = list.findIndex((x) => !taken.has(x) && t(x)); if (k >= 0) return k; } return -1; };
  const fixed = (name, what) => notes.push(`${name} is booked, so it ${what}. To change that, untick it under Bookings first.`);
  for (const b of ((from && from.items) || []).filter((i) => i.booked)) {
    const k = pick(v.items, [(x) => !!b.pin_id && !!x.pin_id && ref.pin(x.pin_id) === ref.pin(b.pin_id), (x) => same(x.title, b.title), (x) => same(x.place_name, b.place_name), (x) => !b.pin_id && !x.pin_id && samePlaceName(x.title, b.title)]);
    const was = v.items[k], kept = { ...clone(b), start_time: b.start_time || (was ? was.start_time : null), minutes: b.minutes ?? (was ? was.minutes : null) };
    if (!was) { v.items.push(kept); fixed(b.title, "stays on this day"); }
    else { if (was.start_time !== kept.start_time) fixed(b.title, `keeps its time (${kept.start_time})`); v.items[k] = kept; }
    taken.add(kept);
  }
  v.items = timeOrder(v.items);
  for (const b of ((from && from.travel) || []).filter((l) => l.booked)) {
    const mode = (x) => String(x.mode).toLowerCase() === String(b.mode).toLowerCase(), ends = (x) => (samePt(x.from_pt, b.from_pt) && samePt(x.to_pt, b.to_pt)) || (samePlaceName(x.from, b.from) && samePlaceName(x.to, b.to));
    const k = pick(v.travel, [(x) => mode(x) && ends(x), (x) => mode(x) && !!b.line && same(x.line, b.line), ends]);
    const was = v.travel[k], kept = clone(b), name = `The ${b.line || b.mode}${b.to ? " to " + b.to : ""}`;
    if (!was) { const at = v.travel.findIndex((x) => toMin(x.depart) != null && toMin(b.depart) != null && toMin(x.depart) > toMin(b.depart)); v.travel.splice(at < 0 ? v.travel.length : at, 0, kept); fixed(name, "stays on this day"); }
    else { if (was.depart !== b.depart && b.depart) fixed(name, `keeps its time (${b.depart})`); v.travel[k] = kept; }
    taken.add(kept);
  }
  return notes;
}
// The prompt (the day rules). o: {routed, current, previous, asks, inline: {brief, places}}.
function draftPrompt(n, o) {
  const L = [`You plan day ${n} of a trip for travellers who saved places from Instagram reels. One person plans; you propose, they decide.`,
    "The day's frame and the saved places nearby are below.",
    "Estimate every leg's minutes yourself" + (o.routed ? " (the map then times road legs with a routing service)." : ".") +
    " For self-drive, add time for campervans, mountain or unpaved roads and a break every ~2 h."];
  L.push("Rules:",
    "- Timed items (start_time HH:MM, minutes) that fit the pace: activity_hours of activities, not counting travel and meals. Start no earlier than wake unless the day only works early (say why in tips). Leave margin around scheduled departures.",
    "- Travel: keep self-drive under drive_normal_min, never over drive_max_min; all travel under travel_max_min, except on a travel day: when the day's big move (route_leg) is a long flight, night train, bus or ferry, set travel_day true, plan little else around it, and travel_max_min doesn't apply.",
    "- rhythm: averages over the trip, not rules. About every easy_day_about_every_days days an easy day (little travel, 2 h of activities at most; see days_since_easy_day); long days and early starts about as often as given. When the route needs two long days close together, allow it and keep the days around them lighter; say so in tips.",
    "- Saved places: include the 'must' places near the route that fit; a must that the notes rule out for someone in the group (stairs with a wheelchair) stays off, unless they are happy to split up: name it in tips; don't repeat places_used_on_other_days. Give a saved place's id as place_id; the map fills in its name and point.",
    "- Places nobody saved (a café, a lookout, a station, the campsite) have no place_id, but a place_name and lat/lng. Keep them few.",
    "- travel: legs from where the day starts, between the places, to where they sleep. from and to are the exact title or place_name of an item, or the name of where the day starts or they sleep: the map knows those points. Only another spot (a station, a car park, a pier) needs its own from_pt or to_pt. Scheduled transport (train, bus, ferry, flight) also gets depart / arrive (HH:MM), line, cost per person + currency, and book_ahead + book_note when seats must be booked.",
    "- Meals only where they matter (a booked dinner, a known café stop): kind meal. Extras for if there is time: optional true.",
    "- Paid things: cost per person + currency; book_ahead + book_note when it sells out, and for the shuttle, permit or hut a hike needs.",
    ...(o.inline && o.inline.brief.budget_left_pp != null ? ["- Budget: budget_left_pp is what the other days leave, per person, for budget_left_days days with this one. Keep this day to its share; only what the trip needs (a night train, a must) may cost more. When it is tight, take the bus instead of a taxi, and simple food."] : []),
    "- tips: one or two short sentences, under 200 characters: only what matters most for this day (a tide, a closing day, what to bring). Say \"check\" for anything that may be out of date. Put booking details in book_note, not in tips.",
    "- Use what you know about the country: season and daylight on the date, weekday opening hours, holidays, road rules, where sleeping is allowed. Never plan a place on a weekday it is closed, or one with closed_today.",
    "- notes are the travellers' own words about every day (who travels, what they like, food): plan for them.");
  if (o.outline) L.push("The outline of the whole trip gives this day: " + JSON.stringify(o.outline) + ". Plan its places on this day where they fit; leave the places it keeps for other days to those days." +
    (o.outline.unfit ? " Someone in the group can't do the places under unfit: keep them off this day. One with say_so belongs near this day: name it in tips with the reason, and plan something like it that everyone can do when there is one nearby and room for it. Say nothing about the others: another day does." : ""));
  if (o.inline) L.push("Day: " + JSON.stringify(o.inline.brief), "Saved places nearby: " + JSON.stringify(o.inline.places), ...(o.inline.along && o.inline.along.length ? ["Saved places along the drive, in driving order: " + JSON.stringify(o.inline.along)] : []));
  if (o.previous) L.push("Your previous proposal for this day: " + JSON.stringify(compactVariant(o.previous, o.ref)));
  else if (o.current && o.current.items.length) L.push("The day as planned now (rework it; keep what still works): " + JSON.stringify(compactVariant(o.current, o.ref)));
  const planned = o.previous || o.current;
  if (planned && planned.items.concat(planned.travel).some((x) => x.booked)) L.push("What is marked booked is paid and fixed: keep it on this day at its own time, and plan the rest around it.");
  const asks = (o.asks || []).filter(Boolean).map((a) => clip(a, 300));
  // Every wish so far, not only the newest: "add a lunch stop" must not undo "no hiking, sore knee".
  if (asks.length > 1 && o.previous) L.push("Earlier wishes for this day, which still apply: " + asks.slice(0, -1).join(" / "));
  if (asks.length) L.push("Wishes come before the musts and before what was planned: drop or replace every stop that goes against one, also a must, also when it could be kept short (rain or \"indoor\": parks, open-air shrines, gardens, viewpoints and walks are outdoors). Name a dropped must in tips, so it can go on another day.");
  if (asks.length) L.push(o.previous ? "Change it as asked now: " + asks[asks.length - 1] : "The planner's wishes for this day" + (asks.length > 1 ? " (the newest last)" : "") + ": " + asks.join(" / "));
  if (o.fix && o.fix.length) L.push("Your previous proposal has problems the map found. Fix them and keep the rest: " + o.fix.map((f) => clip(f, 200)).join(" / "));
  // Answers cost the most time and tokens: what the map fills in itself, or reads the same when it is missing, isn't asked for.
  L.push("Reply with ONLY one JSON object on one line, no other text. This shows every field there is; leave out each one that doesn't apply (never write null, false or \"\"):",
    `{${o.quiet ? "" : '"summary":"one line",'}"items":[{"start_time":"HH:MM","minutes":0,"title":"","kind":"activity|meal|other","place_id":"id of a saved place"},{"start_time":"HH:MM","minutes":0,"title":"","kind":"meal","place_name":"","lat":0,"lng":0,"optional":true,"cost":0,"currency":"","book_ahead":true,"book_note":""}],` +
    `"travel_day":true,"travel":[{"from":"","to":"","mode":"drive|campervan|walk|bike|bus|train|ferry|flight|taxi","minutes":0${o.routed ? "" : ',"km":0'}},{"from":"","to":"","mode":"train","minutes":0,"depart":"HH:MM","arrive":"HH:MM","line":"","cost":0,"currency":"","book_ahead":true,"book_note":"","from_pt":{"lat":0,"lng":0},"to_pt":{"lat":0,"lng":0}}],"tips":""}`);
  return L.join("\n");
}
// The answer as a day variant, checked: titles, HH:MM times, known places (by short id),
// at most MAX_DRAFT_ITEMS items and MAX_DRAFT_LEGS legs. problems = what was fixed or dropped; warnings = checkDay + wishlist.
function checkProposal(plan, n, raw, routed, base) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.items)) return { variant: null, problems: [`${aiName()}'s answer had no items.`], warnings: [] };
  const problems = [], notes = [], ref = placeRefs(plan), find = ref.find;
  const hh = (v) => (/^\d{1,2}:\d{2}$/.test(String(v ?? "").trim()) && toMin(v) < 24 * 60 ? fmtMin(toMin(v)) : null);
  const txt = (v, max) => (v == null || v === "" || NULLISH.test(String(v)) ? null : clip(String(v).trim(), max) || null);
  const cur = (v) => (/^[A-Za-z]{3}$/.test(String(v || "")) ? String(v).toUpperCase() : null);
  const items = [];
  if (raw.items.length > MAX_DRAFT_ITEMS) problems.push(`Only the first ${MAX_DRAFT_ITEMS} items were kept.`);
  for (const r of raw.items.slice(0, MAX_DRAFT_ITEMS)) {
    // No title: the place's name says enough. Dropping such items could leave the whole day empty.
    const title = r && typeof r === "object" ? txt(r.title, 120) || txt(r.place_name, 120) || (r.place_id && find(r.place_id) ? find(r.place_id).p.place_name : null) : null;
    if (!title) { problems.push("An item without a title was left out."); continue; }
    const time = hh(r.start_time);
    if (r.start_time != null && r.start_time !== "" && !time) problems.push(`“${clip(title, 40)}” had no valid time; it is untimed now.`);
    // A saved place the model added as its own (by name, within 5 km) is that saved place.
    const named = !r.place_id && r.place_name ? ref.places.find((x) => isPlaceName(x.p.place_name, r.place_name) && num(r.lat) != null && distanceKm({ lat: num(r.lat), lng: num(r.lng) }, x.p) <= 5) : null;
    const pl = r.place_id ? find(r.place_id) : named;
    if (r.place_id && !pl) problems.push(`“${clip(title, 40)}” pointed at a place that isn't on this trip; it counts as ${aiName()}'s addition.`);
    if (pl && pl.verdict === "skip") notes.push(`${pl.p.place_name} is marked skip on the wishlist.`);
    const other = pl && plan.days.find((v) => v.day_no !== n && v.items.some((i) => i.pin_id && pl.pinIds.includes(i.pin_id)));
    if (other) notes.push(`${pl.p.place_name} is also on day ${other.day_no}.`);
    const lat = num(r.lat), lng = num(r.lng), ok = lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    items.push({ id: uuid4(), seq: 0, start_time: time, minutes: num(r.minutes) != null ? Math.max(0, Math.round(num(r.minutes))) : null,
      kind: ["activity", "meal", "other"].includes(r.kind) ? r.kind : "activity", title, pin_id: pl ? pl.id : null, source: pl ? "reel" : "claude",
      place_name: pl ? pl.p.place_name : txt(r.place_name, 120), lat: pl ? pl.p.lat : ok ? lat : null, lng: pl ? pl.p.lng : ok ? lng : null,
      ...(pl ? {} : { approx: true }), optional: r.optional === true, cost: num(r.cost), currency: cur(r.currency), book_ahead: r.book_ahead === true, book_note: txt(r.book_note, 160) });
  }
  if (!items.length) return { variant: null, problems: problems.concat(`${aiName()}'s answer had no usable items.`), warnings: [] };
  const sorted = timeOrder(items);
  const pt = (p) => (p && num(p.lat) != null && num(p.lng) != null ? { lat: num(p.lat), lng: num(p.lng) } : null);
  const rawLegs = Array.isArray(raw.travel) ? raw.travel : [];
  if (rawLegs.length > MAX_DRAFT_LEGS) problems.push(`Only the first ${MAX_DRAFT_LEGS} travel legs were kept.`);
  const travel = []; // a flight is always booked ahead, also when the model forgets to say so
  for (const l of rawLegs.slice(0, MAX_DRAFT_LEGS)) {
    if (!l || typeof l !== "object" || !(num(l.minutes) > 0)) { problems.push("A travel leg without a duration was left out."); continue; }
    travel.push({ from: txt(l.from, 80), to: txt(l.to, 80), mode: (txt(l.mode, 20) || "drive").toLowerCase(), minutes: Math.round(num(l.minutes)), km: num(l.km),
      depart: hh(l.depart), arrive: hh(l.arrive), line: txt(l.line, 80), cost: num(l.cost), currency: cur(l.currency), book_ahead: l.book_ahead === true || /^flight$/i.test(String(l.mode).trim()), book_note: txt(l.book_note, 160),
      est: routed ? l.est !== false : true, from_pt: pt(l.from_pt), to_pt: pt(l.to_pt) });
  }
  const tonight = stopForDay(plan, n);
  // The model gives a point only for a spot the map doesn't know; the other legs get the points of the places they name.
  const known = [...sorted.filter((i) => Number.isFinite(i.lat) && Number.isFinite(i.lng)).flatMap((i) => [[i.title, i], [i.place_name, i]]),
    [((startOfDay(plan, n) || {}).place_name || (startOfDay(plan, n) || {}).name), startOfDay(plan, n)], [tonight && tonight.place_name, tonight],
    ...plan.stops.map((s) => [s.place_name, s]), [plan.trip.start_place && plan.trip.start_place.name, plan.trip.start_place], [plan.trip.end_place && plan.trip.end_place.name, plan.trip.end_place],
    ...ref.places.map((x) => [x.p.place_name, x.p])].filter(([name, p]) => name && hasPt(p));
  // The whole name first: "Hahei" is the town they sleep in, not "Lunch in Hahei".
  const ptOf = (name) => { const k = name && (known.find(([nm]) => placeKey(nm) !== "" && placeKey(nm) === placeKey(name)) || known.find(([nm]) => samePlaceName(nm, name))); return k ? { lat: k[1].lat, lng: k[1].lng } : null; };
  for (const l of travel) { if (!l.from_pt) l.from_pt = ptOf(l.from); if (!l.to_pt) l.to_pt = ptOf(l.to); }
  const variant = { id: uuid4(), day_no: n, date: dayDate(plan, n), branch: base ? base.branch : null, branch_label: base ? base.branch_label : null,
    stop_id: (base && base.stop_id) || (tonight ? tonight.id : null), ...(raw.travel_day === true ? { travel_day: true } : {}), tips: txt(raw.tips, 300), travel, items: sorted, rev: 0 };
  notes.push(...keepBooked(plan, base, variant));
  return { variant, problems, notes, warnings: checkDay(variant.items, variant.travel, dayPrefs(variant, plan.trip.prefs || {})).concat(notes), summary: txt(raw.summary, 200) };
}
// One draft round with Claude. Returns checkProposal's result plus how it went.
// One draft with the model. Everything the day needs goes into the prompt (one question, no tool rounds: each round
// would re-read it all). Then the page does what the model can't: it looks up the spots of places nobody saved, times
// the road legs at the computer, checks the day, and sends what can't work back once to be fixed. o.outline: this day's
// part of the whole-trip outline (buildDays); o.taken: the places (ids) it keeps for other days or for none; o.quiet: nobody
// reads the summary.
export async function runDraft(plan, n, o) {
  const t0 = Date.now(), ref = placeRefs(plan), routed = state.mode === "sql" && !!state.mcp;
  const brief = dayBrief(plan, n), seen = new Set(), places = [];
  // Without a wish, a place that can't go on this day isn't offered, instead of asking the model to leave it alone. With a
  // wish ("the museum on this day after all") it sees them all.
  const wishes = (o.asks || []).some(Boolean), date = dayDate(plan, n);
  const closed = wishes ? new Set() : notForDay(plan, n, o.current || o.previous, o.taken);
  for (const at of [brief.starts_at, brief.sleeps_at]) if (at && at.lat != null) for (const p of nearbyPlaces(plan, at.lat, at.lng, 50, 30, closed)) if (!seen.has(p.id)) { seen.add(p.id); places.push(p); }
  const inline = { brief, places, along: placesAlong(plan, n, o.current, 20, 30, closed) };
  // Places that are shut that day are left out too, or say so when a wish shows them all.
  await learnHours([...new Set(places.concat(inline.along).map((r) => ref.find(r.id)).filter(Boolean).map((x) => x.p))], o.signal);
  const shutRow = (r) => { const x = ref.find(r.id); return !!x && shutOn(x.p, date) === true; };
  for (const k of ["places", "along"]) inline[k] = wishes ? inline[k].map((r) => (shutRow(r) ? { ...r, closed_today: true } : r)) : inline[k].filter((r) => !shutRow(r));
  let calls = 0, fixed = false;
  const ask = async (extra) => {
    const { res, raw, calls: asked } = await askJson(draftPrompt(n, { ...o, ...extra, routed, inline, ref }), { modelTier: DRAFT_TIER, signal: o.signal, onText: ({ text }) => o.onText && o.onText(text) });
    calls += asked;
    const out = checkProposal(plan, n, raw, false, o.current);
    if (out.variant) out.faults = await finishDraft(plan, n, out);
    return { out, res };
  };
  let { out, res } = await ask({});
  const hard = (x) => (x.faults || []).filter((f) => f.hard).map((f) => f.text);
  if (out.variant && hard(out).length && !o.noFix && !(o.signal && o.signal.aborted)) {
    try {
      const again = await ask({ previous: out.variant, fix: hard(out) });
      // Fewer faults win; as many, then the day that misses by less (125 min of travel instead of 144, with a max of 120).
      const was = hard(out).length, now = hard(again.out).length, over = (x) => (x.faults || []).reduce((s, f) => s + (f.hard ? f.over || 0 : 0), 0);
      if (again.out.variant && (now < was || (now === was && over(again.out) < over(out)))) { out = again.out; res = again.res; fixed = true; }
    } catch (e) { if (e && PLAN_STOP.has(e.code)) throw e; } // the first draft still stands
  }
  return { ...out, calls, fixed, seconds: Math.round((Date.now() - t0) / 1000), tier: res.modelTierApplied || DRAFT_TIER, truncated: !!res.truncated };
}
// The answer as JSON; one cut off by the length limit says so (instead of "wasn't a day plan").
function answerOf(res) {
  try { return parseAnswer(res.text); }
  catch (e) { if (res.truncated) throw { code: "cut_off", message: `${aiName()}'s answer was cut off before the end.` }; throw e; }
}
// One planner question whose answer has to be JSON: an answer that can't be read is asked once more (a cut-off one isn't:
// it would be cut off again). Gives { res, raw, calls }.
export async function askJson(prompt, opts) {
  const res = await askPlanner(prompt, opts);
  try { return { res, raw: answerOf(res), calls: 1 }; }
  catch (e) { if (!e || e.code !== "invalid_json" || (opts.signal && opts.signal.aborted)) throw e; }
  const again = await askPlanner(prompt, opts);
  return { res: again, raw: answerOf(again), calls: 2 };
}
// After the model: spots for places nobody saved (OpenStreetMap at the computer; else they stay "approximate"),
// routed times for road legs, then the checks. Returns the faults ({text, hard}); out.warnings gets their texts.
const FAR_KM = 120;
// A place the model adds to a day fits between the stops around it, so a namesake further off is another one (a restaurant
// in Hanoi was found 32 km away, in Bắc Ninh).
const ADDED_KM = 10;
// A ride that doesn't go weighs as much as a day that misses by two hours, less than a place that is shut or in another country.
const NO_RIDE_MIN = 120;
async function finishDraft(plan, n, out) {
  const v = out.variant, extra = [], t = plan.trip;
  // How far a place is from the day: from its drive (a lunch halfway along a long drive is on the way), else from
  // where it starts and where they sleep.
  const ends = [startOfDay(plan, n), stopById(plan, v.stop_id) || stopForDay(plan, n)].filter(hasPt);
  const offDay = (p) => { const segs = daySegments(plan, n, v); return segs.length ? offRoute(p, segs).km : ends.length ? Math.min(...ends.map((e) => distanceKm(e, p))) : 0; };
  let looked = 0;
  for (const it of v.items) {
    if (it.pin_id || it.booked || !hasPt(it)) continue;
    const was = { lat: it.lat, lng: it.lng };
    let rows = null;
    if (state.mode === "sql" && state.mcp && it.place_name && looked < 6) {
      looked++;
      try {
        const cc = countryAt(it.lat, it.lng) || (t.countries || [])[0] || "";
        rows = await geocodeRows(it.place_name, cc, true);
        const m = pickCandidate({ name: it.place_name, country: cc, lat: it.lat, lng: it.lng, category: it.kind === "meal" ? "food" : "other" }, rows, ADDED_KM);
        if (m) { it.lat = m.lat; it.lng = m.lng; delete it.approx; }
      } catch (e) { console.warn("Looking up a planned place failed", e); }
    }
    if (it.lat !== was.lat || it.lng !== was.lng) for (const l of v.travel) { if (samePt(l.from_pt, was)) l.from_pt = { lat: it.lat, lng: it.lng }; if (samePt(l.to_pt, was)) l.to_pt = { lat: it.lat, lng: it.lng }; }
    if (rows && !it.approx) keepHours(it, hoursIn({ ...it, category: it.kind === "meal" ? "food" : "other" }, rows));
    const cc = countryAt(it.lat, it.lng);
    if (cc && (t.countries || []).length && !t.countries.includes(cc)) extra.push({ text: `"${it.title}" lies in ${countryName(cc)}, not on this trip: check where it is`, hard: true, over: 1000 });
    else if (offDay(it) > FAR_KM) extra.push({ text: `"${it.title}" is ${Math.round(offDay(it))} km off the day's way: check where it is`, hard: true, over: 1000 });
  }
  // Opening days from OpenStreetMap, not from the model's memory.
  const date = dayDate(plan, n);
  await learnHours(v.items.map((it) => it.pin_id && !it.booked && state.pins.find((p) => p.id === it.pin_id)).filter(Boolean));
  for (const text of shutItems(v, date)) extra.push({ text, hard: true, over: 1000 });
  if (state.mode === "sql" && state.mcp) {
    for (const l of v.travel.slice(0, MAX_DRAFT_LEGS)) {
      const mode = ROUTED[String(l.mode).toLowerCase()], kind = mode ? null : rideKind(l.mode);
      if (kind && kind !== "flight" && l.est && !l.booked) {
        try { const ride = await lookUpRide(l, kind, date), odd = ride && applyRide(l, ride); if (odd) extra.push({ text: odd, hard: true, over: NO_RIDE_MIN }); }
        catch (e) { console.warn("Looking up a timetable failed", e); }
        continue;
      }
      if (!mode || !l.est || l.booked || !hasPt(l.from_pt) || !hasPt(l.to_pt)) continue;
      try { const r = await routedLeg(l, mode); if (r) { l.minutes = r.minutes; if (r.km != null) l.km = Math.round(r.km); l.est = false; } }
      catch (e) { console.warn("Routing a planned leg failed", e); }
    }
  }
  for (const l of v.travel) if (rideKind(l.mode) === "flight" && l.est && !l.booked) { const odd = fixFlight(l); if (odd) (out.notes ||= []).push(odd + "."); }
  if (!extra.length) v.items = easeTimes(v.items, v.travel, dayPrefs(v, t.prefs || {})) || v.items;
  const faults = dayFaults(v.items, v.travel, dayPrefs(v, t.prefs || {})).concat(extra);
  out.warnings = faults.map((f) => f.text).concat(out.notes || []);
  return faults;
}
// One question to the model; the phone's first call can fail once. Never from claude.ai's 5-minute memory: "Try
// again" and a fix must get a new answer.
async function askPlanner(prompt, opts) {
  opts = { ...opts, cache: false };
  try { return await state.sample(prompt, opts); }
  catch (e) { if (!e || e.code !== "upstream_error") throw e; await sleep(1500); return state.sample(prompt, opts); }
}
export function draftCopy(e) {
  const code = e && e.code;
  if (code === "invalid_json") return `${aiName()}'s answer wasn't a day plan. Try again.`;
  if (code === "cut_off") return `${aiName()}'s answer was cut off before the end. Ask for a shorter day` + (state.sample && state.sample.provider ? ", or raise LLM_MAX_TOKENS in .env." : ".");
  if (code === "quota_exhausted" || code === "no_key" || code === "plan_unavailable" || code === "provider_auth" || code === "provider_config") return sampleCopy(code).replace("The reels stay in the queue; a", "Everything you saved stays; a");
  if (code === "rate_limited" && state.sample && state.sample.provider) return `${aiName()} is at its limit per minute. Everything you saved stays; try again in a minute.`;
  if (code === "rate_limited") return "Your Claude plan's usage limit is reached. Everything you saved stays; keep planning by hand, or try again later.";
  if (code === "cancelled") return "Stopped.";
  return `${aiName()} couldn't draft the day (` + (code || "error") + ")" + (e && e.message ? ": " + clip(e.message, 160) : ".");
}
// Start (or redo / rework) a draft for day n. ask: the planner's words, added to the day's wishes so far (a list = all
// the wishes, to ask the same again); keep: rework the draft on screen.
export async function draftDay(n, ask, keep) {
  const plan = curPlan(), ui = state.planUi;
  if (!plan || !ui || !state.sample || !canPlan()) return;
  const day = planDays(plan).find((d) => d.day_no === n), current = day ? shownVariant(day) : null;
  const prev = keep && ui.draft && ui.draft.day === n && ui.draft.result && ui.draft.result.variant ? ui.draft : null;
  if (ui.draft && ui.draft.ctl) ui.draft.ctl.abort();
  const had = prev ? prev.asks : (current && current.asks) || []; // the wishes this day was planned with
  const d = ui.draft = { day: n, status: "thinking", text: "", started: Date.now(), ctl: new AbortController(), asks: (Array.isArray(ask) ? ask : had.concat(ask ? [ask] : [])).slice(-6), before: prev,
    base: prev ? prev.base : current ? clone(current) : null }; // the day as it was when drafting began (for "changed on your other device")
  const show = () => { if (state.planUi === ui && ui.draft === d && state.panel === "plan" && ui.day === n) { renderPlan(); renderRoute(); renderPins(); } };
  show();
  try {
    const r = await runDraft(plan, n, { current, previous: prev ? prev.result.variant : null, asks: d.asks, signal: d.ctl.signal,
      onText: (t) => { d.text = t; if (ui.draft === d && state.panel === "plan") paintDraftRows(d); } });
    if (ui.draft !== d) return;
    d.result = r; d.status = r.variant ? "ready" : "error"; d.error = r.variant ? null : { code: "plain", message: r.problems.join(" ") };
  } catch (e) {
    if (ui.draft !== d) return;
    noteClaudeError(e);
    let cut = null; // what Claude finished before the limit, if it is a whole answer
    if (e && e.code === "rate_limited" && e.text) { try { cut = checkProposal(plan, n, parseAnswer(e.text), false, current); } catch { cut = null; } }
    if (e && e.code === "cancelled" && prev) { ui.draft = prev; prev.status = "ready"; }
    else if (e && e.code === "cancelled") ui.draft = null;
    else if (cut && cut.variant) { d.status = "ready"; d.limited = true; d.result = { ...cut, calls: 0, seconds: Math.round((Date.now() - d.started) / 1000), tier: DRAFT_TIER, truncated: true }; }
    else { d.status = "error"; d.error = e; }
  }
  d.ctl = null;
  if (ui.draft === d || ui.draft === prev) show();
}
// Accept the draft on screen: it replaces the shown option of the day (a new day gets it as its only one). An accepted
// day is kept as it is: route changes and real travel times only ask about it (recheck), never change it by themselves.
// Returns {before} (the day as it was, for Undo), or null when the day changed on another device meanwhile: then
// d.conflict says what changed there, and the planner picks "Redraft from the latest" or "Keep mine" (Accept again).
export async function acceptDraft() {
  const plan = curPlan(), ui = state.planUi, d = ui && ui.draft;
  if (!plan || !d || !d.result || !d.result.variant) return null;
  const day = planDays(plan).find((x) => x.day_no === d.day), shown = day ? shownVariant(day) : null;
  const k = shown ? plan.days.filter((x) => x.day_no === d.day).indexOf(shown) : 0;
  const before = daySnap(plan, d.day);
  try {
    await writeDay(plan, d.day, (copies) => {
      const nv = clone(d.result.variant);
      if (d.asks.length) nv.asks = d.asks.slice(-6); // a redraft later keeps them
      keepBooked(plan, copies[k], nv); // also what was ticked or unticked while the draft was on screen
      if (copies[k]) { nv.id = copies[k].id || nv.id; nv.branch = copies[k].branch; nv.branch_label = copies[k].branch_label; copies[k] = nv; }
      else copies.push(nv);
      for (const c of copies) c.date = nv.date;
    });
  } catch (e) {
    if (!e || !e.conflict) throw e;
    const latest = curPlan(), now = latest && planDays(latest).find((x) => x.day_no === d.day);
    d.conflict = dayChanges(d.base, now ? shownVariant(now) : null);
    return null;
  }
  ui.draft = null;
  return { before };
}

