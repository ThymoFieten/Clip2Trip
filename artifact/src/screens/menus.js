/** The menus under the bar's buttons. */
import { CAT_LABEL } from "../base/constants.js";
import { $ } from "../base/browser.js";
import { countryName } from "../base/countries.js";
import { icon, h, catSw } from "../base/elements.js";
import { curTrip, state } from "../base/state.js";
import { loadList } from "../store/merged-places.js";
import { fold } from "../geomatch.js";
import { setCountry, renderPins } from "../map/view.js";
import { choosePerson, avatar, chooseTrip, viewCountries, viewCategories, renderChips, renderTop } from "./top-bar.js";
import { openPanel } from "./panel.js";
import { renderList } from "./place-list.js";
import { canPlan } from "../plan/store.js";
import { toast } from "./toast.js";

// ---- Menus (scope, place, filter): a popover under the button, a bottom sheet on a phone ----
export const menu = { kind: null, anchor: null, q: "", title: null, items: [] };
// A small action menu (the ⋯ of a day item, a stop or a place; the area picker): items = [{label, icon, sub, danger, checked, run}].
// items: {label, icon, run} or {label, icon, href}: another site opens through a real link (claude.ai blocks window.open).
export function openActs(anchor, title, items) {
  if (menu.kind === "acts" && menu.anchor === anchor) { closeMenu(); return; }
  closeMenu(true);
  if (!items.length) return;
  menu.title = title; menu.items = items;
  openMenu("acts", anchor);
}
export function openMenu(kind, anchor) {
  if (menu.kind === kind) { closeMenu(); return; }
  closeMenu(true);
  Object.assign(menu, { kind, anchor, q: "" });
  anchor.setAttribute("aria-expanded", "true");
  $("scrim").hidden = false; $("pop").hidden = false;
  renderMenu(); placeMenu();
  const pop = $("pop"), first = pop.querySelector(".find input") || pop.querySelector('.mi[aria-checked="true"]') || pop.querySelector(".mi");
  (first || pop).focus({ preventScroll: true });
}
export function closeMenu(quiet) {
  if (!menu.kind) return;
  const pop = $("pop"), back = menu.anchor, had = pop.contains(document.activeElement);
  back.setAttribute("aria-expanded", "false");
  menu.kind = null; menu.anchor = null; pop.hidden = true; $("scrim").hidden = true; pop.replaceChildren();
  if (!quiet && had && back.isConnected) back.focus({ preventScroll: true });
}
export function placeMenu() {
  const pop = $("pop");
  if (!menu.anchor || innerWidth < 820) { pop.style.left = pop.style.top = ""; return; }
  const r = (menu.kind === "scope" ? menu.anchor.closest(".omni") : menu.anchor).getBoundingClientRect();
  pop.style.left = Math.max(12, Math.min(menu.kind === "filter" || menu.kind === "acts" ? r.right - pop.offsetWidth : r.left, innerWidth - pop.offsetWidth - 12)) + "px";
  pop.style.top = Math.round(r.bottom + 8) + "px";
}
const chk = () => { const s = icon("check"); s.setAttribute("class", "ic chk"); return s; };
const mi = (attrs, ...kids) => (attrs.href ? h("a", { class: "mi", target: "_blank", rel: "noopener noreferrer", ...attrs }, ...kids) : h("button", { class: "mi", type: "button", ...attrs }, ...kids));
// The popover is a labelled dialog; only real choices sit in its role="menu" list (in labelled groups). The title,
// the find field, notes and Clear / Done stay outside the list, so a screen reader announces the menu correctly.
export function renderMenu() {
  const pop = $("pop"), keep = document.activeElement && pop.contains(document.activeElement) ? document.activeElement.dataset.k : null;
  pop.replaceChildren();
  const trip = curTrip(), pick = (fn) => () => { closeMenu(); fn(); };
  const label = { scope: "Whose places", place: "Zoom to a country", filter: "Filter by category" }[menu.kind] || menu.title || "Menu";
  pop.setAttribute("role", "dialog"); pop.setAttribute("aria-label", label);
  const list = h("div", { class: "mlist", role: "menu", "aria-label": label });
  const group = (name, ...items) => {
    const id = "mg-" + name.toLowerCase().replace(/\W+/g, "-");
    return h("div", { role: "group", "aria-labelledby": id }, h("div", { class: "grp", id, text: name }), ...items);
  };
  if (menu.kind === "scope") {
    pop.append(h("div", { class: "title", text: "Show places of" }), list);
    const people = [mi({ role: "menuitemradio", "aria-checked": String(!trip && !state.person), "data-k": "all", onclick: pick(() => choosePerson(null)) },
      avatar("all"), h("span", { class: "grow" }, h("span", { text: "Everyone" })), h("span", { class: "n", text: String(loadList(null).size) }), chk())];
    for (const u of state.users)
      people.push(mi({ role: "menuitemradio", "aria-checked": String(!trip && state.person === u.id), "data-k": "u" + u.id, onclick: pick(() => choosePerson(u.id)) },
        avatar("person", u), h("span", { class: "grow" }, h("span", { text: u.name })), h("span", { class: "n", text: String(loadList(u.id).size) }), chk()));
    list.append(group("People", ...people));
    const newTrip = canPlan() && (state.mode === "sql" || state.mode === "mock" || state.mode === "cloud");
    const trips = state.trips.map((t) => mi({ role: "menuitemradio", "aria-checked": String(trip === t), "data-k": "t" + t.id, onclick: pick(() => { if (state.trip !== t.id) chooseTrip(t.id); }) },
      avatar("trip"), h("span", { class: "grow" }, h("span", { text: t.name }), h("small", { text: t.countries.map(countryName).join(", ") })), chk()));
    if (newTrip) trips.push(mi({ class: "mi add", role: "menuitem", "data-k": "new", onclick: pick(() => openPanel("newtrip")) },
      h("span", { class: "av", "aria-hidden": "true" }, icon("plus")), h("span", { class: "grow" }, h("span", { text: "New trip" }))));
    if (trips.length) list.append(group("Trips", ...trips));
  } else if (menu.kind === "place") {
    const { codes, per } = viewCountries();
    pop.append(h("div", { class: "title", text: "Zoom to" }));
    if (codes.length > 8) {
      const find = h("input", { type: "search", placeholder: "Find a country", "aria-label": "Find a country", value: menu.q, autocomplete: "off",
        oninput: (ev) => { menu.q = ev.currentTarget.value; renderMenu(); const i = pop.querySelector(".find input"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); } });
      pop.append(h("div", { class: "find" }, find));
    }
    pop.append(list);
    const q = fold(menu.q || "");
    if (!q) list.append(mi({ role: "menuitemradio", "aria-checked": String(!state.country), "data-k": "world", onclick: pick(() => setCountry(null)) },
      h("span", { class: "av all", "aria-hidden": "true" }, icon("globe")), h("span", { class: "grow" }, h("span", { text: trip ? "Whole trip" : "World" })), chk()));
    const shown = codes.filter((c) => !q || fold(countryName(c)).includes(q));
    for (const c of shown)
      list.append(mi({ role: "menuitemradio", "aria-checked": String(state.country === c), "data-k": c, onclick: pick(() => setCountry(c)) },
        h("span", { class: "av all", "aria-hidden": "true", text: c }), h("span", { class: "grow" }, h("span", { text: countryName(c) })), h("span", { class: "n", text: String(per[c] || 0) }), chk()));
    if (!shown.length) { list.remove(); pop.append(h("p", { class: "empty-note", role: "status", text: "No country by that name here." })); }
  } else if (menu.kind === "acts") {
    pop.append(h("div", { class: "title", text: menu.title || "Actions" }), list);
    menu.items.forEach((it, i) => list.append(it.off ? h("div", { class: "mi off", role: "menuitem", "aria-disabled": "true" }, h("span", { class: "grow" }, h("span", { text: it.label }), it.sub ? h("small", { text: it.sub }) : null)) : mi({ role: it.checked != null ? "menuitemradio" : "menuitem", "aria-checked": it.checked != null ? String(it.checked) : null, "data-k": "a" + i, class: "mi" + (it.danger ? " danger" : ""),
      href: it.href || null, onclick: () => { if (it.href) { setTimeout(closeMenu, 0); return; } /* a link must still be there to be followed */ closeMenu(); Promise.resolve().then(it.run).catch((e) => toast(e && e.code === "plain" ? e.message : "That didn't work. Try again.")); } },
      it.icon ? h("span", { class: "av all", "aria-hidden": "true" }, icon(it.icon)) : null, h("span", { class: "grow" }, h("span", { text: it.label }), it.sub ? h("small", { text: it.sub }) : null), it.checked != null ? chk() : null)));
  } else if (menu.kind === "filter") {
    const cats = state.filt.cats, { list: catList, count } = viewCategories();
    pop.append(h("div", { class: "title", text: "Show categories" }), h("div", { class: "grp", text: cats.size ? `Only ${cats.size} of ${catList.length} shown` : "All shown · tick to narrow" }));
    const toggle = (c) => { cats.has(c) ? cats.delete(c) : cats.add(c); renderChips(); renderPins(); renderTop(); if (state.panel === "list") renderList(); };
    for (const c of catList) {
      const box = h("span", { class: "box", "aria-hidden": "true" }, icon("check"));
      list.append(mi({ role: "menuitemcheckbox", "aria-checked": String(cats.has(c)), "data-k": c, class: `mi cat-${c}`, onclick: () => toggle(c) },
        box, catSw(c), h("span", { class: "grow" }, h("span", { text: CAT_LABEL[c] })), h("span", { class: "n", text: String(count[c] || 0) })));
    }
    if (catList.length) pop.append(list); else pop.append(h("p", { class: "empty-note", text: "No places to filter yet." }));
    pop.append(h("div", { class: "foot" },
      h("button", { class: "btn ghost small", type: "button", "data-k": "clear", disabled: !cats.size, onclick: () => { cats.clear(); renderChips(); renderPins(); renderTop(); if (state.panel === "list") renderList(); } }, "Clear"),
      h("button", { class: "btn primary small", type: "button", "data-k": "done", onclick: () => closeMenu() }, "Done")));
  }
  if (keep) { const el = pop.querySelector(`[data-k="${CSS.escape(keep)}"]`); if (el) el.focus({ preventScroll: true }); }
}
