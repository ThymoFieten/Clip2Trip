/** What is booked, and which phase a trip is in. */
import { PHASES } from "./model.js";
import { planDays } from "./day.js";
import { writeDay, patchTrip } from "./sync.js";

// Everything with a price or "book ahead": items and scheduled travel, per day and option.
export function bookingRows(plan) {
  const out = [];
  for (const day of planDays(plan)) for (const v of day.variants) {
    const tag = day.variants.length > 1 ? ` (option ${v.branch})` : "";
    v.items.forEach((it, i) => { if (it.book_ahead || it.cost != null) out.push({ day: day.day_no, date: day.date, title: it.title + tag, cost: it.cost, currency: it.currency, book: it.book_ahead, note: it.book_note, branch: v.branch,
      kind: "item", i, raw: it.title, booked: it.booked === true, prio: 2 }); });
    v.travel.forEach((l, i) => { if (l.book_ahead || l.cost != null) out.push({ day: day.day_no, date: day.date, title: `${l.line || l.mode}: ${l.from || "?"} → ${l.to || "?"}${l.depart ? " " + l.depart : ""}` + tag, cost: l.cost, currency: l.currency, book: l.book_ahead, note: l.book_note, branch: v.branch,
      kind: "leg", i, booked: l.booked === true, prio: String(l.mode).toLowerCase() === "flight" ? 0 : 1 }); });
  }
  return out;
}
// Per-person totals by currency. A fork counts its dearer option (which one happens is decided on the day).
export function costTotals(rows, defCur) {
  const perDay = new Map(); // day -> branch -> {cur: sum}
  for (const r of rows) {
    if (r.cost == null) continue;
    const cur = (r.currency || defCur || "").toUpperCase();
    const m = perDay.get(r.day) || new Map(), b = m.get(r.branch || "") || {};
    b[cur] = (b[cur] || 0) + r.cost; m.set(r.branch || "", b); perDay.set(r.day, m);
  }
  const tot = {};
  for (const m of perDay.values()) {
    const shared = m.get("") || {}, opts = [...m.entries()].filter(([k]) => k).map(([, b]) => b);
    for (const c of new Set([...m.values()].flatMap((b) => Object.keys(b)))) tot[c] = (tot[c] || 0) + (shared[c] || 0) + (opts.length ? Math.max(...opts.map((b) => b[c] || 0)) : 0);
  }
  return tot;
}
// Book-ahead rows in the order to book them: open ones first (flights, then other scheduled transport, then tickets
// and tours; each by day), booked ones after.
export const bookOrder = (rows) => rows.filter((r) => r.book).sort((a, b) => a.booked - b.booked || a.prio - b.prio || a.day - b.day);

// ---------- Bookings checklist ----------
// Tick off what's booked: `booked` on the item or leg in its day doc (one day write; the plan itself
// doesn't change). row = one of bookingRows.
export async function setBooked(plan, row, on) {
  await writeDay(plan, row.day, (copies) => {
    const v = copies.find((c) => (c.branch || null) === (row.branch || null));
    const list = v ? (row.kind === "leg" ? v.travel : v.items) : null, x = list && list[row.i];
    if (!x || (row.kind === "item" && x.title !== row.raw)) throw { code: "plain", message: "That day changed meanwhile. Showing the latest plan." };
    if (on) x.booked = true; else delete x.booked;
  });
}
// The trip's phase by hand (bookings → done, and back).
export async function setPhase(plan, phase) {
  if (!PHASES.includes(phase)) return;
  const body = await patchTrip(plan.trip.id, (b) => { b.phase = phase; });
  plan.trip.phase = body.phase; plan.trip.plan_rev = body.rev;
}

