/** What the travellers like: pace, driving, money. */
import { CATS } from "../base/constants.js";
import { PHASES } from "./model.js";
import { clone } from "./store.js";
import { patchTrip } from "./sync.js";
import { tripPlaces } from "./day-brief.js";
import { hasPt } from "./route-draft.js";

// ---------- Preferences (no Claude) ----------
// How the travellers like their days. Defaults follow the pace and driving table, fitted to the transport (driving limits only
// when they drive); the form shows them prefilled and saves them all at once. Minutes in storage, hours on screen.
export const DRIVES = (tr) => tr !== "public";
export const CURRENCY = { NZ: "NZD", AU: "AUD", US: "USD", CA: "CAD", GB: "GBP", JP: "JPY", VN: "VND", TH: "THB", ID: "IDR", MY: "MYR", SG: "SGD", PH: "PHP", KH: "KHR", LA: "LAK",
  CN: "CNY", KR: "KRW", IN: "INR", LK: "LKR", NP: "NPR", ZA: "ZAR", MX: "MXN", BR: "BRL", AR: "ARS", CL: "CLP", PE: "PEN", CO: "COP", CR: "CRC", IS: "ISK", NO: "NOK", SE: "SEK",
  DK: "DKK", CH: "CHF", PL: "PLN", CZ: "CZK", HU: "HUF", TR: "TRY", MA: "MAD", EG: "EGP", AE: "AED", IL: "ILS", JO: "JOD", TZ: "TZS", KE: "KES" };
const EURO = "AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK".split(" ");
export const currencyOf = (cc) => (cc = String(cc || "").toUpperCase(), CURRENCY[cc] || (EURO.includes(cc) ? "EUR" : null));
export const PACE_KEYS = ["relaxed", "medium", "packed"];
export const PACE_FEEL = { relaxed: "one main thing + one small thing, long breaks", medium: "a hike or tour + one or two stops", packed: "from early to late, little slack" };
function prefDefaults(t) {
  const d = { pace: "medium", wake: "07:30", early_ok_every_days: 4, travel_max_min: 300, long_days_per_week: 1, rest_every_days: 6,
    sleep: t.transport === "campervan" ? "campsites" : null, budget_pp: null, currency: currencyOf((t.countries || [])[0]), skip_categories: [] };
  if (DRIVES(t.transport)) Object.assign(d, { drive_normal_min: 180, drive_max_min: 300 });
  return d;
}
// The form's starting values: what was saved, else the defaults.
export const prefsShown = (t) => ({ ...prefDefaults(t), ...Object.fromEntries(Object.entries(t.prefs || {}).filter(([, v]) => v != null)) });
// Check and save. p uses the stored keys (minutes, days); null or "" = not set. Keys the form doesn't know are kept.
// One trip write; the phase moves past prefs (to the wishlist while places are open, else the route).
export async function savePrefs(plan, p) {
  const t = plan.trip, out = {}, bad = (m) => { throw { code: "plain", message: m }; };
  const int = (k, lo, hi, label) => {
    const v = p[k];
    if (v == null || v === "") { out[k] = null; return; }
    const x = Math.round(Number(v));
    if (!Number.isFinite(Number(v)) || x < lo || x > hi) bad(`${label}: between ${lo} and ${hi}.`);
    out[k] = x;
  };
  out.pace = PACE_KEYS.includes(p.pace) ? p.pace : bad("Pick a pace: relaxed, medium or packed.");
  if (p.wake && !/^([01]\d|2[0-3]):[0-5]\d$/.test(p.wake)) bad("Wake-up needs the form HH:MM.");
  out.wake = p.wake || null;
  int("travel_max_min", 30, 900, "Max travel per day (minutes)");
  int("drive_normal_min", 30, 900, "Normal driving per day (minutes)");
  int("drive_max_min", 30, 900, "Long-day driving (minutes)");
  if (out.drive_normal_min && out.drive_max_min && out.drive_max_min < out.drive_normal_min) bad("A long driving day can't be shorter than a normal one.");
  int("long_days_per_week", 0, 7, "Long days per week");
  int("rest_every_days", 2, 30, "Rest day every … days");
  int("early_ok_every_days", 1, 30, "Early start every … days");
  int("budget_pp", 0, 10000000, "Budget per person");
  const cur = String(p.currency || "").trim().toUpperCase();
  if (cur && !/^[A-Z]{3}$/.test(cur)) bad("Currency: a three-letter code like NZD or EUR.");
  out.currency = cur || null;
  out.sleep = String(p.sleep || "").trim().slice(0, 80) || null;
  out.notes = String(p.notes || "").trim().slice(0, 400) || null;
  out.skip_categories = [...new Set((Array.isArray(p.skip_categories) ? p.skip_categories : []).filter((c) => CATS.includes(c)))];
  const open = tripPlaces(plan).some((x) => hasPt(x.p) && !x.verdict);
  const body = await patchTrip(t.id, (b) => {
    const pr = { ...(b.prefs && typeof b.prefs === "object" ? b.prefs : {}) };
    for (const [k, v] of Object.entries(out)) if (v == null || (Array.isArray(v) && !v.length)) delete pr[k]; else pr[k] = v;
    b.prefs = pr;
    if (PHASES.indexOf(b.phase) <= PHASES.indexOf("prefs")) b.phase = open ? "wishlist" : "route";
  });
  plan.trip.prefs = clone(body.prefs); plan.trip.phase = PHASES.includes(body.phase) ? body.phase : plan.trip.phase; plan.trip.plan_rev = body.rev;
  return plan.trip.prefs;
}

