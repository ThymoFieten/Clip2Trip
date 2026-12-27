/** A trip's plan in the shape the page uses. */
import { str } from "../base/values.js";
import { curTrip, state } from "../base/state.js";
import { openPanel } from "../screens/panel.js";

// ---------- Trip plan (Plan tab) ----------
// Trips and plans live in the page's own storage (see "Plan storage" below), live on every device. This tab shows
// the plan; the planner works in it (wishlist, route, days, bookings).
export const PHASES = ["frame", "prefs", "wishlist", "route", "days", "bookings", "done"];

export const TRANSPORT_LABEL = { campervan: "Campervan", car: "Car", public: "Public transport", mixed: "Mixed transport" };
export function normPlan(j) {
  if (typeof j === "string") { try { j = JSON.parse(j); } catch { return null; } }
  if (!j || typeof j !== "object" || !j.trip || typeof j.trip !== "object") return null;
  const n = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const hhmm = (v) => (/^\d{1,2}:\d{2}/.test(String(v || "")) ? String(v).padStart(5, "0").slice(0, 5) : null);
  const ymd = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || "")) ? String(v).slice(0, 10) : null);
  const place = (p) => (p && typeof p === "object" ? { name: str(p.name) || "", lat: n(p.lat), lng: n(p.lng), country: str(p.country) } : null);
  const arr = (v) => { if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = []; } } return Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []; };
  const t = j.trip;
  const pt0 = (p) => (p && typeof p === "object" && n(p.lat) != null && n(p.lng) != null ? { lat: n(p.lat), lng: n(p.lng) } : null);
  const table = (l) => (["exact", "sample", "odd"].includes(l.timetable) ? { timetable: l.timetable } : {}); // what its time rests on (facts.js)
  const leg = (l) => (l && typeof l === "object" && n(l.minutes) != null ? { mode: str(l.mode) || "drive", minutes: Math.round(n(l.minutes)), km: n(l.km), est: l.est !== false, from_pt: pt0(l.from_pt), to_pt: pt0(l.to_pt), ...table(l) } : null);
  const trip = { id: str(t.id), name: str(t.name) || "Trip", countries: Array.isArray(t.countries) ? t.countries.map((c) => String(c).toUpperCase()) : [],
    start_date: ymd(t.start_date), end_date: ymd(t.end_date), start_place: place(t.start_place), end_place: place(t.end_place),
    transport: str(t.transport), prefs: t.prefs && typeof t.prefs === "object" ? t.prefs : {}, phase: PHASES.includes(t.phase) ? t.phase : "frame", plan_rev: n(t.plan_rev) || 0, end_leg: leg(t.end_leg),
    route_basis: t.route_basis && typeof t.route_basis === "object" ? { start: str(t.route_basis.start), end: str(t.route_basis.end) } : null };
  const stops = arr(j.stops).map((s) => ({ id: str(s.id), seq: n(s.seq) || 0, place_name: str(s.place_name) || "Stop", lat: n(s.lat), lng: n(s.lng), country: str(s.country),
    nights: n(s.nights) ?? 1, sleep: str(s.sleep), sleep_kind: str(s.sleep_kind), arrive_by: str(s.arrive_by), note: str(s.note), leg: leg(s.leg) })).sort((a, b) => a.seq - b.seq);
  const pt = (p) => (p && typeof p === "object" && n(p.lat) != null && n(p.lng) != null ? { lat: n(p.lat), lng: n(p.lng) } : null);
  const days = arr(j.days).map((d) => ({ id: str(d.id), day_no: n(d.day_no) || 0, date: ymd(d.date), stop_id: str(d.stop_id), branch: d.branch === "A" || d.branch === "B" ? d.branch : null,
    branch_label: str(d.branch_label), ...(d.travel_day === true ? { travel_day: true } : {}), tips: str(d.tips), rev: n(d.rev) || 0, recheck: str(d.recheck),
    travel: arr(d.travel).map((l) => ({ from: str(l.from), to: str(l.to), mode: str(l.mode) || "drive", minutes: n(l.minutes) || 0, km: n(l.km), depart: hhmm(l.depart), arrive: hhmm(l.arrive),
      line: str(l.line), cost: n(l.cost), currency: str(l.currency), book_ahead: l.book_ahead === true, book_note: str(l.book_note), booked: l.booked === true,
      est: l.est === true, from_pt: pt(l.from_pt), to_pt: pt(l.to_pt), ...table(l) })),
    items: arr(d.items).map((i) => ({ id: str(i.id), seq: n(i.seq) || 0, start_time: hhmm(i.start_time), minutes: n(i.minutes), kind: str(i.kind) || "activity", title: str(i.title) || "Untitled",
      pin_id: str(i.pin_id), source: ["reel", "claude", "manual"].includes(i.source) ? i.source : "claude", place_name: str(i.place_name), lat: n(i.lat), lng: n(i.lng),
      optional: i.optional === true, cost: n(i.cost), currency: str(i.currency), book_ahead: i.book_ahead === true, book_note: str(i.book_note), booked: i.booked === true,
      ...(i.approx === true ? { approx: true } : {}) })).sort((a, b) => a.seq - b.seq),
    ...(Array.isArray(d.asks) && d.asks.length ? { asks: d.asks.filter((a) => typeof a === "string").slice(-6).map((a) => a.slice(0, 300)) } : {}),
  })).filter((d) => d.day_no >= 1).sort((a, b) => a.day_no - b.day_no || String(a.branch || "").localeCompare(String(b.branch || "")));
  return { trip, stops, days };
}
export function emptyPlan(trip) {
  return { trip: { id: trip.id, name: trip.name, countries: trip.countries, start_date: null, end_date: null, start_place: null, end_place: null, transport: null, prefs: {}, phase: "frame", plan_rev: 0 }, stops: [], days: [], wish: {} };
}
export const curPlan = () => { const t = curTrip(); return t && state.plan && state.plan.trip.id === t.id ? state.plan : null; };
export function backToPlan() { openPanel("plan"); }

