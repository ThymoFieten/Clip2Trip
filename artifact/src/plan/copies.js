/** Copies of the plans on the computer. */
import { UUID_RE } from "../base/constants.js";
import { state } from "../base/state.js";
import { call } from "../store/server.js";
import { canPlan, dbTry, needPlanner, changeDoc, dayPath, loadTripsFromDb, loadPlan } from "./store.js";
import { hashText } from "../phone/pin-copy.js";

// ---------- Plan copies ----------
// Trips live only in this page's storage, which is gone when the artifact is deleted. With every Update (the owner's
// own tap) the changed ones go along to the computer, which keeps one copy a day, the newest 5 per trip, and has them
// in its backups. Settings lists them and puts one back.
export const canKeepPlans = () => state.mode === "sql" && state.api >= 2 && canPlan() && !state.db.mock;
async function tripDocs(id) {
  const [t, days] = await Promise.all([dbTry(() => state.db.doc("trips/" + id).get()), dbTry(() => state.db.collection(`trips/${id}/days`).get())]);
  return { trip: t.exists ? t.data() : null, days: days.docs.map((d) => d.data()) };
}
const planStamp = ({ trip, days }) => hashText([trip.rev, trip.at, ...days.map((d) => [d.day_no, d.rev, d.at].join(":")).sort()].join(" "));
export async function changedPlans() {
  if (!canKeepPlans()) return [];
  const out = [];
  for (const { id, name } of state.trips) {
    const docs = await tripDocs(id); if (!docs.trip) continue;
    const stamp = planStamp(docs), kept = (state.planCopies || []).find((c) => c.id === id); // newest first
    if (!kept || kept.stamp !== stamp) out.push({ id, name, stamp, ...docs });
  }
  return out;
}
export async function restorePlan(key) {
  needPlanner();
  const { plan } = await call("load_map", { plan: key }, true), id = String(plan.id);
  if (!UUID_RE.test(id)) throw new Error("Bad copy");
  const there = await tripDocs(id), days = new Map(plan.days.map((d) => [Number(d.day_no), d]));
  const next = (now, body) => ({ ...body, rev: Math.max(Number(now && now.rev) || 0, Number(body.rev) || 0) + 1, at: Date.now() });
  for (const n of new Set([...days.keys(), ...there.days.map((d) => Number(d.day_no))])) await changeDoc(dayPath(id, n), (now) => (days.has(n) ? next(now, days.get(n)) : null));
  await changeDoc("trips/" + id, (now) => next(now, plan.trip)); // last: the trip shows up once its days are there
  await loadTripsFromDb(); await loadPlan();
}
// ---------- end plan copies ----------

