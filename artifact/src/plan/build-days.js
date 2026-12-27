/** The model plans all open days in order. */
import { withSchema, jsonObj, listOf, NUM, TXT } from "../base/values.js";
import { state } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { renderPins } from "../map/view.js";
import { curPlan } from "./model.js";
import { clone, canPlan } from "./store.js";
import { writeDay } from "./sync.js";
import { PACE_HOURS, dayFaults } from "../daycheck.js";
import { busyMin, dayPrefs } from "./day.js";
import { placeRefs, dayBrief, tripTravellers, placeRow, offRoute, daySegments, tripPlaces, tripDayCount } from "./day-brief.js";
import { askJson, runDraft } from "./day-draft.js";
import { ctext, hasPt } from "./route-draft.js";
import { learnHours, hoursOf, shutOn } from "./facts.js";
import { PLAN_STOP, noteClaudeError } from "./undo-by-hand.js";
import { renderRoute } from "./on-map.js";
import { renderPlan } from "../plan-screens/overview.js";
import { toast } from "../screens/toast.js";

// ---------- Build days: Claude plans every open day in order ----------
// Once the route places every night, "Build days" drafts each day nobody planned yet, one after the other (so each
// sees the days before it), and saves each as it comes. Planned days are never touched. Stops on Stop, on the plan's
// usage limit, and when the page goes away; a day that fails is left open (try it on its own).
// Before the days: one question over the whole trip that gives each open day its saved places, so a must lands on
// the day that passes it, and two days never both plan (or both leave out) the same place. Checked here: known
// ids, each place once, open days only; a must it leaves out goes to the open day that starts or sleeps nearest, unless
// it says that someone in the group can't do it (unfit): that one goes on no day, and the plan says why.
const OUTLINE_TIER = "default";
function outlineInput(plan, todo) {
  const ref = placeRefs(plan), used = new Set(plan.days.flatMap((v) => v.items.map((i) => i.pin_id).filter(Boolean)));
  const skips = (plan.trip.prefs || {}).skip_categories || [];
  const places = ref.places.filter((x) => x.verdict !== "skip" && (x.verdict || !skips.includes(x.p.category)) && !x.pinIds.some((id) => used.has(id)))
    .sort((a, b) => Number(b.verdict === "must") - Number(a.verdict === "must")).slice(0, 80);
  const days = todo.map((n) => { const b = dayBrief(plan, n); return { day_no: n, date: b.date, weekday: b.weekday, starts_at: b.starts_at, sleeps_at: b.sleeps_at, travel_day: !!(b.route_leg && b.route_leg.travel_day_likely) }; });
  return { ref, places, days };
}
// The open days a place is shut by its opening hours on OpenStreetMap, or null when those aren't known.
function shutDays(inp, x) {
  if (!hoursOf(x.p)) return null;
  const by = inp.days.map((d) => [d.day_no, shutOn(x.p, d.date)]);
  return by.some(([, s]) => s == null) ? null : by.filter(([, s]) => s).map(([n]) => n);
}
function outlinePrompt(plan, inp) {
  const pr = plan.trip.prefs || {};
  return [
    "You outline the open days of a trip for travellers who saved places from Instagram reels: which saved places go on which day. The days themselves are planned after this, one at a time.",
    "Trip: " + JSON.stringify({ name: plan.trip.name, transport: plan.trip.transport || "not set", pace: pr.pace || "medium", activity_hours: PACE_HOURS[pr.pace] || 6, travellers: tripTravellers(), notes: pr.notes || null }),
    "Open days (where each starts and where they sleep): " + JSON.stringify(inp.days.map((d) => ({ day_no: d.day_no, date: d.date, weekday: d.weekday, starts_at: d.starts_at && d.starts_at.name, sleeps_at: d.sleeps_at && d.sleeps_at.name, travel_day: d.travel_day || undefined }))),
    "Saved places: " + JSON.stringify(inp.places.map((x) => { const on = shutDays(inp, x); return placeRow(inp.ref, x, on ? { closed_days: on } : {}); })),
    "Rules:",
    "- Put a place on a day only when it lies near where that day starts or sleeps, or on the way between them.",
    "- Every 'must' that fits somewhere goes on a day. Each place on one day at most. Leave out what fits nowhere.",
    "- A place that the notes rule out for someone in the group (stairs with a wheelchair) goes on no day, also a must: put it under unfit with the reason in a few words. Not when they are happy to split up for it, and not for a place that is only far or closed.",
    "- Weekdays: many museums, markets and restaurants close one or two days a week. Never put a place on a weekday it is closed; give it another day there and move something else. closed_days are the days (day_no) a place is shut by its opening hours: those are sure. Under closed, name every other saved place, without closed_days, that is shut all day on a weekday of these days, also one you put on no day: the map keeps it off those days.",
    "- Fill a day to its pace (activity_hours), not more; a travel day gets little besides the drive.",
    "Reply with ONLY one JSON object on one line, no other text:",
    '{"days":[{"day_no":2,"places":["<id>"],"theme":"<a few words>"}],"closed":[{"id":"<id>","weekdays":["Sunday"]}],"unfit":[{"id":"<id>","why":"<who cannot, and why>"}]}',
  ].join("\n");
}
const shut = (map, x, n) => !!map && !!map.closed.get(x.id) && map.closed.get(x.id).has(n);
function checkOutline(inp, raw) {
  const out = new Map(inp.days.map((d) => [d.day_no, { places: [], theme: null }])), seen = new Set();
  out.unfit = new Map(); // place id → {x, why, day}: day is where it would have gone, which says so
  const byShort = new Map(inp.places.map((x) => [inp.ref.short(x), x]));
  const known = (id) => byShort.get(String(id).toLowerCase().trim()) || inp.ref.find(id);
  // What the model knows about closing days, once for the whole trip: from here on the map holds every day to it.
  out.closed = new Map(); // place id → the open days on which it is shut
  for (const c of Array.isArray(raw && raw.closed) ? raw.closed : []) {
    const x = c && known(c.id), on = (c && Array.isArray(c.weekdays) ? c.weekdays : []).map((w) => String(w).trim().toLowerCase().slice(0, 3)).filter((w) => w.length === 3);
    if (x) out.closed.set(x.id, new Set(inp.days.filter((d) => d.weekday && on.includes(d.weekday.toLowerCase().slice(0, 3))).map((d) => d.day_no)));
  }
  // Its opening hours on OpenStreetMap come before what the model remembers.
  for (const x of inp.places) { const on = shutDays(inp, x); if (on) out.closed.set(x.id, new Set(on)); }
  const near = (d, x) => Math.min(...[d.starts_at, d.sleeps_at].filter(hasPt).map((p) => distanceKm(p, x.p)), Infinity);
  const nearest = (x) => { const best = inp.days.filter((d) => !shut(out, x, d.day_no)).sort((a, b) => near(a, x) - near(b, x))[0]; return best && near(best, x) <= 150 ? best.day_no : null; };
  for (const d of Array.isArray(raw && raw.days) ? raw.days : []) {
    const day = out.get(Number(d && d.day_no));
    if (!day) continue;
    day.theme = ctext(d.theme, 80);
    for (const id of Array.isArray(d.places) ? d.places : []) {
      const x = known(id);
      if (!x || seen.has(x.id) || !inp.places.includes(x) || shut(out, x, Number(d.day_no))) continue;
      seen.add(x.id); day.places.push(x);
    }
  }
  for (const u of Array.isArray(raw && raw.unfit) ? raw.unfit : []) {
    const x = u && known(u.id), why = u && ctext(u.why, 80);
    if (x && why && inp.places.includes(x) && !seen.has(x.id)) { seen.add(x.id); out.unfit.set(x.id, { x, why, day: nearest(x) }); }
  }
  for (const x of inp.places) {
    if (x.verdict !== "must" || seen.has(x.id)) continue;
    const day = nearest(x);
    if (day != null) { out.get(day).places.push(x); seen.add(x.id); }
  }
  return out;
}
async function outlineDays(plan, todo, signal) {
  const inp = outlineInput(plan, todo);
  if (todo.length < 2 || !inp.places.length) return null;
  await learnHours(inp.places.map((x) => x.p), signal);
  const { raw } = await askJson(outlinePrompt(plan, inp), withSchema({ modelTier: OUTLINE_TIER, signal }, () => ({ name: "outline",
    schema: jsonObj({ days: listOf({ day_no: NUM, places: { type: "array", items: TXT }, theme: TXT }), closed: listOf({ id: TXT, weekdays: { type: "array", items: TXT } }), unfit: listOf({ id: TXT, why: TXT }) }) })));
  return checkOutline(inp, raw);
}
// Day n's part of the outline: its own places, and which ones the other days take (so it leaves them alone).
function outlineFor(plan, map, n) {
  const d = map && map.get(n), ref = placeRefs(plan);
  if (!d) return null;
  return { theme: d.theme, places: d.places.map((x) => ({ id: ref.short(x), name: x.p.place_name, ...(d.moved && d.moved.has(x.id) ? { must: `could not go on day ${d.moved.get(x.id)}, so it needs this day, unless the notes rule it out for someone` } : {}) })),
    other_days: [...map].filter(([m]) => m !== n).flatMap(([m, o]) => o.places.filter((x) => m > n || onDays(plan, x)).map((x) => `${x.p.place_name} (day ${m})`)).slice(0, 40),
    ...(map.unfit.size ? { unfit: [...map.unfit.values()].map((u) => ({ name: u.x.p.place_name, why: u.why, ...(u.day === n ? { say_so: true } : {}) })) } : {}) };
}
// The day of `days` that can best take place x: one that starts or sleeps within 50 km of it or drives past it (what the
// day's own question lists), the nearest, then the one with the fewest activities (load: day → a number).
function dayFor(plan, x, days, load) {
  const at = days.map((n) => {
    const b = dayBrief(plan, n), near = Math.min(...[b.starts_at, b.sleeps_at].filter(hasPt).map((p) => distanceKm(p, x.p)), Infinity);
    return { n, km: near <= 50 ? near : offRoute(x.p, daySegments(plan, n, null)).km <= 20 ? 50 : Infinity };
  }).filter((d) => d.km <= 50);
  return at.sort((a, b) => Math.round(a.km / 15) - Math.round(b.km / 15) || load(a.n) - load(b.n) || a.n - b.n).map((d) => d.n)[0] ?? null;
}
// The places (ids) that are not for day n: shut that day, or the outline gives them to a day still to come, or to none. One that an earlier day
// left out is free again.
function takenFor(map, n) {
  return map ? new Set([...map].filter(([m]) => m > n).flatMap(([, o]) => o.places.map((x) => x.id)).concat([...map.unfit.keys()], [...map.closed].filter(([, days]) => days.has(n)).map(([id]) => id))) : null;
}
const onDays = (plan, x) => plan.days.some((v) => v.items.some((i) => i.pin_id && x.pinIds.includes(i.pin_id)));
// A must the outline gave day n that is not on it (closed that day, no room, the day failed) goes to a later day still
// to be planned. dropped: place id → the days that already left it out.
function moveOn(plan, map, n, later, dropped) {
  const d = map && map.get(n);
  if (!d) return;
  for (const x of d.places.filter((y) => y.verdict === "must" && !onDays(plan, y))) {
    dropped.set(x.id, (dropped.get(x.id) || new Set()).add(n));
    const m = dayFor(plan, x, later.filter((k) => map.has(k) && !shut(map, x, k)), (k) => map.get(k).places.length);
    if (m == null) continue;
    d.places = d.places.filter((y) => y !== x);
    const to = map.get(m);
    to.places.push(x); (to.moved ||= new Map()).set(x.id, n);
  }
}
// Musts still on no day once every day is built: each is offered to one day built just now that can reach it. The new
// day counts only when it has the must, keeps the musts it had and is no harder to do. built: day → its version when
// built (a day edited since is left alone).
const MAX_MUST_ASKS = 3;
async function placeMusts(tripId, b, built, map, dropped, show) {
  const open = curPlan();
  if (!open || open.trip.id !== tripId) return;
  let asks = 0;
  for (const id of mustPlacesLeft(open).map((x) => x.id).filter((k) => !(map && map.unfit.has(k)))) {
    const plan = curPlan();
    if (asks >= MAX_MUST_ASKS || b.ctl.signal.aborted || !plan || plan.trip.id !== tripId) return;
    const x = tripPlaces(plan).find((y) => y.id === id), of = (n) => plan.days.filter((v) => v.day_no === n);
    if (!x || onDays(plan, x)) continue;
    const n = dayFor(plan, x, [...built.keys()].filter((k) => !(dropped.get(id) || new Set()).has(k) && !shut(map, x, k) && of(k).length === 1 && of(k)[0].rev === built.get(k)), (k) => busyMin(of(k)[0]));
    if (n == null) continue;
    asks++; b.current = n; show();
    const v = clone(of(n)[0]), pr = plan.trip.prefs || {}, hard = (fs) => fs.filter((f) => f.hard).length;
    const musts = tripPlaces(plan).filter((y) => y.verdict === "must" && v.items.some((i) => y.pinIds.includes(i.pin_id)));
    const has = (day, y) => day.items.some((i) => i.pin_id && y.pinIds.includes(i.pin_id));
    try {
      const r = await runDraft(plan, n, { current: v, previous: null, signal: b.ctl.signal, outline: null, quiet: true,
        asks: [`${x.p.place_name} is a must and is on no day yet: put it on this day, and drop or shorten a lesser stop to make room. Keep the other musts. Only when the notes rule it out for someone in the group: leave it off.`] });
      const now = curPlan(), cur = now && now.days.filter((d) => d.day_no === n);
      if (!r.variant || !now || now.trip.id !== tripId || cur.length !== 1 || cur[0].rev !== built.get(n)) continue;
      if (!has(r.variant, x) || musts.some((y) => !has(r.variant, y)) || hard(r.faults || []) > hard(dayFaults(v.items, v.travel, dayPrefs(v, pr)))) continue;
      await writeDay(now, n, (copies) => { copies[0] = { ...clone(r.variant), id: copies[0].id || r.variant.id }; });
      built.set(n, now.days.find((d) => d.day_no === n).rev);
      b.warned = b.warned.filter((k) => k !== n).concat(hard(r.faults || []) ? [n] : []);
    } catch (e) {
      if (e && PLAN_STOP.has(e.code)) throw e;
      console.warn("Finding a day for a must failed", e);
    }
  }
}
// The musts no day of the plan visits (after Build days, for the summary).
const mustPlacesLeft = (plan) => tripPlaces(plan).filter((x) => x.verdict === "must" && !onDays(plan, x));
const mustsLeft = (plan, map) => mustPlacesLeft(plan).map((x) => {
  const u = map && map.unfit.get(x.id), shutAll = map && [...map.keys()].every((n) => shut(map, x, n));
  return x.p.place_name + (u ? ` (${u.why})` : shutAll ? " (closed on every day that was open)" : "");
});
export const openDays = (plan) => { const total = tripDayCount(plan), had = new Set(plan.days.map((d) => d.day_no)); return Array.from({ length: total }, (_, i) => i + 1).filter((n) => !had.has(n)); };
export async function buildDays() {
  const ui = state.planUi, plan0 = curPlan();
  if (!plan0 || !ui || !state.sample || !canPlan() || (ui.build && ui.build.status === "running")) return;
  const todo = openDays(plan0);
  const b = ui.build = { tripId: plan0.trip.id, status: "running", total: todo.length, done: 0, current: null, failed: [], warned: [], left: [], ctl: new AbortController() };
  const show = () => { if (state.planUi === ui && state.panel === "plan" && ui.view === "days" && ui.day == null) renderPlan(); };
  show();
  let outline = null;
  try { outline = await outlineDays(plan0, todo, b.ctl.signal); }
  catch (e) {
    // Without the outline every day still plans from what is near it.
    if (e && PLAN_STOP.has(e.code)) { noteClaudeError(e); b.status = e.code === "cancelled" ? "stopped" : "limit"; b.error = e; b.ctl = null; show(); return; }
    console.warn("The trip outline failed; days are planned one by one", e);
  }
  const built = new Map(), dropped = new Map(); // see placeMusts and moveOn
  const later = (plan, n) => todo.filter((m) => m > n && !plan.days.some((d) => d.day_no === m));
  for (const n of todo) {
    if (b.ctl.signal.aborted) break;
    const plan = curPlan();
    if (!plan || plan.trip.id !== b.tripId) break;
    if (plan.days.some((d) => d.day_no === n)) { b.done++; continue; } // planned meanwhile (another device, by hand)
    b.current = n; show();
    try {
      const r = await runDraft(plan, n, { current: null, previous: null, asks: [], signal: b.ctl.signal, outline: outlineFor(plan, outline, n), taken: takenFor(outline, n), quiet: true });
      if (!r.variant) { b.failed.push(n); moveOn(plan, outline, n, later(plan, n), dropped); continue; }
      if ((r.faults || []).some((f) => f.hard)) b.warned.push(n);
      await writeDay(plan, n, (copies) => { if (!copies.length) copies.push(clone(r.variant)); });
      built.set(n, plan.days.find((d) => d.day_no === n).rev);
      moveOn(plan, outline, n, later(plan, n), dropped);
      b.done++;
      if (state.panel === "plan") { renderRoute(); renderPins(); }
    } catch (e) {
      noteClaudeError(e);
      if (e && e.code === "cancelled") break;
      if (e && PLAN_STOP.has(e.code)) { b.status = "limit"; b.error = e; break; }
      if (!(e && e.conflict)) { b.failed.push(n); if (curPlan() === plan) moveOn(plan, outline, n, later(plan, n), dropped); }
    }
  }
  if (b.status === "running" && !b.ctl.signal.aborted) {
    // The days are saved: a limit reached here only leaves the must to the summary.
    try { await placeMusts(b.tripId, b, built, outline, dropped, show); }
    catch (e) { noteClaudeError(e); if (e && e.code !== "cancelled") console.warn("Finding days for the musts stopped", e); }
  }
  if (b.status === "running") b.status = b.ctl.signal.aborted ? "stopped" : "done";
  b.current = null; b.ctl = null;
  if (b.status === "done") { const p = curPlan(); b.left = p ? mustsLeft(p, outline) : []; }
  if (b.status === "done" && state.panel === "plan") toast(`${b.done} day${b.done === 1 ? "" : "s"} built.` + (b.failed.length ? ` Day ${b.failed.join(", ")} didn't work out: open ${b.failed.length > 1 ? "them" : "it"} to try again.` : "") +
    (b.warned.length ? ` Check day ${b.warned.join(", ")}: something doesn't fit.` : "") + (b.left.length ? ` Not on any day: ${b.left.slice(0, 4).join(", ")}${b.left.length > 4 ? "…" : ""}.` : ""));
  show();
}
