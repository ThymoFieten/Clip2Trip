/** A text field that suggests places. */
import { SERVER } from "../base/constants.js";
import { clip } from "../base/values.js";
import { countryBox } from "../base/countries.js";
import { h } from "../base/elements.js";
import { state } from "../base/state.js";
import { coreWords, kmBetween } from "../geomatch.js";
import { tripPlaces } from "../plan/day-brief.js";
import { hasPt } from "../plan/route-draft.js";
import { samePlaceName } from "./timeline.js";
import { toolValue } from "../screens/update.js";

// A place field that suggests while typing, like a maps app: the trip's saved places first, then OpenStreetMap (at the
// computer: suggest_places, Photon). Arrow keys + Enter or a tap pick one; a picked place keeps its point, so saving
// needs no second lookup. Typed text that was never picked is looked up by name when saved (findPlace).
// Returns { el, input, place() }; place() = the picked {name, lat, lng, country}, or the typed text.
const SUGGEST_MS = 300, SUGGEST_MIN = 3;
export function placeInput(plan, had, placeholder) {
  const id = "plc" + Math.random().toString(36).slice(2, 8);
  const input = h("input", { type: "text", maxlength: "120", value: (had || {}).name || "", placeholder, autocomplete: "off", role: "combobox",
    "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": id });
  const ul = h("ul", { class: "suggest", id, role: "listbox", hidden: true });
  let picked = had && hasPt(had) ? { name: had.name, lat: had.lat, lng: had.lng, country: had.country || null } : null;
  let items = [], active = -1, timer = 0, seq = 0;
  const close = () => { ul.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
  const paint = (note) => {
    ul.replaceChildren(...items.map((c, i) => h("li", { role: "option", id: `${id}-${i}`, "aria-selected": String(i === active), class: i === active ? "on" : null,
      onmousedown: (ev) => { ev.preventDefault(); choose(i); } }, h("b", { text: c.name }), c.sub ? h("small", { text: c.sub }) : null)),
      ...(note ? [h("li", { class: "note", role: "presentation", text: note })] : []));
    ul.hidden = !items.length && !note; input.setAttribute("aria-expanded", String(!!items.length));
    if (active >= 0) input.setAttribute("aria-activedescendant", `${id}-${active}`); else input.removeAttribute("aria-activedescendant");
  };
  const choose = (i) => {
    const c = items[i]; if (!c) return;
    clearTimeout(timer); seq++; // an answer still on its way must not reopen the list
    picked = { name: c.name, lat: c.lat, lng: c.lng, country: c.country || null };
    input.value = c.name; close();
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const lookup = async () => {
    const q = input.value.trim(), my = ++seq;
    const saved = suggestSaved(plan, q);
    items = saved; active = -1; paint();
    if (q.length < SUGGEST_MIN) return;
    const osm = await suggestOsm(plan, q);
    if (my !== seq || document.activeElement !== input) return;
    const have = new Set(saved.map((c) => coreWords(c.name).join(" ")));
    items = saved.concat(osm.filter((c) => !have.has(coreWords(c.name).join(" ")) || !saved.some((x) => kmBetween(x.lat, x.lng, c.lat, c.lng) < 5))).slice(0, 8);
    paint(osmNote());
  };
  input.addEventListener("input", () => {
    if (picked && !samePlaceName(picked.name, input.value)) picked = null;
    clearTimeout(timer); timer = setTimeout(lookup, SUGGEST_MS);
  });
  input.addEventListener("focus", () => { if (input.value.trim().length >= SUGGEST_MIN && !picked) lookup(); });
  input.addEventListener("blur", () => setTimeout(close, 150));
  input.addEventListener("keydown", (ev) => {
    if (ul.hidden || !items.length) return;
    if (ev.key === "ArrowDown") { active = (active + 1) % items.length; paint(); ev.preventDefault(); }
    else if (ev.key === "ArrowUp") { active = (active - 1 + items.length) % items.length; paint(); ev.preventDefault(); }
    else if (ev.key === "Enter" && active >= 0) { choose(active); ev.preventDefault(); }
    else if (ev.key === "Escape") { close(); ev.preventDefault(); }
  });
  const el = h("span", { class: "suggest-wrap" }, input, ul);
  return { el, input, place: () => (picked && samePlaceName(picked.name, input.value) ? picked : input.value) };
}
// Saved trip places whose name holds every typed word (start of a word), at most 4.
function suggestSaved(plan, q) {
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const seen = new Set();
  return tripPlaces(plan).map((x) => x.p).filter((p) => p.place_name && hasPt(p)).filter((p) => {
    const ws = p.place_name.toLowerCase().split(/[\s,.'’()-]+/);
    return words.every((w) => ws.some((x) => x.startsWith(w)));
  }).filter((p) => !seen.has(p.place_name) && seen.add(p.place_name)).slice(0, 4)
    .map((p) => ({ name: p.place_name, lat: p.lat, lng: p.lng, country: p.country || null, sub: "Saved place" }));
}
// Why the list has no OpenStreetMap places, or null. Typed text is still looked up when saved (at the computer).
function osmNote() {
  if (state.mode === "sql" && state.mcp && !state.noSuggest) return Date.now() - (state.suggestFailed || 0) < 5000 ? "OpenStreetMap didn't answer just now. Keep typing, or type the town: it's looked up when saved." : null;
  if (state.mode === "sql") return "OpenStreetMap suggestions need the updated Clip2Trip server: quit Claude from the tray and reopen it. You can still type any town.";
  return "Other places need the computer (OpenStreetMap). Saved places only here.";
}
// OpenStreetMap suggestions through the computer; [] elsewhere or on an older server without suggest_places.
async function suggestOsm(plan, q) {
  if (state.mode !== "sql" || !state.mcp || state.noSuggest) return [];
  const cc = ((plan.trip.countries || [])[0] || "").toLowerCase(), box = countryBox(cc.toUpperCase());
  const near = box ? { lat: (box[1] + box[3]) / 2, lng: ((box[0] + box[2]) / 2 + 540) % 360 - 180 } : undefined;
  try {
    const list = toolValue(await state.mcp.callTool(SERVER, "suggest_places", { q: clip(q, 120), cc, ...(near ? { near } : {}), limit: 6 }, { cache: false }));
    return (Array.isArray(list) ? list : []).map((c) => ({ name: c.name, lat: Number(c.lat), lng: Number(c.lng), country: c.cc || null,
      sub: String(c.display || "").split(", ").slice(1).join(", ") })).filter((c) => c.name && hasPt(c));
  } catch (e) {
    // An older server (no such tool) or a tool the page may not call: stop asking and say so in the list (osmNote).
    // Anything else (a slow answer, Photon down) only shows a note this time.
    if (/unknown tool|not found|-32601|-32602|not allowed|not declared|not permitted/i.test(String(e && e.message))) state.noSuggest = true;
    else state.suggestFailed = Date.now();
    console.warn("Place suggestions aren't available", e);
    return [];
  }
}
