/** The Places tab: choosing what to see. */
import { CAT_LABEL } from "../base/constants.js";
import { clip } from "../base/values.js";
import { h, icon } from "../base/elements.js";
import { state, userById, reelById } from "../base/state.js";
import { VERDICT_LABEL } from "../store/pin-changes.js";
import { nameToCheck } from "../store/merged-places.js";
import { distanceKm } from "../merge.js";
import { aiName } from "../reels/ai-messages.js";
import { map } from "../map/base.js";
import { focusPoint, fitBox } from "../map/view.js";
import { openActs } from "../screens/menus.js";
import { openCard } from "../screens/place-card.js";
import { curPlan } from "../plan/model.js";
import { canPlan } from "../plan/store.js";
import { warnBox, shownPinId } from "../plan/day.js";
import { draftCopy } from "../plan/day-draft.js";
import { hasPt } from "../plan/route-draft.js";
import { draftRoute, pickRouteOption } from "../plan/route-save.js";
import {
  wishEdit, placeAreas, pickOf, flushWish, VERDICTS, setPick, queueWishSave, VERDICT_BTN, MAX_WISH_PLACES, suggestArea,
  useClaudePicks,
} from "../plan/wishlist.js";
import { renderRoute } from "../plan/on-map.js";
import { claudeGate, renderPlan, emptyState } from "./overview.js";
import { composer, workingBox } from "./day.js";
import { catBadge } from "./route.js";

