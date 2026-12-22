import { randomUUID } from 'node:crypto';
import type { Store } from '../../lib/local/store.js';

// Test trips for the Plan tab, built in memory with the calls the retired chat tools had (saveTrip / saveStops /
// saveWish / saveDay; same defaults). seededPage (map-page.ts) writes them into the page's storage through the page's
// own planToDocs, in the shape a plan has there. Only people (users) come from the local store.
type Row = Record<string, any>;
export interface FixtureTrip { meta: Row; trip: Row; stops: Row[]; wish: Record<string, string>; days: Row[] }
const trips = new WeakMap<Store, Map<string, FixtureTrip>>();
export const fixtureTrips = (s: Store): FixtureTrip[] => [...(trips.get(s)?.values() ?? [])];

function get(s: Store, id: string): FixtureTrip {
  const t = trips.get(s)?.get(id);
  if (!t) throw new Error(`no trip ${id}`);
  return t;
}

/** A saved place (a placed reel with one pin) in the local store, as the page has it; `more`: other pin columns. */
export async function addPlace(s: Store, userId: string, place_name: string, lat: number, lng: number, more: Row = {}): Promise<any> {
  const [reel] = await s.execute(`insert into reels (mid, user_id, status) values ('${randomUUID()}', '${userId}', 'placed') returning id`);
  const row: Row = { reel_id: reel!.id, place_name, lat, lng, country: 'NZ', category: 'beach', ...more }, cols = Object.keys(row);
  const r = await s.db.query<Row>(`insert into pins (${cols.join(', ')}) values (${cols.map((_, i) => '$' + (i + 1)).join(', ')}) returning *`, Object.values(row));
  return { ...r.rows[0], user_id: userId };
}

export async function saveTrip(s: Store, inp: Row): Promise<Row> {
  let map = trips.get(s);
  if (!map) trips.set(s, (map = new Map()));
  let members: string[] | null = null;
  if (inp.members) {
    const users = await s.query('select id, name from users');
    members = (inp.members as string[]).map((m) => {
      const u = users.find((x) => x.id === m) ?? users.find((x) => String(x.name).toLowerCase() === m.toLowerCase());
      if (!u) throw new Error(`no person ${m}`);
      return u.id as string;
    });
  }
  const countries = inp.countries?.map((c: string) => c.toUpperCase());
  let t: FixtureTrip;
  if (!inp.trip_id) {
    const id = randomUUID();
    t = {
      meta: { id, name: inp.name, country: countries[0], countries, owner_id: members![0], created_at: new Date().toISOString(), members, excluded: [] },
      trip: { id, name: inp.name, countries, start_date: null, end_date: null, start_place: null, end_place: null, transport: null, prefs: {}, phase: 'frame' },
      stops: [], wish: {}, days: [],
    };
    map.set(id, t);
  } else t = get(s, inp.trip_id);
  for (const k of ['start_date', 'end_date', 'start_place', 'end_place', 'transport', 'phase']) if (inp[k] !== undefined) t.trip[k] = inp[k];
  if (inp.prefs) t.trip.prefs = { ...t.trip.prefs, ...inp.prefs };
  if (members) t.meta.members = members;
  return { ...t.trip };
}

export async function saveWish(s: Store, tripId: string, list: { pin_id: string; verdict: string | null }[]): Promise<Row> {
  const t = get(s, tripId);
  for (const w of list) {
    if (w.verdict == null) delete t.wish[w.pin_id];
    else t.wish[w.pin_id] = w.verdict;
  }
  return { ...t.wish };
}

export async function saveStops(s: Store, tripId: string, stops: Row[]): Promise<Row> {
  const t = get(s, tripId);
  t.stops = stops.map((x, i) => ({
    id: x.id ?? randomUUID(), seq: i + 1, place_name: x.place_name, lat: x.lat ?? null, lng: x.lng ?? null, country: x.country?.toUpperCase() ?? null,
    nights: x.nights ?? 1, sleep: x.sleep ?? null, sleep_kind: x.sleep_kind ?? null, arrive_by: x.arrive_by ?? null, note: x.note ?? null,
  }));
  return { stops: t.stops.map(({ id, seq, place_name, nights }) => ({ id, seq, place_name, nights })) };
}

export async function saveDay(s: Store, d: Row): Promise<Row> {
  const t = get(s, d.trip_id);
  const start = t.trip.start_date as string | null;
  const date = d.date ?? (start ? new Date(Date.parse(start) + (d.day_no - 1) * 86_400_000).toISOString().slice(0, 10) : null);
  const variants = d.branches
    ? d.branches.map((b: Row) => ({ branch: b.branch, branch_label: b.label, stop_id: b.stop_id ?? d.stop_id ?? null, travel: b.travel ?? [], tips: b.tips ?? null, items: b.items }))
    : [{ branch: null, branch_label: null, stop_id: d.stop_id ?? null, travel: d.travel ?? [], tips: d.tips ?? null, items: d.items ?? [] }];
  t.days = t.days.filter((x) => x.day_no !== d.day_no);
  for (const v of variants) {
    t.days.push({
      id: randomUUID(), day_no: d.day_no, date, status: d.status ?? 'draft', ...v,
      items: v.items.map((it: Row, i: number) => ({ id: randomUUID(), seq: i + 1, kind: 'activity', source: it.pin_id ? 'reel' : 'claude', ...it })),
    });
  }
  return { day_no: d.day_no, date };
}
