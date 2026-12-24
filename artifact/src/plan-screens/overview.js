/** The Plan tab: its tabs, what is up next, and the list of days. */
import { LS_CLAUDE } from "../base/constants.js";
import { $, lsGet, lsSet } from "../base/browser.js";
import { h, icon, addTo } from "../base/elements.js";
import { curTrip, state } from "../base/state.js";
import { mcpCopy } from "../store/problems.js";
import { aiName } from "../reels/ai-messages.js";
import { focusPoint } from "../map/view.js";
import { renderAll } from "../screens/top-bar.js";
import { closePanel, openPanel } from "../screens/panel.js";
import { curPlan } from "../plan/model.js";
import { loadPlan, canPlan, pinComputer } from "../plan/store.js";
import { checkDay } from "../daycheck.js";
import {
  tripNights, planDays, fmtDur, fmtDay, shownVariant, travelDay, dayPrefs, stopById, driveMin, busyMin,
} from "../plan/day.js";
import { tripPlaces, tripDayCount, dayDate, stopForDay } from "../plan/day-brief.js";
import { hasPt, routeLegs } from "../plan/route-draft.js";
import { routeEdit } from "../plan/route-edit.js";
import { routeStale, draftRoute, rebuildAsk } from "../plan/route-save.js";
import { flushWish, wishEdit, placeAreas } from "../plan/wishlist.js";
import { friendChips, estTravelMin } from "../plan/undo-by-hand.js";
import { renderRoute, routePoints, fitPlanPoints } from "../plan/on-map.js";
import { openDays, buildDays } from "../plan/build-days.js";
import { renderPlanDay, openPlanDay } from "./day.js";
import { renderPlanRoute, LEG_LABEL } from "./route.js";
import { flushSaves } from "./autosave.js";
import { renderFrameRows } from "./trip-form.js";
import { showWishArea, renderPlanWish } from "./places.js";
import { bookingRows, renderPlanBookings } from "./bookings.js";

