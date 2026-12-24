/** Storage in memory with the same calls as the real one, for sample data and tests. */
import { MOCK } from "../base/constants.js";
import { uuid4 } from "../base/dates-ids.js";
import { normTrip } from "../base/rows.js";
import { normPlan, emptyPlan } from "./model.js";
import { clone, planToDocs, dayPath } from "./store.js";

// ---------- In-memory store (sample data and tests): the same calls as the artifact's db ----------
function memDb() {
  const docs = new Map(), subs = new Set();
  const snapOf = (path) => { const v = docs.get(path); return { id: path.split("/").pop(), exists: v !== undefined, data: () => clone(v) ?? undefined, metadata: { fromCache: false, hasPendingWrites: false } }; };
  const inColl = (coll, path) => path.startsWith(coll + "/") && !path.slice(coll.length + 1).includes("/");
  const qsnap = (coll) => { const list = [...docs.keys()].filter((p) => inColl(coll, p)).sort().map(snapOf); return { docs: list, size: list.length, empty: !list.length, docChanges: () => [], metadata: { fromCache: false, hasPendingWrites: false } }; };
  const tell = (path) => { for (const s of subs) if (s.doc ? s.path === path : inColl(s.path, path)) setTimeout(() => subs.has(s) && s.next(s.doc ? snapOf(s.path) : qsnap(s.path)), 0); };
  const watch = (s) => { subs.add(s); setTimeout(() => subs.has(s) && s.next(s.doc ? snapOf(s.path) : qsnap(s.path)), 0); return () => subs.delete(s); };
  const doc = (path) => ({ id: path.split("/").pop(), path,
    get: async () => snapOf(path),
    set: async (v) => { docs.set(path, clone(v)); tell(path); },
    update: async (v) => { if (!docs.has(path)) throw { code: "invalid_argument", message: "no such document" }; docs.set(path, { ...docs.get(path), ...clone(v) }); tell(path); },
    delete: async () => { docs.delete(path); tell(path); },
    onSnapshot: (next) => watch({ doc: true, path, next }),
    collection: (sub) => collection(path + "/" + sub) });
  const collection = (path) => ({ path, doc: (id) => doc(path + "/" + (id || uuid4())), get: async () => qsnap(path), onSnapshot: (next) => watch({ doc: false, path, next }) });
  return { doc, collection, mock: true, dump: () => [...docs] };
}
export function mockDb() {
  const db = memDb(), plans = (MOCK && MOCK.plans) || {};
  for (const raw of (MOCK && MOCK.trips) || []) {
    const meta = normTrip(raw), docs = planToDocs(meta, normPlan(clone(plans[meta.id] || null)) || emptyPlan(meta));
    db.doc("trips/" + meta.id).set(docs.trip);
    for (const d of docs.days) db.doc(dayPath(meta.id, d.day_no)).set(d);
  }
  return db;
}

