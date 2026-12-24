/** What is booked, and which phase a trip is in. */
import { PHASES } from "./model.js";
import { writeDay, patchTrip } from "./sync.js";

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