// ---------- Plan panel ----------
// Three views: Places (key "wishlist"), Itinerary (key "days"; "route" is the
// itinerary in edit mode) and Bookings. A strip of days and one "Up next" card sit above them; a day opens on its
// own screen. Trip facts and preferences are rows in the trip panel (Trip details).
const PLAN_TABS = [["wishlist", "Places"], ["days", "Itinerary"], ["bookings", "Bookings"]];
// The phone sheet's height per screen: low for the itinerary (the route stays visible), half for a day, full while
// editing the route. Set only when the screen changes, so a drag of the handle sticks until then.
function planSheet(ui) { return ui.day != null ? "half" : ui.view === "route" ? "full" : ui.view === "days" ? "peek" : "half"; }
export function renderPlan() {
  const body = $("panelBody"); body.replaceChildren();
  const trip = curTrip(); if (!trip) { closePanel(); return; }
  $("panelEyebrow").textContent = "Trip plan";
  const ui = state.planUi || (state.planUi = { view: "days", day: null, branch: {} });
  const panel = $("panel"), sheet = planSheet(ui);
  if (panel.dataset.sheet !== sheet) { panel.dataset.sheet = sheet; panel.style.maxHeight = ""; }
  const plan = curPlan();
  if (!plan) {
    body.append(h("h2", { text: trip.name }), h("p", { class: "help", text: state.planError ? "Couldn't load the plan. " + mcpCopy(state.planError) : state.db ? "Loading the plan…" : "Trip plans live in this page's storage on claude.ai, which isn't available in this view." }));
    if (state.planError) body.append(h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", onclick: () => { state.planError = null; renderPlan(); loadPlan().then(renderAll); } }, "Try again")));
    return;
  }
  if (ui.day != null) { renderPlanDay(body, plan, ui); return; }
  const t = plan.trip, nights = tripNights(t);
  const facts = [t.start_date ? fmtRange(t.start_date, t.end_date) + (nights != null ? ` · ${nights} night${nights === 1 ? "" : "s"}` : "") : null,
    t.start_place || t.end_place ? `${(t.start_place || {}).name || "?"} → ${(t.end_place || {}).name || "?"}` : null].filter(Boolean).join(" · ");
  if (ui.view === "route") { renderPlanRoute(body, plan); return; }
  body.append(h("div", { class: "planhead" }, h("div", { class: "k" }, h("h2", { text: trip.name }), facts ? h("p", { class: "tripfacts", text: facts }) : null),
    h("button", { class: "btn small", type: "button", onclick: () => openPanel("trip") }, icon("edit"), "Details")));
  renderPlanNotices(body, plan);
  const unframed = !plan.days.length && !t.start_date && !plan.stops.length;
  if (unframed) {
    if (!canPlan()) { body.append(emptyState("calendar", "No itinerary yet", "The trip's planner hasn't set the dates or the route yet.")); return; }
    body.append(emptyState("calendar", "When and where?", `Set the dates, the start and the end. The plan fills in from your ${tripPlaces(plan).length} saved places.`));
    renderFrameRows(body, plan);
    return;
  }
  if (ui.view === "days") { const s = dayStrip(plan, null); if (s) body.append(s); }
  const days = planDays(plan), bookings = bookingRows(plan);
  const undecided = tripPlaces(plan).filter((x) => hasPt(x.p) && !x.verdict).length;
  const ahead = bookings.filter((r) => r.book), left = ahead.filter((r) => !r.booked).length;
  const sub = { wishlist: undecided ? `${undecided} open` : null, days: null, bookings: left ? String(left) : null };
  const seg = h("div", { class: "seg", role: "group", "aria-label": "Plan view" });
  for (const [k, label] of PLAN_TABS)
    seg.append(h("button", { type: "button", "aria-pressed": String(ui.view === k), onclick: () => {
      if (ui.view === "wishlist" && k !== "wishlist" && canPlan()) flushWish(plan); // leaving the list: save what's pending now
      if (canPlan()) flushSaves(); // and the route, frame and preferences
      ui.view = k; renderPlan(); renderRoute();
      if (k === "wishlist") { const w = wishEdit(plan), as = placeAreas(plan); showWishArea(as.find((x) => x.key === w.area) || as[0]); }
    } }, label, sub[k] ? h("small", { text: sub[k] }) : null));
  body.append(h("div", { class: "plantabs" }, seg));
  if (ui.view === "wishlist") renderPlanWish(body, plan);
  else if (ui.view === "bookings") renderPlanBookings(body, plan, bookings);
  else renderPlanDays(body, plan, days, nights);
}
export function emptyState(ic, title, text) {
  return h("div", { class: "empty-plan" }, h("span", { class: "ico", "aria-hidden": "true" }, icon(ic)), h("b", { text: title }), text ? h("small", { text }) : null);
}
// The quiet lines above the plan: a friend's "viewing" line, and (on a phone, computer off) "times are estimates".
function renderPlanNotices(body, plan) {
  if (!canPlan() && state.db) {
    const chips = friendChips(plan);
    body.append(h("section", { class: "next", "aria-label": "Viewing the plan" }, h("span", { class: "ico", "aria-hidden": "true" }, icon("info")),
      h("span", { class: "k" }, h("b", { text: "Viewing the plan" }), h("small", { text: ["The owner plans this trip; tell them your ideas.", ...chips].join(" · ") }))));
    return;
  }
  if (canPlan() && state.mode === "cloud" && !state.awayHidden) {
    const est = estTravelMin(plan);
    body.append(h("section", { class: "next", "aria-label": "Away from the computer" }, h("span", { class: "ico", "aria-hidden": "true" }, icon("info")),
      h("span", { class: "k" }, h("b", { text: "Travel times are estimates" }), h("small", { text: `Marked ~ until the map opens on ${pinComputer()}` + (est ? ` (~${fmtDur(est)} estimated)` : "") + "." })),
      h("button", { class: "btn small", type: "button", onclick: () => { state.awayHidden = true; renderPlan(); } }, "OK")));
  }
}
// "Up next": the one thing to do now, above the itinerary. In order: the route no longer fits, the route itself,
// nights that don't add up, open days (Claude builds them, or plan one by hand), bookings left.
function upNext(plan) {
  const ui = state.planUi, t = plan.trip;
  if (!canPlan()) return null;
  const card = (kind, ic, title, text, ...acts) => h("section", { class: "next" + (kind ? " " + kind : ""), "aria-label": "Up next" },
    h("span", { class: "ico", "aria-hidden": "true" }, icon(ic)), h("span", { class: "k" }, h("b", { text: title }), text ? h("small", { text }) : null), ...acts);
  const btn = (label, primary, fn) => h("button", { class: "btn small" + (primary ? " primary" : ""), type: "button", onclick: fn }, label);
  const stale = routeStaleCard(plan, card, btn);
  if (stale) return stale;
  const b = ui.build && ui.build.tripId === t.id ? ui.build : null;
  if (b && b.status === "running") return h("section", { class: "working", "aria-label": "Building the days" }, icon("spark"),
    h("span", { class: "k" }, h("b", { text: `${aiName()} is building the days · ${b.done} of ${b.total}` }), h("small", { text: b.current ? `Now day ${b.current}; each day saves as it comes.` : "First sharing out the places over the days…" })),
    btn("Stop", false, () => b.ctl && b.ctl.abort()));
  if (b && b.status === "limit") return card("warn", "warn", `${aiName()} stopped building the days`, (b.error && (b.error.code === "rate_limited" || b.error.code === "quota_exhausted") ? "Usage limit reached. " : b.error && b.error.code === "timeout" ? "It took too long to answer. "
    : b.error && b.error.code === "provider_config" ? "The AI model no longer exists, or its name is wrong: choose another one with npm run setup ai, then restart the map. " : b.error && b.error.code === "session_expired" ? "This page's session ended: reload it. " : `${aiName()} isn't available here. `) + `${b.done} built and saved; the rest stay open.`);
  if (b && b.status === "done" && (b.warned.length || b.left.length)) {
    const days = b.warned.filter((n) => plan.days.some((d) => d.day_no === n));
    return card("warn", "warn", days.length ? `Check day ${days.join(", ")}` : "Some musts are on no day",
      [days.length ? "Something there doesn't fit (times, distance or where it is)." : null, b.left.length ? `Not on any day yet: ${b.left.slice(0, 5).join(", ")}${b.left.length > 5 ? "…" : ""}.` : null].filter(Boolean).join(" "),
      days.length ? btn(`Open day ${days[0]}`, true, () => openPlanDay(days[0])) : null, btn("Done", false, () => { ui.build = null; renderPlan(); }));
  }
  const toRoute = () => { ui.view = "route"; renderPlan(); renderRoute(); };
  if (!plan.stops.length) return card("", "pin", "Plan the route", "Where you sleep, and for how many nights.", btn("Plan route", true, toRoute));
  const nights = tripNights(t), used = plan.stops.reduce((s, x) => s + (x.nights || 0), 0);
  if (nights != null && used !== nights) return card("warn", "warn", `${nights} nights, the route has ${used}`, used < nights ? "Add a night somewhere." : "Take a night off somewhere.", btn("Edit route", true, toRoute));
  const open = openDays(plan);
  if (open.length) {
    const claude = !!state.sample && !state.claudeOff && lsGet(LS_CLAUDE) !== "hand";
    if (claude) {
      const box = card("", "spark", `Plan ${open.length} open day${open.length === 1 ? "" : "s"}`, `${aiName()} drafts them one by one; change any day afterwards.`);
      const go = () => { if (lsGet(LS_CLAUDE) === "ok") buildDays(); else { ui.askClaude = "build"; renderPlan(); } };
      if (ui.askClaude === "build" && lsGet(LS_CLAUDE) !== "ok") { const g = h("div", { class: "gate" }); claudeGate(g, () => { ui.askClaude = null; buildDays(); }); return h("div", {}, box, g); }
      box.append(btn([icon("spark"), "Build days"], true, go));
      return box;
    }
    return card("", "calendar", `Day ${open[0]} isn't planned yet`, open.length > 1 ? `${open.length} open days.` : null, btn(`Plan day ${open[0]}`, true, () => openPlanDay(open[0])));
  }
  const rows = bookingRows(plan).filter((r) => r.book && !r.booked);
  if (rows.length) return card("", "check", `${rows.length} thing${rows.length === 1 ? "" : "s"} to book`, rows.slice(0, 2).map((r) => r.title).join(", ") + (rows.length > 2 ? "…" : ""),
    btn("Bookings", true, () => { ui.view = "bookings"; renderPlan(); }));
  return null;
}
// "The route no longer fits": the reasons (routeStale), Rebuild with Claude, fix by hand, or keep it as it is
// (hidden until the reasons change). Not while the route is being edited or Claude is working on it.
function routeStaleCard(plan, card, btn) {
  const ui = state.planUi, d = ui.routeDraft;
  if (!canPlan() || routeEdit(plan) || (d && d.status !== "error")) return null;
  const why = routeStale(plan), key = plan.trip.id + ":" + why.join("|");
  if (!why.length || ui.staleOk === key) return null;
  const claude = !!state.sample && !state.claudeOff;
  const rebuild = () => {
    ui.view = "route";
    if (lsGet(LS_CLAUDE) === "ok") { ui.routeAsk = null; draftRoute(rebuildAsk(why), false); }
    else { ui.routeAsk = rebuildAsk(why); renderPlan(); renderRoute(); } // the route screen explains Claude first, then uses this ask
  };
  const c = card("warn", "warn", "The route no longer fits", why.length === 1 ? why[0] : `${why[0]} (+${why.length - 1} more)`);
  if (why.length > 1) c.querySelector(".k small").title = why.join("\n");
  c.append(h("div", { class: "acts" }, claude ? btn([icon("spark"), "Rebuild"], true, rebuild) : null,
    btn("Fix by hand", !claude, () => { ui.view = "route"; renderPlan(); renderRoute(); }), btn("Keep it", false, () => { ui.staleOk = key; renderPlan(); })));
  return c;
}
// Claude in the planner: asked once per browser before the first call ("Use Claude" / "By hand"); declined or off =
// planning by hand only. Returns true when the Claude controls may show; else it added what to say.
export function claudeGate(box, start) {
  if (state.claudeOff) {
    box.append(h("p", { class: "help", text: `${aiName()} is off for this page; everything works by hand.` }));
    return false;
  }
  const mode = lsGet(LS_CLAUDE);
  if (mode === "ok") return true;
  if (mode === "hand") {
    box.append(h("p", { class: "help" }, "Planning by hand. ", h("button", { class: "linkbtn", type: "button", onclick: () => { lsSet(LS_CLAUDE, "ok"); renderPlan(); } }, `Use ${aiName()} again`)));
    return false;
  }
  box.append(h("div", { class: "gatebox" }, h("b", { text: `Plan with ${aiName()}?` }),
    h("small", { text: `${aiName()} suggests from your saved places; you decide. ` + (state.sample && state.sample.provider ? "One request to it each time." : "About one message of your Claude plan each time.") }),
    h("div", { class: "actions" },
      h("button", { class: "btn primary small", type: "button", onclick: () => { lsSet(LS_CLAUDE, "ok"); start(); } }, [icon("spark"), `Use ${aiName()}`]),
      h("button", { class: "btn small", type: "button", onclick: () => { lsSet(LS_CLAUDE, "hand"); renderPlan(); } }, "By hand"))));
  return false;
}
// The date as a small calendar badge (weekday over the day of the month); without dates, the day number.
export function dayBadge(n, date) {
  const d = date ? new Date(date + "T00:00:00Z") : null;
  if (!d || isNaN(d)) return h("div", { class: "no", "aria-hidden": "true" }, h("small", { text: "Day" }), h("b", { text: String(n) }));
  const wd = d.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short" });
  return h("div", { class: "no", "aria-hidden": "true", title: fmtDay(date) }, h("small", { text: wd }), h("b", { text: String(d.getUTCDate()) }));
}
// What a planned day needs to say in a row or a strip chip: warnings, a re-check, two options, a travel day.
function dayState(plan, day) {
  const pr = plan.trip.prefs || {}, v = shownVariant(day);
  return { v, fork: day.variants.length > 1, travel: travelDay(v, pr),
    warn: day.variants.some((x) => checkDay(x.items, x.travel, dayPrefs(x, pr)).length),
    look: day.variants.some((x) => x.recheck) };
}
// The strip of days under the head: one badge per day, dashed while open, a dot for warnings or a re-check.
export function dayStrip(plan, sel) {
  const total = tripDayCount(plan), days = planDays(plan);
  if (!total) return null;
  const strip = h("div", { class: "strip", role: "group", "aria-label": "Days" });
  for (let n = 1; n <= total; n++) {
    const day = days.find((d) => d.day_no === n), date = day ? day.date : dayDate(plan, n), st = day ? dayState(plan, day) : null;
    const b = dayBadge(n, date); b.removeAttribute("aria-hidden");
    strip.append(h("button", { class: "dchip" + (day ? "" : " open") + (sel === n ? " sel" : ""), type: "button", "aria-current": sel === n ? "date" : null,
      "aria-label": `Day ${n}${date ? ", " + fmtDay(date) : ""}${day ? "" : ", not planned"}${st && (st.warn || st.look) ? ", needs a look" : ""}`, onclick: () => openPlanDay(n) },
      ...b.childNodes, st && (st.warn || st.look) ? h("span", { class: "dot", "aria-hidden": "true" }) : null));
  }
  if (sel != null) requestAnimationFrame(() => { const c = strip.querySelector(".sel"); if (c) strip.scrollLeft = c.offsetLeft - strip.clientWidth / 2 + c.offsetWidth / 2; });
  return strip;
}
// "1–8 Nov", "29 Oct – 3 Dec", or one day.
export function fmtRange(a, b) {
  if (!b || a === b) return fmtDay(a);
  const x = new Date(a + "T00:00:00Z"), y = new Date(b + "T00:00:00Z");
  if (isNaN(x) || isNaN(y)) return `${fmtDay(a)} – ${fmtDay(b)}`;
  const mon = (d) => d.toLocaleDateString("en-GB", { timeZone: "UTC", month: "short" });
  const yr = x.getUTCFullYear() !== y.getUTCFullYear();
  if (!yr && x.getUTCMonth() === y.getUTCMonth()) return `${x.getUTCDate()}–${y.getUTCDate()} ${mon(y)}`;
  return `${x.getUTCDate()} ${mon(x)}${yr ? " " + x.getUTCFullYear() : ""} – ${y.getUTCDate()} ${mon(y)}${yr ? " " + y.getUTCFullYear() : ""}`;
}
// The itinerary: the route's stops in order, each with the days that sleep there under it, the legs between them.
function renderPlanDays(body, plan, days, nights) {
  const t = plan.trip, nx = upNext(plan);
  if (nx) body.append(nx);
  if (nights == null && !days.length) body.append(h("p", { class: "help", text: "Set the trip's dates (Details) to get its days." }));
  const legs = routeLegs(t, plan.stops, t.end_leg), legTo = (s) => legs.find((x) => (s ? x.stop === s : !x.stop));
  const legLine = (x) => (x ? h("div", { class: "legline" + (x.leg.est ? " est" : "") }, icon(x.leg.mode === "flight" ? "plane" : x.leg.mode === "drive" ? "car" : "move"),
    h("span", { text: x.by && x.leg.est ? x.by : `${x.leg.est ? "~" : ""}${fmtDur(x.leg.minutes)}${x.leg.km != null ? ` · ${x.leg.km} km` : ""}${x.leg.mode !== "drive" ? " · " + (LEG_LABEL[x.leg.mode] || x.leg.mode) : ""}` })) : null);
  const head = (no, ring, name, sub, onclick) => h("div", { class: "stoph" }, h("span", { class: "pinno" + (ring ? " ring" : ""), "aria-hidden": "true", text: no }),
    h("button", { class: "k", type: "button", onclick }, h("b", { text: name }), sub ? h("small", { text: sub }) : null));
  const list = h("div", { class: "itin" });
  if (t.start_place) list.append(head("S", false, t.start_place.name || "Start", "Start" + (t.start_date ? " · " + fmtDay(t.start_date) : ""), () => { if (hasPt(t.start_place)) focusPoint([t.start_place.lng, t.start_place.lat], 3); }));
  for (const g of itineraryGroups(plan)) {
    const s = g.stop, i = s ? plan.stops.indexOf(s) : -1;
    if (s) addTo(list, legLine(legTo(s)),
      head(String(i + 1), true, s.place_name, [s.nights ? `${s.nights} night${s.nights === 1 ? "" : "s"}` : "day stop", s.sleep || null].filter(Boolean).join(" · "), () => { if (hasPt(s)) focusPoint([s.lng, s.lat], 3); }));
    else if (g.days.length && plan.stops.length) addTo(list, legLine(legTo(null)), head("E", false, (t.end_place || {}).name || "After the route", t.end_date ? "End · " + fmtDay(t.end_date) : "No stop for the night", () => { if (hasPt(t.end_place)) focusPoint([t.end_place.lng, t.end_place.lat], 3); }));
    for (const n of g.days) list.append(dayRow(plan, n, days.find((d) => d.day_no === n)));
  }
  body.append(list);
  if (canPlan()) body.append(h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: () => { ui0().view = "route"; renderPlan(); renderRoute(); } }, icon("edit"), "Edit route"),
    routePoints(plan).length > 1 ? h("button", { class: "btn ghost", type: "button", onclick: () => fitPlanPoints(routePoints(plan).map((p) => [p.lng, p.lat])) }, "Whole route") : null));
}
const ui0 = () => state.planUi;
// The trip's days grouped under the stop where they sleep, in order: [{stop, days: [n, ...]}]. Every day from 1 to
// tripDayCount shows exactly once; days past the route (or with no stop) group under stop null. Stops without a day
// (a day stop, or nights not reached) still show, in route order.
function itineraryGroups(plan) {
  const total = tripDayCount(plan), days = planDays(plan), groups = [];
  for (let n = 1; n <= total; n++) {
    const day = days.find((d) => d.day_no === n);
    const s = (day && stopById(plan, shownVariant(day).stop_id)) || stopForDay(plan, n) || null;
    const last = groups[groups.length - 1];
    if (last && last.stop === s) last.days.push(n); else groups.push({ stop: s, days: [n] });
  }
  const at = (s) => plan.stops.indexOf(s);
  for (const s of plan.stops) {
    if (groups.some((g) => g.stop === s)) continue;
    const k = groups.findIndex((g) => !g.stop || at(g.stop) > at(s));
    groups.splice(k < 0 ? groups.length : k, 0, { stop: s, days: [] });
  }
  return groups;
}
function dayRow(plan, n, day) {
  const date = day ? day.date : dayDate(plan, n);
  if (!day) {
    const drafting = state.planUi.draft && state.planUi.draft.day === n;
    return h("button", { class: "dayrow todo", type: "button", "aria-label": `Day ${n}${date ? ", " + fmtDay(date) : ""}: not planned yet`, onclick: () => openPlanDay(n) }, dayBadge(n, date),
      h("div", { class: "what" }, h("span", { text: drafting ? `${aiName()}'s draft waiting` : "Not planned" }), h("small", { text: `Day ${n}` })), h("div"));
  }
  const { v, fork, warn, look, travel } = dayState(plan, day);
  const first = v.items.find((i) => i.pin_id) || v.items[0];
  const sub = [driveMin(v) ? `${fmtDur(driveMin(v))} driving` : null, busyMin(v) ? `${fmtDur(busyMin(v))} busy` : null, !driveMin(v) && first ? first.title : null].filter(Boolean).join(" · ") || `${v.items.length} item${v.items.length === 1 ? "" : "s"}`;
  return h("button", { class: "dayrow", type: "button", "aria-label": [`Day ${n}`, date ? fmtDay(date) : null, sub, fork ? "two options" : null, warn ? "has warnings" : null, look ? "re-check" : null, travel ? "travel day" : null].filter(Boolean).join(", "), onclick: () => openPlanDay(n) },
    dayBadge(n, date), h("div", { class: "what" }, h("span", { text: `Day ${n}` }), h("small", { text: sub })),
    h("div", { class: "tags" }, fork ? h("span", { class: "pill fork", title: "Two options, decided on the day", text: "A/B" }) : null,
      travel ? h("span", { class: "pill travel", title: "A travel day: the travel limit doesn't apply", text: "Travel" }) : null,
      look ? h("span", { class: "pill look", title: "Re-check this day", text: "Re-check" }) : warn ? h("span", { class: "wdot", title: "Has warnings" }, icon("warn")) : null));
}
