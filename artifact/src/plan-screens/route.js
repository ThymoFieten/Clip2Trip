/** The screen to change the route, and dragging to sort. */
import { CATS } from "../base/constants.js";
import { catSw, h, icon, addTo } from "../base/elements.js";
import { state, curTrip, userById } from "../base/state.js";
import { loadTrip } from "../store/merged-places.js";
import { aiName } from "../reels/ai-messages.js";
import { renderPins, focusPoint } from "../map/view.js";
import { openActs } from "../screens/menus.js";
import { curPlan } from "../plan/model.js";
import { canPlan } from "../plan/store.js";
import { writeDay } from "../plan/sync.js";
import { tripNights, planDays, fmtDur, fmtDay, warnBox, optionIndex, dayLegs, swapTimes, relinkDay } from "../plan/day.js";
import { tripPlaces } from "../plan/day-brief.js";
import { routeLegs, MAX_STOP_NIGHTS, hasPt, routeWarnings } from "../plan/route-draft.js";
import { routeEdit, boardStops, boardEndLeg, stepNights, moveStop, removeStop, addStop, editRoute } from "../plan/route-edit.js";
import { saveRoute, undoRoute, useRouteOption } from "../plan/route-save.js";
import { rideNote } from "../plan/facts.js";
import { renderRoute } from "../plan/on-map.js";
import { renderPlan } from "./overview.js";
import { openPlanDay } from "./day.js";
import { flushSave, queueSave, saveLine } from "./autosave.js";
import { renderRouteBox } from "./places.js";
import { undoToast, busy } from "../screens/toast.js";

