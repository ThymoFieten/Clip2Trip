/** Starting the page: what each button does, and the first load. */
import { LS_MOCK, MOCK } from "./base/constants.js";
import { lsGet, $ } from "./base/browser.js";
import { state } from "./base/state.js";
import { loadData } from "./store/load.js";
import { patientMcp } from "./reels/retries.js";
import { topInset } from "./map/base.js";
import { applyBaseStyle } from "./map/styles.js";
import { zoomBy, zoomFit, setPlacingCursor, initMap } from "./map/view.js";
import { renderAll } from "./screens/top-bar.js";
import { openMenu, closeMenu, menu, placeMenu } from "./screens/menus.js";
import { renderBanner } from "./screens/empty.js";
import { closePanel, openPanel } from "./screens/panel.js";
import { renderList, listPins, otherMatches } from "./screens/place-list.js";
import { openCard } from "./screens/place-card.js";
import { cancelMove } from "./screens/place-by-hand.js";
import { viewerOf } from "./plan/store.js";
import { renderRoute } from "./plan/on-map.js";
import { renderUpdate } from "./screens/update.js";

// ---------- Boot ----------
export function decideMode() {
  const pref = lsGet(LS_MOCK); // "1" = force sample data, "0" = off, null = default
  if (MOCK && pref === "1") state.mode = "mock";
  else if (state.mcp && (!state.host || state.host === "up" || (state.host === "late" && !state.realDb))) state.mode = "sql";
  else if (MOCK && pref !== "0") state.mode = "mock";
  else if (state.realDb) state.mode = "cloud"; // a phone: pins from the computer's copy, plans in storage
  else state.mode = state.capsResolved ? "none" : "pending";
  applyBaseStyle(); renderUpdate();
  // On a phone pins are read-only, so there is nothing to do in the inbox (it would only offer buttons that can't work).
  $("inboxBtn").hidden = state.mode === "cloud" && state.host !== "late";
}
$("inboxBtn").addEventListener("click", () => (state.panel === "inbox" ? closePanel() : openPanel("inbox")));
$("settingsBtn").addEventListener("click", () => (state.panel === "settings" ? closePanel() : openPanel("settings")));
$("panelClose").addEventListener("click", closePanel);
$("zoomIn").addEventListener("click", () => zoomBy(1.6));
$("zoomOut").addEventListener("click", () => zoomBy(1 / 1.6));
$("zoomFit").addEventListener("click", zoomFit);
$("listBtn").addEventListener("click", () => (state.panel === "list" ? closePanel() : openPanel("list")));
// The top bar's real height (chips grow on touch screens): the docked panel and the banner sit below it.
new ResizeObserver(() => { document.documentElement.style.setProperty("--top-h", Math.round(topInset()) + "px"); renderBanner(); }).observe(document.querySelector(".top"));
// The bar: menus, Plan/Trip, search (typing lists the matching places; Enter opens the first one).
$("scopeBtn").addEventListener("click", (ev) => openMenu("scope", ev.currentTarget));
$("placeBtn").addEventListener("click", (ev) => openMenu("place", ev.currentTarget));
$("filterBtn").addEventListener("click", (ev) => openMenu("filter", ev.currentTarget));
$("planBtn").addEventListener("click", () => (state.panel === "plan" ? closePanel() : openPanel("plan")));
$("tripBtn").addEventListener("click", () => (state.panel === "trip" ? closePanel() : openPanel("trip")));
$("scrim").addEventListener("click", () => closeMenu());
$("pop").addEventListener("keydown", (ev) => {
  if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp" && ev.key !== "Home" && ev.key !== "End") return;
  const items = [...$("pop").querySelectorAll(".mi")]; if (!items.length) return;
  ev.preventDefault();
  const i = items.indexOf(document.activeElement), n = items.length;
  const j = ev.key === "Home" ? 0 : ev.key === "End" ? n - 1 : i < 0 ? 0 : (i + (ev.key === "ArrowDown" ? 1 : -1) + n) % n;
  items[j].focus();
});
addEventListener("resize", () => { if (menu.kind) placeMenu(); });
const searchBox = $("searchInput");
searchBox.addEventListener("input", () => {
  state.q = searchBox.value.trim();
  if (state.q && state.panel !== "list") openPanel("list", { keepFocus: true });
  else if (state.panel === "list") renderList();
});
searchBox.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") { const p = listPins()[0] || otherMatches()[0]; if (p) { ev.preventDefault(); openCard(p.id, true); } }
  else if (ev.key === "Escape" && searchBox.value) { ev.preventDefault(); ev.stopPropagation(); clearSearch(); if (state.panel === "list") renderList(); }
});
export function clearSearch() { state.q = ""; searchBox.value = ""; }
// The phone sheet: drag the handle (snap to short / half / tall, or down to close); a tap or Enter toggles half / tall.
(function sheetDrag() {
  const panel = $("panel"), grab = $("panelGrab");
  let start = null, moved = false;
  const wide = () => innerWidth >= 820;
  const room = () => innerHeight - topInset() - 8;
  grab.addEventListener("pointerdown", (ev) => {
    if (wide()) return;
    start = { y: ev.clientY, h: panel.getBoundingClientRect().height }; moved = false;
    grab.setPointerCapture(ev.pointerId); panel.classList.add("dragging");
  });
  grab.addEventListener("pointermove", (ev) => {
    if (!start) return;
    const dy = ev.clientY - start.y; if (Math.abs(dy) > 6) moved = true;
    if (moved) panel.style.maxHeight = Math.max(80, Math.min(room(), start.h - dy)) + "px";
  });
  const end = () => {
    if (!start) return;
    panel.classList.remove("dragging");
    const hNow = panel.getBoundingClientRect().height, vh = innerHeight; start = null;
    if (!moved) return;
    if (hNow < vh * 0.2) { closePanel(); return; }
    panel.style.maxHeight = hNow < vh * 0.48 ? "36%" : hNow < vh * 0.78 ? "" : room() + "px";
    if (state.panel === "card") renderRoute();
  };
  grab.addEventListener("pointerup", end); grab.addEventListener("pointercancel", end);
  grab.addEventListener("click", () => {
    if (moved) { moved = false; return; }
    panel.style.maxHeight = panel.style.maxHeight && panel.style.maxHeight !== "36%" ? "" : room() + "px";
  });
})();
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { if (menu.kind) closeMenu(); else if (state.moving) cancelMove(); else if (state.placing) { state.placing = null; setPlacingCursor(false); renderBanner(); } else closePanel(); } });

