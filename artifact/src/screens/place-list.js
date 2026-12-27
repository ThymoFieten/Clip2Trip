/** The list of places and the search. */
import { CATS, CAT_LABEL } from "../base/constants.js";
import { $ } from "../base/browser.js";
import { clip } from "../base/values.js";
import { countryName } from "../base/countries.js";
import { h, catSw } from "../base/elements.js";
import { state, curTrip, isHint, userById } from "../base/state.js";
import { leadOf, loadList, viewGroups, nameToCheck } from "../store/merged-places.js";
import { fold } from "../geomatch.js";
import { visiblePins } from "../map/view.js";
import { openCard, isApprox } from "./place-card.js";

// The places on the map as a list: the keyboard and screen-reader way to every pin, and easier than tapping a crowd.
// With a search (state.q) it lists the matches in every country of the view, best first.
export function listPins() {
  const q = fold(state.q || ""), pins = visiblePins();
  if (!q) return pins.filter((p) => !state.country || p.country === state.country)
    .sort((a, b) => (a.country || "").localeCompare(b.country || "") || CATS.indexOf(a.category) - CATS.indexOf(b.category) || a.place_name.localeCompare(b.place_name));
  const score = (p) => { const n = fold(p.place_name); return n.startsWith(q) ? 0 : n.includes(q) ? 1 : fold([p.region, countryName(p.country), CAT_LABEL[p.category]].join(" ")).includes(q) ? 2 : 9; };
  const seen = new Set(), out = [];
  for (const p of pins) { const id = leadOf(p.id); if (seen.has(id)) continue; seen.add(id); const s = score(p); if (s < 9) out.push([s, p]); }
  return out.sort((a, b) => a[0] - b[0] || a[1].place_name.localeCompare(b[1].place_name)).map((x) => x[1]);
}
// A search inside one person's list or a trip also finds the places that are only in other lists (they open there).
const searchScore = (p, q) => { const n = fold(p.place_name); return n.startsWith(q) ? 0 : n.includes(q) ? 1 : fold([p.region, countryName(p.country), CAT_LABEL[p.category]].join(" ")).includes(q) ? 2 : 9; };
export function otherMatches() {
  const q = fold(state.q || "");
  if (!q || (!curTrip() && !state.person)) return [];
  const here = new Set(visiblePins().map((p) => fold(p.place_name)));
  const out = [];
  for (const [id] of loadList(null)) {
    const p = state.pins.find((x) => x.id === id);
    if (!p || isHint(p) || here.has(fold(p.place_name)) || (state.filt.cats.size && !state.filt.cats.has(p.category))) continue;
    const s = searchScore(p, q); if (s < 9) out.push([s, p]);
  }
  return out.sort((a, b) => a[0] - b[0] || a[1].place_name.localeCompare(b[1].place_name)).slice(0, 20).map((x) => x[1]);
}
export function renderList() {
  const body = $("panelBody"); body.replaceChildren();
  const q = state.q || "", pins = listPins();
  $("panelEyebrow").textContent = q ? "Search" : "Places";
  const where = state.country ? countryName(state.country) : "All countries";
  body.append(h("h2", { text: q ? `“${clip(q, 40)}”` : where }),
    h("p", { class: "meta" }, h("span", { text: `${pins.length} ${pins.length === 1 ? "place" : "places"}` }), state.filt.cats.size ? h("span", { class: "tag accent", text: `${state.filt.cats.size} ${state.filt.cats.size === 1 ? "category" : "categories"}` }) : null));
  const others = otherMatches();
  if (!pins.length) body.append(h("p", { class: "help", text: q ? (others.length ? "Nothing here by that name." : "Nothing matches. Try another name or town.") : "No places with this filter." }));
  let box = null;
  if (others.length) {
    const ol = h("ul", { class: "plist" });
    for (const p of others) {
      const u = userById(p.user_id);
      ol.append(h("li", {}, h("button", { class: `cat-${p.category}`, type: "button", onclick: () => openCard(p.id, true) },
        catSw(p.category), h("b", { text: p.place_name }),
        h("small", { text: [u ? u.name + "'s list" : null, p.region || countryName(p.country)].filter(Boolean).join(" · ") }))));
    }
    box = h("div", { class: "others" }, h("h3", { text: `In other lists · ${others.length}` }), ol);
  }
  if (!pins.length) { if (box) body.append(box); return; }
  let cc;
  const view = viewGroups(), reelsOf = (id) => (view.get(id) || { pinIds: [] }).pinIds.length;
  const list = h("ul", { class: "plist" });
  for (const p of pins) {
    if (!q && !state.country && p.country !== cc) { cc = p.country; list.append(h("li", {}, h("h3", { text: cc ? countryName(cc) : "No country" }))); }
    list.append(h("li", {}, h("button", { class: `cat-${p.category}`, type: "button", onclick: () => openCard(p.id, true) },
      catSw(p.category), h("b", { text: p.place_name }),
      h("small", { text: [CAT_LABEL[p.category], p.region || (q ? countryName(p.country) : null), reelsOf(p.id) > 1 ? `${reelsOf(p.id)} reels` : null, isHint(p) ? "unconfirmed" : isApprox(p) ? "approximate" : nameToCheck(p.id) ? "check the name" : null].filter(Boolean).join(" · ") }))));
  }
  body.append(list);
  if (box) body.append(box);
}
