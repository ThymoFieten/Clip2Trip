/** What is wrong with a planned day: overlaps, too early, too much driving or too full. Copied into map.html by tools/build-page.mjs. */
export const DRIVE_MODES = new Set(["drive", "driving", "car", "campervan", "van", "rental"]);
export const PACE_HOURS = { relaxed: 4, medium: 6, packed: 9 };
export function toMin(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t ?? "").trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
export function fmtMin(m) {
  const h = Math.floor(m / 60) % 24;
  return `${String(h).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
export function checkDay(items, travel, prefs, label = "") {
  return dayFaults(items, travel, prefs, label).map((f) => f.text);
}
// Travel without a departure time, per item it has to fit before: a leg belongs to the item it goes to, else to the one
// after the item it leaves from (by name, else by point). Legs that fit no item are left out: nothing to compare with.
const plainText = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const sameName = (a, b) => { const x = plainText(a), y = plainText(b); return x.length >= 3 && y.length >= 3 && (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `)); };
const samePoint = (a, b) => !!a && !!b && a.lat != null && b.lat != null && Math.abs(a.lat - b.lat) < 0.004 && Math.abs(a.lng - b.lng) < 0.005;
// In the same town: near one end of a leg, seen against how long the leg is ("Lunch in Melk" for a ride from Grein to Melk Abbey).
const flatKm = (a, b) => Math.hypot((a.lat - b.lat) * 110.57, (a.lng - b.lng) * 111.32 * Math.cos((a.lat * Math.PI) / 180));
const point = (p) => !!p && p.lat != null && p.lng != null;
const inTown = (it, end, other) => point(it) && point(end) && point(other) && flatKm(it, end) <= Math.min(2, flatKm(end, other) / 5);
export function travelBefore(items, travel) {
  const need = new Map();
  const add = (i, min) => { if (min) need.set(i, (need.get(i) || 0) + min); };
  const named = (name, min) => items.findIndex((it, k) => k >= min && (sameName(it.title, name) || sameName(it.place_name, name)));
  const near = (pt, min) => items.findIndex((it, k) => k >= min && samePoint(it, pt));
  // The legs stand in the day's order: at = the item they have reached, since = the legs after it that reached no other.
  let at = -1, since = [], prev = null;
  for (const l of travel) {
    const min = toMin(l.depart) != null ? 0 : Number(l.minutes) || 0; // a timed leg only says where they are
    // The ride is on the day as an item of its own ("Ride Schlögen to Linz"): its time is in there.
    const self = sameName(l.from, l.to) ? -1 : items.findIndex((it, k) => k >= Math.max(0, at) && sameName(it.title, l.from) && sameName(it.title, l.to) && (Number(it.minutes) || 0) >= min / 2);
    if (self >= 0) { at = self; since = []; prev = l; continue; }
    const chained = at >= 0 && prev && plainText(prev.to) !== "" && plainText(prev.to) === plainText(l.from);
    prev = l;
    let from = chained ? at : named(l.from, Math.max(0, at));
    // "Bovec → Zipline" in the morning doesn't leave from "Lunch in Bovec": where it goes comes before that.
    if (from > at && named(l.to, at + 1) >= 0 && named(l.to, at + 1) < from) from = -1;
    const sure = from >= 0; // where it leaves is known: it goes to something later
    if (!sure) from = near(l.from_pt, Math.max(0, at));
    const after = (sure ? from : at) + 1;
    let i = named(l.to, after);
    if (i < 0 && at >= 0 && from === at && named(l.to, at) === at) {
      // Back where they were (the others are dropped off and picked up again): during that stop, when it fits in it.
      const trip = since.reduce((s, x) => s + x.min, min);
      if (since.length && trip <= (Number(items[at].minutes) || 0)) { for (const x of since) add(x.i, -x.min); since = []; continue; }
      if (!since.length && sameName(l.from, l.to)) { add(at, min); continue; } // the last bit to the same stop: from its car park
    }
    if (i < 0) i = near(l.to_pt, after);
    const found = i >= 0;
    // "Traismauer → Tulln" leaves after the last stop in Traismauer, not after the first.
    if (!found) { while (from >= 0 && from + 1 < items.length && inTown(items[from + 1], l.from_pt, l.to_pt)) from++; i = from < 0 ? -1 : from + 1; }
    if (i < 0 || i >= items.length) continue;
    const reached = i;
    // A stop at the same spot, or in the same town, just before it (a stroll at the tower, then the tower): the way there
    // comes before that one.
    const floor = Math.max(from, at);
    while (found && i - 1 > floor && ((from >= 0 && items[i].lat != null && samePoint(items[i - 1], items[i])) || inTown(items[i - 1], l.to_pt, l.from_pt))) i--;
    add(i, min);
    if (found) { at = reached; since = []; } else { at = Math.max(at, from); since.push({ i, min }); }
  }
  return need;
}
// The group splits up: "Zipline (Daan, Sem)" and "Noor: free time in Bovec" can be at the same time. Only when both titles
// name who goes and nobody is in both. people: the travellers' names.
const whoGoes = (title, people) => { const t = ` ${plainText(title)} `; return (people || []).filter((p) => plainText(p) !== "" && t.includes(` ${plainText(p)} `)); };
export function apart(a, b, people) {
  const x = whoGoes(a.title, people), y = whoGoes(b.title, people);
  return x.length > 0 && y.length > 0 && !x.some((p) => y.includes(p));
}
// What is wrong with a day. hard: it can't be done like this (Claude is asked to fix it); else it is worth a look.
// over: by how many minutes a hard one doesn't fit. prefs.travellers: who travels, by name (see apart).
export function dayFaults(items, travel, prefs, label = "") {
  const out = [], w = { push: (text, over = 0) => out.push({ text, hard: over > 0, ...(over > 0 ? { over } : {}) }) };
  const p = label ? `${label}: ` : "";
  const blocks = [
    ...items.map((it) => ({ title: it.title, start: toMin(it.start_time), minutes: it.minutes ?? 0 })),
    ...travel.map((l) => ({ title: `${l.mode} ${l.from ?? ""} → ${l.to ?? ""}`.replace(/\s+/g, " ").trim(), leg: true, start: toMin(l.depart), minutes: Number(l.minutes) || 0 })),
  ];
  const timed = blocks.filter((x) => x.start != null).sort((a, b) => a.start - b.start);
  const wake = toMin(prefs.wake);
  if (wake != null && timed[0] && timed[0].start < wake) {
    w.push(`${p}starts at ${fmtMin(timed[0].start)}, before the wake-up time ${prefs.wake} (${timed[0].title})`);
  }
  for (let i = 0; i + 1 < timed.length; i++) {
    const a = timed[i], b = timed.slice(i + 1).find((x) => !apart(a, x, prefs.travellers));
    if (!b) continue;
    const end = a.start + a.minutes;
    if (end > b.start) w.push(`${p}"${a.title}" (until ${fmtMin(end)}) overlaps "${b.title}" (${fmtMin(b.start)})`, end - b.start);
  }
  // The way there has to fit between two timed items (5 minutes of slack: times are round numbers).
  const need = travelBefore(items, travel), legs = timed.filter((x) => x.leg);
  let last = null, way = 0;
  items.forEach((it, i) => {
    way += need.get(i) || 0;
    const start = toMin(it.start_time);
    if (start == null) return;
    if (last && start >= last.end) {
      const free = start - last.end - legs.filter((l) => l.start >= last.end && l.start < start).reduce((s, l) => s + l.minutes, 0);
      if (way > free + 5) w.push(`${p}${Math.max(0, free)} min between "${last.title}" and "${it.title}", but getting there takes ${way} min`, way - free);
    } else if (!last && wake != null && start >= wake && start - way < wake) {
      w.push(`${p}to be at "${it.title}" by ${fmtMin(start)} you leave at ${fmtMin((start - way + 1440) % 1440)}, before the wake-up time ${prefs.wake}`, wake - (start - way));
    }
    const end = start + (it.minutes ?? 0);
    // Two at the same time: the next one waits for whoever is back last.
    last = last && last.end > end && apart(last, it, prefs.travellers) ? last : { title: it.title, end }; way = 0;
  });
  const drive = travel.filter((l) => DRIVE_MODES.has(String(l.mode).toLowerCase())).reduce((s, l) => s + (Number(l.minutes) || 0), 0);
  if (prefs.drive_max_min && drive > prefs.drive_max_min) w.push(`${p}${drive} min driving, over the long-day max of ${prefs.drive_max_min}`, drive - prefs.drive_max_min);
  else if (prefs.drive_normal_min && drive > prefs.drive_normal_min) w.push(`${p}long driving day: ${drive} min (normal max ${prefs.drive_normal_min})`);
  const moving = travel.reduce((s, l) => s + (Number(l.minutes) || 0), 0);
  if (prefs.travel_max_min && moving > prefs.travel_max_min) w.push(`${p}${moving} min of travel, over the max of ${prefs.travel_max_min}`, moving - prefs.travel_max_min);
  const busy = items.filter((it) => !it.optional && (it.kind ?? "activity") === "activity").reduce((s, it) => s + (it.minutes ?? 0), 0);
  const cap = prefs.pace ? PACE_HOURS[prefs.pace] : undefined;
  if (cap && busy > cap * 60) w.push(`${p}${(busy / 60).toFixed(1)} h of activities, more than a ${prefs.pace} day (${cap} h)`);
  return out;
}
// A day that misses by a few minutes (20 minutes for a drive that takes 27) needs no new answer: what comes after starts a
// little later, on a round time. Gives the items with their new times when that solves every hard fault, else null. Never
// more than EASE_MIN later than planned, and what is booked, or sells out for a set time, stays where it is.
export const EASE_MIN = 15;
export function easeTimes(items, travel, prefs) {
  const hard = (list) => dayFaults(list, travel, prefs).some((f) => f.hard);
  if (!hard(items)) return null;
  const need = travelBefore(items, travel), wake = toMin(prefs.wake);
  const legs = travel.map((l) => ({ start: toMin(l.depart), minutes: Number(l.minutes) || 0 })).filter((l) => l.start != null);
  const out = [];
  let last = null, way = 0;
  for (const [i, it] of items.entries()) {
    way += need.get(i) || 0;
    const start = toMin(it.start_time);
    if (start == null) { out.push(it); continue; }
    const together = last && !apart(last, it, prefs.travellers);
    let from = together ? last.end + way + legs.filter((l) => l.start >= last.end && l.start < start).reduce((s, l) => s + l.minutes, 0)
      : !last && wake != null && start >= wake ? wake + way : start;
    // The same slack as in dayFaults; an overlap has none.
    if (together && start >= last.end && from - start <= 5) from = start;
    for (const l of legs) if (l.start <= start) from = Math.max(from, l.start + l.minutes);
    const at = from > start ? Math.ceil(from / 5) * 5 : start;
    if (at > start && (at - start > EASE_MIN || at >= 24 * 60 || it.booked || it.book_ahead)) return null;
    out.push(at > start ? { ...it, start_time: fmtMin(at) } : it);
    const end = at + (it.minutes ?? 0);
    last = last && last.end > end && !together ? last : { title: it.title, end }; way = 0;
  }
  return hard(out) ? null : out;
}
