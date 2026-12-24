/** The rows for what the travellers like. */
import { CAT_LABEL, CATS } from "../base/constants.js";
import { clip } from "../base/values.js";
import { h } from "../base/elements.js";
import { state } from "../base/state.js";
import { aiName } from "../reels/ai-messages.js";
import { curPlan } from "../plan/model.js";
import { clone } from "../plan/store.js";
import { PACE_HOURS } from "../daycheck.js";
import { fmtDur, fmtMoney } from "../plan/day.js";
import { CURRENCY, currencyOf, DRIVES, prefsShown, PACE_FEEL, savePrefs, PACE_KEYS } from "../plan/prefs.js";
import { queueSave, saveLine } from "./autosave.js";
import { rowFold, frmField } from "./trip-form.js";

// Preferences as rows (in Trip details): how the travellers like their days. Prefilled (saved values, else defaults
// fitted to the transport); every change saves by itself. Claude plans within these.
const SLEEP_KINDS_PREF = ["hostels", "hotels", "guesthouses", "homestays", "campsites", "holiday parks", "Airbnbs", "huts"];
const PACE_SHORT = { relaxed: "Easy", medium: "Medium", packed: "Full" };
// Currencies for the drop-down: the trip country's first, then the rest A-Z.
function currencyChoices(t) {
  const all = [...new Set(Object.values(CURRENCY).concat(["EUR", "USD", "GBP"]))].sort();
  const own = (t.countries || []).map(currencyOf).filter(Boolean);
  return [...new Set(own.concat(["EUR"], all))];
}
export function renderPrefsRows(body, plan, ui = state.planUi || {}) {
  const t = plan.trip, drives = DRIVES(t.transport);
  if (!ui.prefs || ui.prefs.tripId !== t.id) ui.prefs = { tripId: t.id, v: clone(prefsShown(t)) };
  const v = ui.prefs.v, group = h("div", { class: "group" });
  const hrsTxt = (m) => (m == null ? "–" : fmtDur(m));
  const vals = {
    pace: () => `About ${PACE_HOURS[v.pace] || 6} h of plans a day · ${PACE_FEEL[v.pace] || ""}`,
    travel: () => drives && v.drive_normal_min ? `Up to ${hrsTxt(v.drive_normal_min)}${v.drive_max_min ? " · long day " + hrsTxt(v.drive_max_min) : ""}` : v.travel_max_min ? `Up to ${hrsTxt(v.travel_max_min)}` : "Not set",
    rhythm: () => [v.rest_every_days ? `easy day every ${v.rest_every_days}` : null, v.long_days_per_week != null ? `${v.long_days_per_week} long a week` : null, v.early_ok_every_days ? `early every ${v.early_ok_every_days}` : null].filter(Boolean).join(" · ") || "Not set",
    sleep: () => v.sleep || "Not set",
    budget: () => (v.budget_pp ? fmtMoney(v.budget_pp, v.currency) + " pp" : "Not set"),
    notes: () => (v.notes ? clip(v.notes, 60) : "Nothing yet"),
    skip: () => ((v.skip_categories || []).length ? v.skip_categories.map((c) => CAT_LABEL[c] || c).join(", ") : "Nothing"),
  };
  const refresh = () => { for (const [k, f] of Object.entries(vals)) { const el = group.querySelector(`[data-v="${k}"]`); if (el) el.textContent = f(); } };
  const save = () => { refresh(); queueSave("prefs", () => savePrefs(curPlan() || plan, { ...v, drive_normal_min: drives ? v.drive_normal_min : null, drive_max_min: drives ? v.drive_max_min : null })); };
  const bind = (el, k, conv) => { el.addEventListener("change", () => { v[k] = conv ? conv(el.value) : el.value; save(); }); return el; };
  const num = (k, extra) => bind(h("input", { type: "number", inputmode: "decimal", value: v[k] == null ? "" : String(v[k]), ...extra }), k, (x) => (x === "" ? null : Number(x)));
  const hrs = (k) => bind(h("input", { type: "number", inputmode: "decimal", min: "0.5", max: "15", step: "0.5", value: v[k] == null ? "" : String(Math.round((v[k] / 60) * 4) / 4) }), k, (x) => (x === "" ? null : Math.round(Number(x) * 60)));
  const pace = h("div", { class: "mini", role: "group", "aria-label": "Pace" }, PACE_KEYS.map((k) => h("button", { type: "button", "aria-pressed": String(v.pace === k),
    onclick: (ev) => { v.pace = k; for (const b of pace.children) b.setAttribute("aria-pressed", String(b === ev.currentTarget)); save(); } }, PACE_SHORT[k])));
  const wake = bind(h("input", { type: "time", value: v.wake || "", "aria-label": "Up from" }), "wake", (x) => x || null);
  const had = new Set(String(v.sleep || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));
  const extra = [...had].filter((x) => !SLEEP_KINDS_PREF.some((k) => k.toLowerCase() === x));
  const sleep = h("div", { class: "chips-row", role: "group", "aria-label": "Where you sleep" }, SLEEP_KINDS_PREF.map((k) => h("button", { type: "button", class: "chip", "aria-pressed": String(had.has(k.toLowerCase())),
    onclick: (ev) => { const b = ev.currentTarget, on = b.getAttribute("aria-pressed") !== "true"; b.setAttribute("aria-pressed", String(on));
      const list = [...sleep.children].filter((x) => x.getAttribute("aria-pressed") === "true").map((x) => x.textContent).concat(extra); v.sleep = list.length ? list.join(", ").slice(0, 80) : null; save(); } }, k)));
  const cur = bind(h("select", { "aria-label": "Currency" }, h("option", { value: "", text: "Not set" }), currencyChoices(t).map((c) => h("option", { value: c, text: c, selected: (v.currency || "") === c || null }))), "currency");
  const skipSet = new Set(v.skip_categories || []);
  const skip = h("div", { class: "chips-row", role: "group", "aria-label": "Categories to skip" }, CATS.map((c) => h("button", { type: "button", class: "chip", "aria-pressed": String(skipSet.has(c)),
    onclick: (ev) => { skipSet.has(c) ? skipSet.delete(c) : skipSet.add(c); v.skip_categories = [...skipSet]; ev.currentTarget.setAttribute("aria-pressed", String(skipSet.has(c))); save(); } }, CAT_LABEL[c])));
  group.append(
    h("div", { class: "row-i wrap" }, h("div", { class: "k" }, h("b", { text: "Pace" }), h("small", { "data-v": "pace", text: vals.pace() })), pace),
    h("div", { class: "row-i" }, h("div", { class: "k" }, h("b", { text: "Up from" })), wake),
    rowFold(ui, "travel", drives ? "Driving a day" : "Travel a day", vals.travel(), h("div", { class: "frm-grid" }, frmField("Max travel (h)", hrs("travel_max_min")),
      drives ? frmField("Normal drive (h)", hrs("drive_normal_min")) : null, drives ? frmField("Long drive (h)", hrs("drive_max_min")) : null)),
    rowFold(ui, "rhythm", "Rhythm", vals.rhythm(), h("div", { class: "frm-grid one" },
      frmField(drives ? "Long drives a week" : "Long travel days a week", num("long_days_per_week", { min: "0", max: "7", step: "1" })),
      frmField("Easy day every … days", num("rest_every_days", { min: "2", max: "30", step: "1", placeholder: "none" })),
      frmField("Early start every … days", num("early_ok_every_days", { min: "1", max: "30", step: "1", placeholder: "never" }))), h("p", { class: "help", text: "Rough averages, not rules." })),
    rowFold(ui, "sleep", "Sleep", vals.sleep(), sleep),
    rowFold(ui, "budget", "Budget", vals.budget(), h("div", { class: "frm-grid" }, frmField("Per person", num("budget_pp", { min: "0", step: "1", placeholder: "not set" }), "tickets and tours"), frmField("Currency", cur))),
    rowFold(ui, "skip", "Skip", vals.skip(), skip),
    rowFold(ui, "notes", "Every day", vals.notes(), h("label", { class: "frm-field" }, h("span", { text: `What ${aiName()} should know for every day` }),
      bind(h("textarea", { rows: "3", maxlength: "400", placeholder: "Who travels, what you love or skip, food, a bad knee…", value: v.notes || "" }), "notes", (x) => x.trim() || null))));
  body.append(group, saveLine("prefs"));
}
