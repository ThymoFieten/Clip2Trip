/** Opening and closing the panel, and remembering the view. */
import { $, lsSet, lsGet } from "../base/browser.js";
import { state, curTrip } from "../base/state.js";
import { renderPins } from "../map/view.js";
import { renderAll, renderChips } from "./top-bar.js";
import { openCard } from "./place-card.js";
import { curPlan } from "../plan/model.js";
import { loadPlan } from "../plan/store.js";
import { renderRoute } from "../plan/on-map.js";
import { clearSearch } from "../boot.js";
import { listen } from "../base/tell.js";

// ---------- Panel ----------
// Focus moves into the panel when it opens (a new kind) and back to what opened it when it closes.
let panelOpener = null;
export function openPanel(kind, opts) {
  const fresh = state.panel !== kind, panel = $("panel");
  if (fresh && panel.hidden) { const a = document.activeElement; panelOpener = a && a !== document.body && !panel.contains(a) ? a : null; panel.style.maxHeight = ""; }
  state.panel = kind; if (kind === "trip") state.tripUi = {}; panel.hidden = false; panel.dataset.kind = kind;
  if (kind === "plan" && !state.cardFromPlan) state.planUi = { view: "days", day: null, branch: {} };
  if (kind !== "card") state.cardFromPlan = false;
  if (kind === "plan") loadPlan().then(() => { if (state.panel === "plan") renderAll(); });
  if (kind !== "card") { state.selected = null; renderPins(); }
  renderAll(); panel.scrollTop = 0;
  if (fresh && !(opts && opts.keepFocus)) try { panel.focus({ preventScroll: true }); } catch { /* old browser */ }
}
export function closePanel() {
  const panel = $("panel"), had = !panel.hidden, back = panelOpener; panelOpener = null;
  if (state.q) clearSearch();
  state.panel = null; state.selected = null; state.cardFromPlan = false; panel.hidden = true; panel.style.maxHeight = ""; renderPins(); renderRoute(); renderChips();
  if (had && panel.contains(document.activeElement)) { if (back && back.isConnected) back.focus({ preventScroll: true }); else document.activeElement.blur(); }
  saveView();
}
// The open card / plan day / list, kept per browser so a reload comes back to it.
const LS_VIEW = "clip2trip.view";
let viewRestored = false;
export function saveView() {
  if (!viewRestored) return; // the first renders must not overwrite what the last visit left
  const ui = state.planUi || {};
  const v = state.panel === "card" && state.selected ? { panel: "card", id: state.selected }
    : state.panel === "plan" ? { panel: "plan", day: ui.day != null ? ui.day : null, view: ui.view || "days" }
    : state.panel === "list" ? { panel: "list" } : null;
  lsSet(LS_VIEW, v ? JSON.stringify(v) : null);
}
// Once, after the first load: the card / list / plan day open at the last visit.
function restoreView() {
  if (viewRestored || state.loading) return;
  viewRestored = true;
  let v = null; try { v = JSON.parse(lsGet(LS_VIEW) || "null"); } catch { v = null; }
  if (!v || state.panel) return;
  if (v.panel === "card" && state.pins.some((p) => p.id === v.id)) openCard(v.id, true);
  else if (v.panel === "list") openPanel("list");
  else if (v.panel === "plan" && curTrip()) {
    openPanel("plan"); state.planUi.view = v.view || "days";
    if (v.day != null) loadPlan().then(() => { if (state.panel === "plan" && curPlan()) { state.planUi.day = v.day; renderAll(); } });
  }
}
listen("loaded", restoreView);
