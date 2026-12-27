/** The order of a day: what they do, and the travel in between. */
import { toMin } from "../daycheck.js";
import { stopById } from "./day.js";
import { startOfDay } from "./day-brief.js";
import { samePlaceName } from "./place-names.js";

// One timeline for the day: items in their order, travel legs between them.
// A leg with a departure time goes in by time. A leg without one goes after the item it leaves from, else before
// the item it goes to (not for tonight's stop: a dinner there is not where the drive ends), else right after the previous leg, else at the start (leaving last night's stop) or the end
// (arriving at tonight's stop). Its time is then estimated from its neighbours: [{item} | {leg, start, est}].
export function dayTimeline(plan, v) {
  const out = v.items.map((item) => ({ item }));
  const itemAt = (l, key) => out.findIndex((e) => e.item && (samePlaceName(e.item.title, l[key]) || samePlaceName(e.item.place_name, l[key])));
  const from = startOfDay(plan, v.day_no);
  const fromName = from ? from.place_name || from.name : null, toName = (stopById(plan, v.stop_id) || {}).place_name;
  const start = (e) => (e.item ? toMin(e.item.start_time) : e.start);
  const timed = v.travel.filter((l) => toMin(l.depart) != null), loose = v.travel.filter((l) => toMin(l.depart) == null);
  for (const leg of timed) {
    const t = toMin(leg.depart), at = out.findIndex((e) => start(e) != null && start(e) > t);
    out.splice(at < 0 ? out.length : at, 0, { leg, start: t, est: false });
  }
  let last = -1;
  for (const leg of v.travel) {
    if (!loose.includes(leg)) { last = out.findIndex((e) => e.leg === leg); continue; }
    let at = itemAt(leg, "from");
    const goal = itemAt(leg, "to");
    if (at > goal && goal >= 0 && samePlaceName(leg.from, fromName)) at = -1; // from last night's "Hahei", not from "Lunch in Hahei" later on
    if (at >= 0) at++;
    else if (samePlaceName(leg.to, toName) || (at = itemAt(leg, "to")) < 0) at = last >= 0 ? last + 1 : samePlaceName(leg.from, fromName) ? 0 : samePlaceName(leg.to, toName) ? out.length : 0;
    out.splice(at, 0, { leg, start: null, est: true });
    last = at;
  }
  // Estimate untimed legs: right after what comes before (its end), else so it arrives when what follows starts.
  for (let i = 0; i < out.length; i++) {
    const e = out[i]; if (!e.leg || !e.est) continue;
    const p = out[i - 1], n = out.slice(i + 1).find((x) => start(x) != null);
    const pEnd = p && start(p) != null ? start(p) + ((p.item ? p.item.minutes : p.leg.minutes) || 0) : null;
    e.start = pEnd != null ? pEnd : n ? start(n) - e.leg.minutes : null;
  }
  return out;
}
export const LEG_VERB = { drive: "Drive", transit: "Public transport", bike: "Bike", walk: "Walk", flight: "Fly", ferry: "Ferry", taxi: "Taxi" };
