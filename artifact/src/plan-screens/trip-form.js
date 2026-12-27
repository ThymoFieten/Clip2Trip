/** The rows for a trip's dates, start, end and transport. */
import { h } from "../base/elements.js";
import { state } from "../base/state.js";
import { curPlan } from "../plan/model.js";
import { tripNights } from "../plan/day.js";
import { saveFrame, TRANSPORTS } from "../plan/route-edit.js";
import { renderRoute } from "../plan/on-map.js";
import { fmtRange } from "./overview.js";
import { queueSave, saveLine } from "./autosave.js";
import { placeInput } from "./place-input.js";

// Dates, start, end and transport (the "frame") as Settings-style rows: in Trip details, and in the Plan while a new
// trip has none. Each row opens in place; changes save by themselves once the dates are whole (both or neither);
// places are looked up when their field is left (or picked from the suggestions).
export function rowFold(ui, key, label, value, ...kids) {
  return h("details", { open: ui.rowOpen === key || null, ontoggle: (ev) => { if (ev.currentTarget.open) ui.rowOpen = key; else if (ui.rowOpen === key) ui.rowOpen = null; } },
    // Noted at the tap itself: "toggle" comes a moment later, and a redraw in between would shut the row again.
    h("summary", { onclick: (ev) => { ui.rowOpen = ev.currentTarget.parentElement.open ? null : key; } }, h("span", { text: label }), h("small", { class: "v", "data-v": key, text: value })), h("div", { class: "inner" }, ...kids));
}
export const frmField = (label, el, hint) => h("label", { class: "frm" }, h("span", { text: label }), el, hint ? h("small", { text: hint }) : null);
export function renderFrameRows(body, plan, ui = state.planUi || {}) {
  const t = plan.trip, now = () => (curPlan() || plan).trip, nights = () => tripNights(now()); // now: the rows outlive a save
  const sd = h("input", { type: "date", value: t.start_date || "" }), ed = h("input", { type: "date", value: t.end_date || "", min: t.start_date || null });
  const sp = placeInput(plan, t.start_place, "e.g. the city you fly into"), ep = placeInput(plan, t.end_place, "e.g. where you fly home from");
  let transport = t.transport || "", start = sp.place(), end = ep.place(); // a place counts once its field is left or a suggestion is picked, not while typing
  const vals = {
    dates: () => (now().start_date ? fmtRange(now().start_date, now().end_date) + (nights() != null ? ` · ${nights()} night${nights() === 1 ? "" : "s"}` : "") : "Add"),
    start: () => (now().start_place || {}).name || "Add", end: () => (now().end_place || {}).name || "Add",
  };
  const group = h("div", { class: "group" });
  const refresh = () => { for (const [k, f] of Object.entries(vals)) { const el = group.querySelector(`[data-v="${k}"]`); if (el) el.textContent = f(); } };
  const save = () => {
    if (!!sd.value !== !!ed.value) return; // half a date range: wait for the other
    queueSave("frame", async () => { await saveFrame(curPlan() || plan, { start_date: sd.value, end_date: ed.value, start, end, transport }); refresh(); renderRoute(); }, 400);
  };
  // The last day's calendar opens at the first day: it can't be earlier, and an empty or earlier one moves to the next day.
  sd.addEventListener("change", () => {
    if (sd.value) { ed.min = sd.value; if (!ed.value || ed.value <= sd.value) ed.value = new Date(Date.parse(sd.value) + 86400000).toISOString().slice(0, 10); }
    else ed.removeAttribute("min");
    save();
  });
  ed.addEventListener("change", save);
  sp.input.addEventListener("change", () => { start = sp.place(); save(); });
  ep.input.addEventListener("change", () => { end = ep.place(); save(); });
  const seg = h("div", { class: "mini", role: "group", "aria-label": "Getting around" }, TRANSPORTS.map((k) => h("button", { type: "button", "aria-pressed": String(transport === k),
    onclick: (ev) => { transport = transport === k ? "" : k; for (const b of seg.children) b.setAttribute("aria-pressed", String(b === ev.currentTarget && !!transport)); save(); } }, TRANSPORT_SHORT[k] || k)));
  group.append(rowFold(ui, "dates", "Dates", vals.dates(), h("div", { class: "frm-grid" }, frmField("First day", sd), frmField("Last day", ed))),
    rowFold(ui, "start", "Start", vals.start(), sp.el), rowFold(ui, "end", "End", vals.end(), ep.el),
    h("div", { class: "row-i wrap" }, h("div", { class: "k" }, h("b", { text: "Getting around" })), seg));
  body.append(group, saveLine("frame"));
}
const TRANSPORT_SHORT = { campervan: "Campervan", car: "Car", public: "Public", mixed: "Mixed" };
