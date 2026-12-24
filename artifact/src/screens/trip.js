/** Making a trip, and its details. */
import { COUNTRIES } from "../base/geo-data.js";
import { MAX_PEOPLE } from "../base/constants.js";
import { $ } from "../base/browser.js";
import { countryName } from "../base/countries.js";
import { h, icon } from "../base/elements.js";
import { state, curTrip, userById } from "../base/state.js";
import { createTrip, includePins, includeAllPins, deleteTrip } from "../store/people-trips.js";
import { loadTrip } from "../store/merged-places.js";
import { aiName } from "../reels/ai-messages.js";
import { topCountry } from "../map/view.js";
import { chooseTrip, renderAll } from "./top-bar.js";
import { closePanel, openPanel } from "./panel.js";
import { curPlan, TRANSPORT_LABEL } from "../plan/model.js";
import { canPlan } from "../plan/store.js";
import { tripNights } from "../plan/day.js";
import { fmtRange } from "../plan-screens/overview.js";
import { renderFrameRows } from "../plan-screens/trip-form.js";
import { renderPrefsRows } from "../plan-screens/prefs-form.js";
import { toast, busy } from "./toast.js";

// ---------- Trips ----------
export function renderNewTrip() {
  const body = $("panelBody"); body.replaceChildren();
  $("panelEyebrow").textContent = "New trip";
  const withPins = [...new Set(state.pins.map((p) => p.country).filter(Boolean))].sort((a, b) => countryName(a).localeCompare(countryName(b)));
  const others = Object.keys(COUNTRIES).filter((c) => !withPins.includes(c)).sort((a, b) => countryName(a).localeCompare(countryName(b)));
  const start = state.country || topCountry() || withPins[0] || null; // null: nothing on the map yet, so they choose
  const name = h("input", { id: "tripName", type: "text", maxlength: "80", placeholder: "Road trip 2026", value: "" });
  const country = h("select", { id: "tripCountry", required: true },
    start ? null : h("option", { value: "", selected: true, disabled: true }, "Choose a country"),
    withPins.length ? h("optgroup", { label: "Countries with places" }, withPins.map((c) => h("option", { value: c, selected: c === start }, countryName(c)))) : null,
    h("optgroup", { label: "All countries" }, others.map((c) => h("option", { value: c, selected: c === start }, countryName(c)))));
  const boxes = state.users.map((u) => h("input", { type: "checkbox", value: u.id, checked: u.id === state.person || state.users.length <= 2 }));
  const preview = h("p", { class: "help", "aria-live": "polite" });
  const picked = () => boxes.filter((b) => b.checked).map((b) => b.value);
  const update = () => {
    const ids = picked(), n = loadTrip({ country: country.value, countries: [country.value], members: ids, excluded: [] }).size;
    preview.textContent = !country.value ? "Choose where you're going." : !ids.length ? "Pick who is going." : ids.length > MAX_PEOPLE ? `At most ${MAX_PEOPLE} people.` : `${n} ${n === 1 ? "place" : "places"} in ${countryName(country.value)} from ${ids.length} ${ids.length === 1 ? "list" : "lists"}.`;
  };
  country.addEventListener("change", update); boxes.forEach((b) => b.addEventListener("change", update));
  const form = h("form", { class: "form", onsubmit: (ev) => {
      ev.preventDefault();
      const ids = picked(), btn = ev.submitter || ev.target.querySelector("button[type=submit]");
      if (!ids.length || ids.length > MAX_PEOPLE) { toast(`A trip has 1 to ${MAX_PEOPLE} people.`); return; }
      busy(btn, async () => {
        const t = await createTrip(name.value.trim() || countryName(country.value) + " trip", country.value, ids);
        toast("Trip created."); closePanel(); chooseTrip(t.id);
      });
    } },
    h("label", {}, "Name", name), h("label", {}, "Country", country),
    h("fieldset", { class: "people" }, h("legend", { text: "People (1 to " + MAX_PEOPLE + ")" }), state.users.map((u, i) => h("label", { class: "check" }, boxes[i], u.name))),
    preview,
    h("p", { class: "help", text: "Going alone? Pick just yourself. The trip follows the lists of the people in it: new places in this country show up by themselves, and a place two people saved shows once." }),
    h("div", { class: "actions" }, h("button", { class: "btn primary", type: "submit" }, "Create trip"), h("button", { class: "btn", type: "button", onclick: closePanel }, "Cancel")));
  if (!state.users.length) form.prepend(h("p", { class: "help", text: "No people yet. They appear once the users table has rows." }));
  body.append(form); update();
}
export function renderTripPanel() {
  const body = $("panelBody"); body.replaceChildren();
  const trip = curTrip(); if (!trip) { closePanel(); return; }
  $("panelEyebrow").textContent = "Trip details";
  const view = state.tripView || loadTrip(trip), both = [...view.values()].filter((g) => g.savedBy.length > 1).length;
  const ui = state.tripUi || (state.tripUi = {}), plan = curPlan(), can = canPlan();
  body.append(h("h2", { text: trip.name }));
  const fact = (k, v) => h("div", { class: "row-i" }, h("div", { class: "k" }, h("b", { text: k })), h("span", { class: "v", text: v }));
  body.append(h("div", { class: "group" }, fact(trip.countries.length > 1 ? "Countries" : "Country", trip.countries.map(countryName).join(", ")),
    fact("People", trip.members.map((u) => (userById(u) || {}).name || "Someone").join(" + ")),
    fact("Places", `${view.size}` + (both ? ` · ${both} saved by more than one` : ""))));
  if (plan && can) {
    body.append(h("p", { class: "gh", text: "Dates and places" })); renderFrameRows(body, plan, ui);
    body.append(h("p", { class: "gh", text: "How you travel" })); renderPrefsRows(body, plan, ui);
    body.append(h("p", { class: "help", text: `${aiName()} plans within these.` }));
  } else if (plan) {
    const t = plan.trip, n = tripNights(t);
    body.append(h("div", { class: "group" }, fact("Dates", t.start_date ? fmtRange(t.start_date, t.end_date) + (n != null ? ` · ${n} nights` : "") : "Not set"),
      fact("Start → end", `${(t.start_place || {}).name || "?"} → ${(t.end_place || {}).name || "?"}`), fact("Getting around", TRANSPORT_LABEL[t.transport] || "Not set")));
  }
  // Left-out places, one row per place name, each with its own "Bring back".
  const out = new Map();
  for (const id of trip.excluded) { const p = state.pins.find((x) => x.id === id); const k = p ? p.place_name : "A deleted place"; out.set(k, [...(out.get(k) || []), id]); }
  body.append(h("p", { class: "gh", text: `Left out · ${out.size}` }));
  if (out.size) body.append(h("div", { class: "group" }, [...out].map(([name, ids]) => h("div", { class: "row-i" }, h("div", { class: "k" }, h("b", { text: name })),
    can ? h("button", { class: "btn small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { await includePins(trip, ids); toast(`${name} is back.`); renderAll(); }) }, "Bring back") : null)),
    can && out.size > 1 ? h("div", { class: "row-i" }, h("div", { class: "k" }), h("button", { class: "btn small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { await includeAllPins(trip); toast("All places are back."); renderAll(); }) }, `Bring back all ${out.size}`)) : null));
  else body.append(h("p", { class: "help", text: "Open a place, then “Leave out of trip” to hide it here. It stays in its owner's list." }));
  body.append(h("div", { class: "actions" }, h("button", { class: "btn primary", type: "button", onclick: () => openPanel("plan") }, icon("calendar"), "Open the plan")));
  if (!can) return;
  if (!ui.confirmDelete) body.append(h("div", { class: "actions apart" }, h("button", { class: "btn small danger", type: "button", onclick: () => { ui.confirmDelete = true; renderTripPanel(); } }, "Delete trip…")));
  else body.append(h("div", { class: "confirm" }, h("b", { text: "Delete this trip?" }), h("p", { class: "help", text: (() => {
      const days = plan ? new Set(plan.days.map((d) => d.day_no)).size : 0;
      return (days ? `Its plan goes too: ${days} planned day${days === 1 ? "" : "s"}, and its route. ` : "") + "Everyone's places stay.";
    })() }),
    h("div", { class: "actions" }, h("button", { class: "btn danger solid small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { await deleteTrip(trip); ui.confirmDelete = false; toast("Trip deleted."); closePanel(); renderAll(); }) }, "Delete trip"),
      h("button", { class: "btn small", type: "button", onclick: () => { ui.confirmDelete = false; renderTripPanel(); } }, "Keep it"))));
}