// Claude's route: ask (idle/error), working (thinking), the options with their trade-offs on the board (ready).
export function renderRouteBox(body, plan) {
  const ui = state.planUi, d = ui.routeDraft;
  if (!state.sample) return;
  if (!d || d.status === "error") {
    const box = h("div", {});
    if (!claudeGate(box, () => { const ask = ui.routeAsk; ui.routeAsk = null; draftRoute(ask || null, false); })) { body.append(box); return; }
    const redo = plan.stops.length;
    if (d && d.error) body.append(h("p", { class: "help warn", text: d.error.code === "plain" ? d.error.message : draftCopy(d.error).replace("draft the day", "plan the route").replace("a day plan", "a route") }));
    const c = composer("Wishes for the route", redo ? `Ask ${aiName()} to rework the route…` : `Ask ${aiName()} for a route… (optional wishes)`, d ? "Try again" : redo ? "Rework" : "Plan route", (ask) => draftRoute(ask, false), !redo);
    if (ui.routeAsk) { c.querySelector("input").value = ui.routeAsk; ui.routeAsk = null; }
    body.append(c);
    return;
  }
  if (d.status === "thinking") {
    body.append(workingBox(d.before ? `${aiName()} is changing the route` : `${aiName()} is planning the route`, "Usually 30 to 60 seconds.", d));
    return;
  }
  const r = d.result, o = r.options[d.pick];
  if (r.options.length > 1) {
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Route options" });
    r.options.forEach((x, i) => seg.append(h("button", { type: "button", "aria-pressed": String(i === d.pick), onclick: () => { pickRouteOption(plan, i); renderPlan(); renderRoute(); } }, x.label)));
    body.append(seg);
  }
  const why = [o.tradeoff, r.summary].filter(Boolean)[0];
  if (why) body.append(h("p", { class: "help", text: why }));
  if (d.pick === 0 && r.problems.length) body.append(warnBox(r.problems));
  body.append(composer(`Ask ${aiName()} for a change`, "Change something: “two nights in Wanaka”…", "Ask", (ask) => { if (ask) draftRoute(ask, true); }));
}
// Places: one area at a time (the area menu, ◀ ▶), each place with Must / Nice / Skip, Claude's suggestion dashed
// with its reason. Picks save by themselves. Friends see the verdicts only.
export function renderPlanWish(body, plan) {
  const can = canPlan(), w = wishEdit(plan), areas = placeAreas(plan), redraw = () => renderPlan();
  if (!areas.length) { body.append(emptyState("pin", "No places yet", "Nobody on this trip saved a place in its countries yet.")); return; }
  const all = areas.flatMap((a) => a.places), decided = all.filter((x) => pickOf(w, x)).length;
  let i = areas.findIndex((a) => a.key === w.area);
  if (i < 0) { i = Math.max(0, areas.findIndex((a) => a.places.some((x) => !x.verdict))); w.area = areas[i].key; }
  const area = areas[i], go = (k) => { w.area = areas[k].key; if (can) flushWish(plan); redraw(); renderRoute(); showWishArea(areas[k]); };
  const open = (a) => a.places.filter((x) => !pickOf(w, x)).length;
  const menuItems = () => areas.map((a, k) => ({ label: a.name, sub: `${a.places.length} place${a.places.length === 1 ? "" : "s"}${open(a) ? ` · ${open(a)} open` : " · done"}`, checked: k === i, run: () => go(k) }));
  body.append(h("div", { class: "areah" },
    h("button", { class: "iconbtn", type: "button", disabled: i === 0, "aria-label": "Previous area", onclick: () => go(i - 1) }, icon("left")),
    h("button", { class: "k", type: "button", "aria-haspopup": "dialog", onclick: (ev) => openActs(ev.currentTarget, "Areas", menuItems()) },
      h("b", {}, area.name, icon("down")), h("small", { text: `Area ${i + 1} of ${areas.length} · ${area.places.length} place${area.places.length === 1 ? "" : "s"}${open(area) ? ` · ${open(area)} open` : ""}` })),
    h("button", { class: "iconbtn", type: "button", disabled: i === areas.length - 1, "aria-label": "Next area", onclick: () => go(i + 1) }, icon("right"))),
    h("div", { class: "prog", role: "img", "aria-label": `${decided} of ${all.length} places decided` }, h("i", { style: `width:${Math.round((decided / all.length) * 100)}%` })));
  if (can) body.append(h("p", { id: "wishStatus", class: "savestate", "aria-live": "polite" }));
  if (can) renderWishBox(body, plan, area);
  const list = h("div", { class: "group places" });
  for (const x of area.places) {
    const v = pickOf(w, x), c = w.claude[x.id], p = x.p;
    const who = x.savedBy.map((u) => (userById(u) || {}).name || "someone");
    const facts = [CAT_LABEL[p.category] || p.category, p.time_needed, who.length ? who.join(" + ") : null, p.geo_source === "claude" ? "spot approximate" : nameToCheck(p.id) ? "check the name" : null].filter(Boolean).join(" · ");
    const reel = reelById(p.reel_id), shown = shownPinId(x.id), acts = [];
    if (hasPt(p)) acts.push({ label: "Show on map", icon: "pin", run: () => focusPoint([p.lng, p.lat], 4) });
    if (shown) acts.push({ label: "Place card", icon: "info", run: () => { state.cardFromPlan = true; openCard(shown, true); } });
    if (reel && reel.permalink) acts.push({ label: "Open the reel", icon: "external", href: reel.permalink });
    const ctl = can ? h("div", { class: "mini", role: "group", "aria-label": `Verdict for ${p.place_name}` }, VERDICTS.map((k) =>
      h("button", { type: "button", class: !v && c && c.verdict === k ? "sug" : null, "aria-pressed": String(v === k), title: !v && c && c.verdict === k ? `${aiName()} suggests this` : null,
        onclick: () => { setPick(plan, x.id, v === k ? null : k); queueWishSave(plan); redraw(); } }, VERDICT_BTN[k])))
      : h("small", { class: "v-" + (v || "open"), text: v ? VERDICT_LABEL[v] : "not decided" });
    list.append(h("div", { class: "place" }, catBadge(p.category),
      h("div", { class: "k" }, h("b", { text: p.place_name }), facts ? h("small", { text: facts }) : null),
      acts.length ? h("button", { class: "more", type: "button", "aria-label": `More for ${p.place_name}`, "aria-haspopup": "dialog", onclick: (ev) => openActs(ev.currentTarget, p.place_name, acts) }, icon("dots")) : null,
      h("div", { class: "ctl" }, ctl),
      c && c.why ? h("div", { class: "reason" + (v && c.verdict !== v ? " differs" : "") }, icon("spark"), h("span", { text: (v && c.verdict !== v ? `${aiName()}: ${VERDICT_BTN[c.verdict].toLowerCase()}. ` : "") + c.why })) : null));
  }
  body.append(list);
  if (area.places.length > MAX_WISH_PLACES) body.append(h("p", { class: "help", text: `${aiName()} looks at the first ${MAX_WISH_PLACES} places of an area; decide the rest yourself.` }));
  const next = areas.findIndex((a, k) => k > i && a.places.some((x) => !pickOf(w, x)));
  if (can && i < areas.length - 1) body.append(h("div", { class: "actions" }, h("button", { class: "btn", type: "button", onclick: () => go(next >= 0 ? next : i + 1) }, next >= 0 ? `Next open area: ${areas[next].name}` : "Next area", icon("right"))));
  if (can) renderWishStatus();
}
// "Saving… / Saved / Not saved: Retry" under the progress bar (picks save by themselves).
export function renderWishStatus() {
  const el = document.getElementById("wishStatus"), plan = curPlan();
  if (!el || !plan) return;
  const w = wishEdit(plan), sv = w.save, pending = Object.keys(w.picks).length;
  el.replaceChildren();
  el.className = "savestate" + (sv && sv.state === "error" ? " warn" : "");
  if (sv && sv.state === "error") el.append("Not saved: " + (sv.error && sv.error.message ? clip(sv.error.message, 120) : "storage unavailable") + " ",
    h("button", { class: "linkbtn", type: "button", onclick: () => flushWish(plan) }, "Try again"));
  else if ((sv && sv.state === "saving") || pending) el.textContent = "Saving…";
  else if (sv && sv.state === "saved") el.textContent = "✓ Saved";
  else el.textContent = "";
}
// The open area on the map: a ring around its places (renderRoute draws it) and a gentle zoom to it.
export function wishRing(area) {
  const pts = area.places.map((x) => x.p).filter(hasPt);
  if (!pts.length) return null;
  const c = { lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length, lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length };
  return { ...c, km: Math.max(4, Math.max(...pts.map((p) => distanceKm(c, p))) + 3) };
}
export function showWishArea(area) {
  const r = area && wishRing(area);
  if (!r || !map) return;
  const dLat = (r.km * 1.6) / 110.57, dLng = dLat / Math.max(0.2, Math.cos((r.lat * Math.PI) / 180));
  fitBox([r.lng - dLng, r.lat - dLat, r.lng + dLng, r.lat + dLat], true);
}
// Claude for the open area: the composer (idle / error), working, then "Use Claude's picks" (ready).
function renderWishBox(body, plan, area) {
  const w = wishEdit(plan), d = w.draft && w.draft.area === area.key ? w.draft : null;
  if (!state.sample) return;
  if (d && d.status === "thinking") {
    body.append(workingBox(`${aiName()} is looking at ${area.name}`, "Usually 10 to 30 seconds.", d));
    return;
  }
  const box = h("div", {});
  if (!(d && d.status === "ready") && !claudeGate(box, () => suggestArea(null))) { body.append(box); return; }
  if (d && d.status === "ready") {
    const r = d.result, left = area.places.filter((x) => w.claude[x.id] && !pickOf(w, x)).length;
    if (r.problems.length) body.append(warnBox(r.problems));
    if (left) body.append(h("section", { class: "next", "aria-label": `${aiName()}'s suggestions` }, h("span", { class: "ico", "aria-hidden": "true" }, icon("spark")),
      h("span", { class: "k" }, h("b", { text: `${aiName()} suggests ${left} pick${left === 1 ? "" : "s"}` }), h("small", { text: r.summary || "Dashed under each place; tap your own, or use them all." })),
      h("button", { class: "btn primary small", type: "button", onclick: () => { useClaudePicks(curPlan(), area); queueWishSave(curPlan()); renderPlan(); } }, "Use them")));
  }
  if (d && d.status === "error") body.append(h("p", { class: "help warn", text: d.error.code === "plain" ? d.error.message : draftCopy(d.error).replace("draft the day", "sort the area").replace("a day plan", "a list of verdicts") }));
  body.append(composer(`Wishes for ${aiName()}`, "Anything to weigh? e.g. we don't hike", d && d.status === "error" ? "Try again" : d ? "Ask again" : "Suggest", (ask) => suggestArea(ask), !d));
}