// The plan tabs stick right under the panel head, whatever its height (touch screens get bigger buttons).
try { new ResizeObserver(([e]) => $("panel").style.setProperty("--head-h", Math.round(e.target.getBoundingClientRect().height) + "px")).observe(document.querySelector(".panel-head")); } catch { /* old browser: 54 px */ }
initMap();
decideMode();
renderAll();
if (state.mode === "mock") loadData();

(async function boot() {
  const c = window.claude;
  const use = (name) => (c && typeof c.use === "function" ? Promise.resolve(c.use(name)).catch(() => null) : Promise.resolve(null));
  const [mcp, sample, db, user] = await Promise.all([use("mcp"), use("sample"), use("db"), use("user")]);
  const who = await viewerOf(user);
  state.guest = who.guest; state.planReadOnly = who.readOnly;
  state.mcp = who.guest ? null : patientMcp(mcp); state.sample = sample || null; state.realDb = db || null;
  if (state.sample && typeof state.sample.limits === "function") {
    try { state.sampleLimits = await state.sample.limits(); } catch { state.sampleLimits = null; }
  }
  state.capsResolved = true;
  const before = state.mode;
  decideMode();
  if (state.mode === "sql" || state.mode === "cloud" || (state.mode === "mock" && before !== "mock")) await loadData();
  else renderAll();
})();
