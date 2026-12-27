/** Drawing everything again, the bar at the top, and picking a person or trip. */
import { LS_TRIP, CATS } from "../base/constants.js";
import { $, lsSet, savePerson } from "../base/browser.js";
import { countryName } from "../base/countries.js";
import { h, icon } from "../base/elements.js";
import { state, inboxReels, curTrip, userById } from "../base/state.js";
import { joinRequests } from "../base/rows.js";
import { renderPins, visiblePins, setCountry, tripStart, viewPins } from "../map/view.js";
import { menu, renderMenu } from "./menus.js";
import { renderEmpty, renderBanner } from "./empty.js";
import { saveView, closePanel } from "./panel.js";
import { renderList } from "./place-list.js";
import { renderCard } from "./place-card.js";
import { renderInbox } from "./inbox.js";
import { renderNewTrip, renderTripPanel } from "./trip.js";
import { curPlan } from "../plan/model.js";
import { loadPlan } from "../plan/store.js";
import { watchDays, checkEstLegs } from "../plan/sync.js";
import { checkRouteLegs } from "../plan/route-edit.js";
import { learnTripHours } from "../plan/facts.js";
import { renderRoute } from "../plan/on-map.js";
import { renderPlan } from "../plan-screens/overview.js";
import { renderSettings } from "./settings.js";

// ---------- UI rendering ----------
export function renderAll() {
  renderTop(); renderChips(); renderPins(); renderEmpty(); renderBanner();
  if (state.panel === "card") renderCard(); else if (state.panel === "inbox") renderInbox(); else if (state.panel === "settings") renderSettings();
  else if (state.panel === "newtrip") renderNewTrip(); else if (state.panel === "trip") renderTripPanel(); else if (state.panel === "plan") renderPlan();
  else if (state.panel === "list") renderList();
  renderRoute(); saveView();
  $("modeBadge").hidden = state.mode !== "mock";
}
// The floating bar: the scope button (whose places: one person, everyone or a trip) with the place count, search,
// the category filter, the place menu (zoom to a country), Plan/Trip while a trip is picked, and the app buttons.
const AV_COLORS = ["#0b6b6f", "#b0532c", "#3f5bb5", "#7b6a14", "#a33d6b", "#2f7d4f", "#5b6770", "#8a4b1e", "#1f6f99", "#6b5a2e"];
const personColor = (u) => AV_COLORS[((Number(u && u.slot) || 1) - 1 + AV_COLORS.length) % AV_COLORS.length];
const initialOf = (name) => (String(name || "?").trim()[0] || "?").toUpperCase();
export function avatar(kind, u) {
  if (kind === "trip") return h("span", { class: "av trip", "aria-hidden": "true" }, icon("plane"));
  if (kind === "all") return h("span", { class: "av all", "aria-hidden": "true" }, icon("users"));
  return h("span", { class: "av", "aria-hidden": "true", style: `background:${personColor(u)};color:#fff` }, initialOf(u && u.name));
}
export function renderTop() {
  const inbox = inboxReels().length + joinRequests().length, trip = curTrip(), person = !trip && state.person ? userById(state.person) : null;
  const name = trip ? trip.name : person ? person.name : "Everyone";
  let txt;
  if (state.mode === "pending") txt = "Connecting…";
  else if (state.loading) txt = "Loading…";
  else if (state.mode === "none") txt = "Not connected";
  else {
    const n = visiblePins().length;
    const reading = state.job ? `reading ${Math.min(state.job.done + 1, state.job.total)}/${state.job.total}` : "";
    txt = reading && innerWidth < 820 ? reading : `${n} ${n === 1 ? "place" : "places"}` + (reading ? " · " + reading : ""); // a phone shows only the progress
  }
  $("counts").textContent = txt;
  $("scopeName").textContent = name;
  $("scopeAv").replaceWith(Object.assign(avatar(trip ? "trip" : person ? "person" : "all", person), { id: "scopeAv" }));
  $("scopeBtn").setAttribute("aria-label", `Whose places: ${name}, ${txt}`);
  $("scopeBtn").classList.toggle("busy", !!state.job);
  const b = $("inboxBadge"); b.hidden = !inbox; b.textContent = inbox > 99 ? "99+" : String(inbox);
  $("inboxBtn").setAttribute("aria-label", `Open inbox, ${inbox} items`);
}
// Pick a person's list, or everyone's (id null). Leaving a trip stops following its plan.
export function choosePerson(id) {
  const wasTrip = !!state.trip;
  state.trip = null; state.person = id; lsSet(LS_TRIP, null); savePerson();
  if (wasTrip) { state.plan = null; state.planError = null; watchDays(); }
  if (state.panel && state.panel !== "list") closePanel();
  renderAll();
  if (!visiblePins().some((p) => p.country === state.country)) setCountry(null); // the country on screen stays when they have places there
}
// Pick a trip (picking it again leaves it: everyone's pins).
export function chooseTrip(id) {
  if (state.trip === id) {
    state.trip = null; state.person = null; state.plan = null; state.planError = null; lsSet(LS_TRIP, null); savePerson(); watchDays();
    if (state.panel) closePanel();
    renderAll();
    if (!visiblePins().some((p) => p.country === state.country)) setCountry(null);
    return;
  }
  state.trip = id; lsSet(LS_TRIP, id);
  if (state.panel && state.panel !== "list") closePanel();
  state.plan = null; state.planError = null;
  watchDays();
  renderAll(); setCountry(tripStart());
  loadPlan().then(() => { renderAll(); return checkEstLegs(curPlan()).then(async (n) => n + await checkRouteLegs(curPlan()) + await learnTripHours(curPlan())); }).then((n) => { if (n) renderAll(); });
}
// Countries of the current view, most places first (a trip: its own countries).
export function viewCountries() {
  const trip = curTrip(), per = {};
  for (const p of viewPins()) if (p.country) per[p.country] = (per[p.country] || 0) + 1;
  const codes = trip ? trip.countries : Object.keys(per).sort((a, b) => per[b] - per[a] || countryName(a).localeCompare(countryName(b)));
  return { codes, per };
}
export function viewCategories() {
  const count = {}; for (const p of viewPins()) count[p.category] = (count[p.category] || 0) + 1;
  return { list: CATS.filter((c) => count[c] || state.filt.cats.has(c)), count };
}
// The bar's buttons (the name stays: every filter change calls renderChips).
export function renderChips() {
  const trip = curTrip(), cats = state.filt.cats, { codes } = viewCountries();
  const pb = $("placeBtn");
  pb.hidden = trip ? codes.length <= 1 : !codes.length;
  $("placeLbl").textContent = state.country ? countryName(state.country) : trip ? "Whole trip" : "World";
  pb.setAttribute("aria-label", `Zoom to a country: now ${state.country ? countryName(state.country) : "the world"}`);
  const plan = $("planBtn"), tb = $("tripBtn");
  plan.hidden = tb.hidden = !trip;
  plan.setAttribute("aria-pressed", String(state.panel === "plan")); tb.setAttribute("aria-pressed", String(state.panel === "trip"));
  const fb = $("filterBadge"); fb.hidden = !cats.size; fb.textContent = String(cats.size);
  $("filterBtn").classList.toggle("on", cats.size > 0);
  $("filterBtn").setAttribute("aria-label", cats.size ? `Filter by category: ${cats.size} on` : "Filter by category");
  if (menu.kind) renderMenu();
}