// A category swatch that carries its own colour (catSw takes it from a .cat-* parent).
export const catBadge = (c) => { const sw = catSw(c); sw.classList.add("cat-" + (CATS.includes(c) ? c : "other")); return sw; };
// Who saved the place on a day item: "Tom + Finn" (the trip view's merged place), or null.
export function loadPinSavers(pinId) {
  const view = state.tripView || (curTrip() ? loadTrip(curTrip()) : null), g = view && view.get(pinId);
  const names = g ? g.savedBy.map((u) => (userById(u) || {}).name).filter(Boolean) : [];
  return names.length ? "saved by " + names.join(" + ") : null;
}
// Drag to reorder: a pointer on a row's grip moves it (mouse and touch); the arrow keys on the grip move it one step.
// onDrop(from, to) gets the row's old and new index among the rows (drives between them don't count).
export function dragSort(list, rowSel, onDrop) {
  const rowsOf = () => [...list.querySelectorAll(rowSel)];
  list.addEventListener("keydown", (ev) => {
    const grip = ev.target.closest && ev.target.closest(".grip");
    if (!grip || (ev.key !== "ArrowUp" && ev.key !== "ArrowDown")) return;
    const rows = rowsOf(), from = rows.indexOf(grip.closest(rowSel)), to = from + (ev.key === "ArrowUp" ? -1 : 1);
    if (from < 0 || to < 0 || to >= rows.length) return;
    ev.preventDefault(); onDrop(from, to);
  });
  list.addEventListener("pointerdown", (ev) => {
    const grip = ev.target.closest && ev.target.closest(".grip");
    if (!grip || ev.button > 0) return;
    const rows = rowsOf(), row = grip.closest(rowSel), from = rows.indexOf(row);
    if (from < 0) return;
    ev.preventDefault();
    try { grip.setPointerCapture(ev.pointerId); } catch { /* old browser */ }
    const y0 = ev.clientY, mids = rows.map((r) => { const b = r.getBoundingClientRect(); return b.top + b.height / 2; }), others = rows.filter((r) => r !== row);
    let to = from;
    row.classList.add("dragging"); list.classList.add("sorting");
    const mark = () => { for (const r of others) r.classList.remove("drop-before", "drop-after"); if (to === from) return; if (to < others.length) others[to].classList.add("drop-before"); else others[others.length - 1].classList.add("drop-after"); };
    const move = (e) => { const dy = e.clientY - y0; row.style.transform = `translateY(${dy}px)`; const y = mids[from] + dy; to = mids.filter((m, i) => i !== from && m < y).length; mark(); };
    const up = () => {
      grip.removeEventListener("pointermove", move); grip.removeEventListener("pointerup", up); grip.removeEventListener("pointercancel", up);
      row.style.transform = ""; row.classList.remove("dragging"); list.classList.remove("sorting");
      for (const r of others) r.classList.remove("drop-before", "drop-after");
      if (to !== from) onDrop(from, to);
    };
    grip.addEventListener("pointermove", move); grip.addEventListener("pointerup", up); grip.addEventListener("pointercancel", up);
  });
}
// Save the board (own edits save by themselves; Claude's option on "Use this route"). A conflict asks below the board.
async function saveBoard(plan, force) {
  const ui = state.planUi;
  let r;
  try { r = await saveRoute(curPlan() || plan, force); }
  catch (e) { if (e && e.conflict) { ui.routeConflict = e.message; if (state.panel === "plan") { renderPlan(); renderRoute(); } return; } throw e; }
  if (!r) return;
  ui.routeConflict = null;
  const moved = r.impact.map((x) => x.day_no);
  undoToast(`Route saved.` + (r.unlinked_days.length ? ` Day${r.unlinked_days.length > 1 ? "s" : ""} ${r.unlinked_days.join(", ")} lost ${r.unlinked_days.length > 1 ? "their" : "its"} stop for the night.` : "") +
    (moved.length ? ` Day${moved.length > 1 ? "s" : ""} ${moved.join(", ")} to re-check.` : ""), () => undoRoute(curPlan(), r.undo));
  if (state.panel === "plan") { renderPlan(); renderRoute(); renderPins(); }
}
// The itinerary in edit mode: the stops in order with their nights on their own line, drag (or ⋯) to reorder,
// Claude's route on the same board. Own changes save by themselves; Claude's option waits for "Use this route".
export function renderPlanRoute(body, plan) {
  const ui = state.planUi, edit = routeEdit(plan), t = plan.trip, can = canPlan(), nights = tripNights(t);
  const claude = !!(edit && edit.claude); // Claude's option on the board, not saved yet
  const stops = boardStops(plan), endLeg = boardEndLeg(plan);
  const used = stops.reduce((s, x) => s + (x.nights || 0), 0);
  const back = async () => { if (can && !claude) await flushSave("route"); ui.view = "days"; renderPlan(); renderRoute(); };
  body.append(h("div", { class: "daynav" }, h("button", { class: "iconbtn", type: "button", "aria-label": "Back to the itinerary", onclick: back }, icon("left")),
    h("h2", { text: can ? "Edit route" : "Route" }), nights != null ? h("span", { class: "pill" + (used === nights ? "" : " warn"), text: `${used} of ${nights} nights` }) : null));
  if (can) renderRouteBox(body, plan);
  // Planned days the saved route no longer fits: one line, each day opens to ask (redraft or keep it as planned).
  const look = !edit ? planDays(plan).filter((dd) => dd.variants.some((y) => y.recheck)) : [];
  if (look.length) body.append(h("section", { class: "next warn", "aria-label": "Days to re-check" }, h("span", { class: "ico", "aria-hidden": "true" }, icon("warn")),
    h("span", { class: "k" }, h("b", { text: `${look.length} planned day${look.length === 1 ? "" : "s"} to re-check` }), h("small", { text: "The route changed under them; they keep their plans until you look." })),
    h("div", { class: "acts" }, look.map((dd) => h("button", { class: "btn small", type: "button", onclick: () => openPlanDay(dd.day_no) }, `Day ${dd.day_no}`)))));
  if (claude) body.append(h("p", { class: "help", text: `${edit.from} · ${stops.length} stop${stops.length === 1 ? "" : "s"} · not saved yet` }));
  const legs = routeLegs(t, stops, endLeg), legTo = (s) => legs.find((x) => (s ? x.stop === s : !x.stop));
  const ol = h("ol", { class: "stops" + (claude ? " ghost" : "") });
  const end = (no, name, sub) => h("li", { class: "stoph" }, h("span", { class: "pinno", "aria-hidden": "true", text: no }), h("div", { class: "k" }, h("b", { text: name }), h("small", { text: sub })));
  if (t.start_place) ol.append(end("S", t.start_place.name || "Start", "Start" + (t.start_date ? " · " + fmtDay(t.start_date) : "")));
  // A change on the board: redraw, and (own route) save a moment later. Claude's option waits for "Use this route".
  const changed = () => { renderPlan(); renderRoute(); const r = routeEdit(curPlan() || plan); if (r && !r.claude) queueSave("route", () => saveBoard(plan, false), 1200); };
  stops.forEach((s, i) => {
    addTo(ol, legLine("li", legTo(s)));
    const on = planDays(plan).filter((dd) => dd.variants.some((x) => x.stop_id === s.id)).map((dd) => dd.day_no);
    const facts = [on.length ? `day ${on.length > 2 ? on[0] + "–" + on[on.length - 1] : on.join(", ")}` : null, s.sleep ? `${s.sleep}${s.sleep_kind ? ` (${s.sleep_kind})` : ""}` : null, s.note].filter(Boolean).join(" · ");
    const nightsCtl = can
      ? h("div", { class: "stepper-n", role: "group", "aria-label": `Nights at ${s.place_name}` },
        h("button", { type: "button", disabled: !s.nights, "aria-label": `One night less at ${s.place_name}`, onclick: () => { stepNights(plan, i, -1); changed(); } }, "−"),
        h("span", { text: s.nights ? `${s.nights} night${s.nights === 1 ? "" : "s"}` : "pass" }),
        h("button", { type: "button", disabled: s.nights >= MAX_STOP_NIGHTS, "aria-label": `One night more at ${s.place_name}`, onclick: () => { stepNights(plan, i, 1); changed(); } }, "+"))
      : h("small", { class: "v", text: s.nights ? `${s.nights} night${s.nights === 1 ? "" : "s"}` : "day stop" });
    const acts = [];
    if (hasPt(s)) acts.push({ label: "Show on map", icon: "pin", run: () => focusPoint([s.lng, s.lat], 3) });
    if (can) {
      if (i > 0) acts.push({ label: "Earlier", icon: "up", run: () => { moveStop(plan, i, -1); changed(); } });
      if (i < stops.length - 1) acts.push({ label: "Later", icon: "down", run: () => { moveStop(plan, i, 1); changed(); } });
      acts.push({ label: "Remove stop", icon: "x", danger: true, run: () => { removeStop(plan, i); changed(); } });
    }
    ol.append(h("li", { class: "stoph stop" + (can ? " edit" : "") },
      can && stops.length > 1 ? h("button", { class: "grip", type: "button", "aria-label": `Move ${s.place_name}: drag, or use the arrow keys` }, icon("grip")) : null,
      h("span", { class: "pinno ring", "aria-hidden": "true", text: String(i + 1) }),
      h("div", { class: "k" }, h("b", { text: s.place_name }), facts ? h("small", { text: facts }) : null), nightsCtl,
      h("button", { class: "more", type: "button", "aria-label": `More for ${s.place_name}`, "aria-haspopup": "dialog", onclick: (ev) => openActs(ev.currentTarget, s.place_name, acts) }, icon("dots"))));
  });
  if (t.end_place) { addTo(ol, legLine("li", legTo(null))); ol.append(end("E", t.end_place.name || "End", "End" + (t.end_date ? " · " + fmtDay(t.end_date) : ""))); }
  if (can && stops.length > 1) dragSort(ol, "li.stop", (from, to) => { moveStopTo(plan, from, to); changed(); });
  body.append(ol);
  if (!stops.length) body.append(h("p", { class: "help", text: can ? `No stops yet. Ask ${aiName()} above, or add the places where you sleep.` : "No route yet." }));
  if (can) {
    const known = placeNames(plan), names = known.length ? h("datalist", { id: "stopNames" }, known.map((n) => h("option", { value: n }))) : null;
    const inp = h("input", { type: "text", maxlength: "120", list: names ? "stopNames" : null, placeholder: state.mode === "sql" ? "Add a stop: a saved place or any town" : "Add a stop: one of your saved places", "aria-label": "Add a stop" });
    const add = (ev) => busy(ev.currentTarget, async () => { await addStop(plan, inp.value); changed(); const el = document.querySelector("[aria-label='Add a stop']"); if (el) el.focus(); });
    inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); add({ currentTarget: ev.currentTarget.nextSibling }); } });
    addTo(body, h("div", { class: "addrow" }, icon("plus"), inp, h("button", { class: "btn small", type: "button", onclick: add }, "Add")), names);
  }
  if (edit) {
    const warns = routeWarnings(plan, stops, endLeg);
    if (warns.length) body.append(warnBox(warns));
  }
  if (claude) body.append(h("div", { class: "accbar" }, h("span", { class: "k", text: "Nothing is saved until you use it." }),
    h("button", { class: "btn ghost small", type: "button", onclick: () => { ui.routeDraft = null; ui.route = null; renderPlan(); renderRoute(); } }, "Discard"),
    h("button", { class: "btn primary small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { if (ui.routeDraft) useRouteOption(plan); else edit.claude = false; await saveBoard(plan, false); }) }, "Use this route")));
  else if (can && ui.routeConflict) body.append(h("section", { class: "next warn", "aria-label": "Changed on another device" }, h("span", { class: "ico", "aria-hidden": "true" }, icon("warn")),
    h("span", { class: "k" }, h("b", { text: "The route changed on your other device" }), h("small", { text: ui.routeConflict + " Saving yours replaces it." })),
    h("div", { class: "acts" }, h("button", { class: "btn small primary", type: "button", onclick: (ev) => busy(ev.currentTarget, () => saveBoard(plan, true)) }, "Save mine"),
      h("button", { class: "btn small", type: "button", onclick: () => { ui.route = null; ui.routeConflict = null; renderPlan(); renderRoute(); } }, "Show theirs"))));
  else if (can) body.append(h("div", { class: "actions apart" }, saveLine("route"), h("button", { class: "btn primary", type: "button", onclick: back }, "Done")));
  if (can && edit && state.mode !== "sql") body.append(h("p", { class: "help", text: "~ times are estimates; the computer checks them when the map opens there." }));
}
// Move a stop to another place in the route at once (a drag): the same as moving it step by step.
function moveStopTo(plan, from, to) { editRoute(plan, (r) => { if (from === to || !r.stops[from] || to < 0 || to >= r.stops.length) return; const [s] = r.stops.splice(from, 1); r.stops.splice(to, 0, s); }); }
// Move an item to another place in its day at once (a drag): one write, the same result as moving it step by step
// (each step keeps the pair's time slot, see swapTimes).
export async function moveItemTo(variant, from, to) {
  const plan = curPlan(), n = variant.items.length;
  if (!plan || from === to || from < 0 || to < 0 || from >= n || to >= n) return;
  const k = optionIndex(plan, variant), seen = variant.items.map((i) => i.id || i.title).join();
  await writeDay(plan, variant.day_no, (vs) => {
    // Other items than on screen: the row that was grabbed may be another one now.
    if (!vs[k] || vs[k].items.map((i) => i.id || i.title).join() !== seen) throw { code: "plain", message: "That day changed meanwhile. Showing the latest plan." };
    const its = vs[k].items, dir = to > from ? 1 : -1, was = dayLegs(plan, vs[k]);
    for (let i = from; i !== to; i += dir) {
      const a = Math.min(i, i + dir), b = Math.max(i, i + dir), [tFirst, tSecond] = swapTimes(its[a], its[b]), x = its[a], y = its[b];
      x.start_time = tFirst; y.start_time = tSecond; its[a] = y; its[b] = x;
    }
    its.forEach((it, i) => { it.seq = i; });
    relinkDay(plan, vs[k], was);
  });
}
const LEG_LABEL = { drive: "drive", transit: "public transport", bike: "bike", walk: "walk", flight: "flight" };
// A leg of the route in words: how long and how, or what the model wrote about it, and what that rests on.
function legText(x) {
  const l = x.leg, note = rideNote(l);
  if (x.by && l.est) return x.by + (note ? " · " + note : "");
  return [(l.est ? "~" : "") + fmtDur(l.minutes), l.km != null ? `${l.km} km` : null, l.mode !== "drive" ? LEG_LABEL[l.mode] || l.mode : null, note].filter(Boolean).join(" · ");
}
// Getting from one stop to the next (one of routeLegs; none: nothing), as a `tag` element: "~2 h 10 · 140 km · bike".
export const legLine = (tag, x) => x ? h(tag, { class: "legline" + (x.leg.est ? " est" : "") }, icon(x.leg.mode === "flight" ? "plane" : x.leg.mode === "drive" ? "car" : "move"),
    h("span", { text: legText(x) })) : null;
// The trip's saved place names for suggestions, each once, A-Z.
export const placeNames = (plan) => [...new Set(tripPlaces(plan).map((x) => x.p.place_name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
