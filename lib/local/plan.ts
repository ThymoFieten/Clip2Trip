/**
 * Routed travel times for the map's planner (`travel_time` and `route_line` MCP tools, cached in route_cache).
 * Trips and their plans live in the map artifact's own storage; the day check is in artifact/src/daycheck.js.
 */
import { useOf, type UseStore } from './shared-store.js';
import type { Store } from './store.js';
import { politeFetch, type FetchLike } from './util.js';

type Row = Record<string, any>;

// ---- travel_time ----------------------------------------------------------------------------------

/** OSRM servers per profile: the OSRM demo for cars, the FOSSGIS servers for foot and bike. */
const OSRM: Record<'driving' | 'foot' | 'bike', string> = {
  driving: 'https://router.project-osrm.org/route/v1/driving/',
  foot: 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/',
  bike: 'https://routing.openstreetmap.de/routed-bike/route/v1/driving/',
};
const TRANSITOUS = 'https://api.transitous.org/api/v1/plan';
export const TRAVEL_MODES = ['drive', 'taxi', 'walk', 'bike', 'transit', 'flight'] as const;
type TravelMode = (typeof TRAVEL_MODES)[number];

interface Point { lat: number; lng: number; name?: string; country?: string }

/** Cache key of one routed leg: profile + 4 decimals (~10 m). */
export function legKey(a: Point, b: Point, profile: keyof typeof OSRM = 'driving'): string {
  const f = (p: Point) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
  return `${profile}:${f(a)};${f(b)}`;
}

function greatCircleKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/**
 * Rough flight estimate (no free schedule API): ~800 km/h cruise + 30 min for taxi/climb/descent, and door to door
 * 2 h 30 extra (to the airport, check-in/security, bags, from the airport), 3 h 30 for international flights.
 */
export function flightEstimate(a: Point, b: Point, international: boolean): Row {
  const km = greatCircleKm(a, b);
  const air = Math.round((km / 800) * 60 / 5) * 5 + 30;
  return { km: Math.round(km), air_minutes: air, door_to_door_minutes: air + (international ? 210 : 150) };
}

/** One leg from OSRM (no database: travelTime reads and fills route_cache around the calls). */
async function osrmLeg(a: Point, b: Point, profile: keyof typeof OSRM, fetchImpl: FetchLike): Promise<Row> {
  const res = await politeFetch(`${OSRM[profile]}${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`, fetchImpl);
  const json: any = res.ok ? await res.json() : null;
  const route = json?.code === 'Ok' ? json.routes?.[0] : null;
  if (!route) return { minutes: null, km: null, error: json?.message ?? json?.code ?? `HTTP ${res.status}` };
  return { minutes: Math.round(route.duration / 60), km: Math.round(route.distance / 100) / 10 };
}

/** Keep at most max points of a line, evenly spread, first and last always kept. */
export function thinLine(coords: [number, number][], max: number): [number, number][] {
  if (coords.length <= max) return coords;
  const out: [number, number][] = [];
  for (let i = 0; i < max; i++) out.push(coords[Math.round((i * (coords.length - 1)) / (max - 1))]);
  return out;
}

const lines = new Map<string, [number, number][]>(); // per server process; the map keeps its own copy too
/**
 * The road shape of each leg between consecutive points (OSRM car routing, simplified, at most 120 points a leg,
 * [lng, lat] rounded to ~10 m), for drawing the route on the map. A leg OSRM can't route comes back as null.
 */
export async function routeLine(points: Point[], fetchImpl: FetchLike = fetch): Promise<Row> {
  const out: ([number, number][] | null)[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], key = legKey(a, b);
    let line = lines.get(key) ?? null;
    if (!line) {
      try {
        const res = await politeFetch(`${OSRM.driving}${a.lng},${a.lat};${b.lng},${b.lat}?overview=simplified&geometries=geojson`, fetchImpl);
        const json: any = res.ok ? await res.json() : null;
        const coords = json?.code === 'Ok' ? json.routes?.[0]?.geometry?.coordinates : null;
        if (Array.isArray(coords) && coords.length >= 2) {
          line = thinLine(coords.map((c: number[]) => [Math.round(c[0] * 1e4) / 1e4, Math.round(c[1] * 1e4) / 1e4] as [number, number]), 120);
          lines.set(key, line);
        }
      } catch { line = null; }
    }
    out.push(line);
  }
  return { lines: out };
}

/** "2026-12-08T20:25:00Z" in tz → "2026-12-09 09:25" */
export function localTime(iso: string, tz?: string): string {
  const d = new Date(iso);
  if (!tz) return iso.slice(0, 16).replace('T', ' ') + 'Z';
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** Transitous (open public-transport data, worldwide where feeds exist) → up to 5 options with local times. */
export function fromTransitous(json: any): Row[] {
  return (json?.itineraries ?? []).slice(0, 5).map((it: any) => {
    const tz = it.legs?.find((l: any) => l.from?.tz)?.from?.tz as string | undefined;
    return {
      depart: localTime(it.startTime, tz),
      arrive: localTime(it.endTime, [...(it.legs ?? [])].reverse().find((l: any) => l.to?.tz)?.to?.tz ?? tz),
      minutes: Math.round(it.duration / 60),
      transfers: it.transfers,
      legs: (it.legs ?? [])
        .filter((l: any) => !(l.mode === 'WALK' && l.duration < 300))
        .map((l: any) => ({
          mode: String(l.mode).toLowerCase(),
          ...(l.mode !== 'WALK' ? { line: l.displayName ?? l.routeShortName ?? l.routeLongName ?? null, operator: l.agencyName ?? null } : {}),
          from: l.from?.name, to: l.to?.name,
          depart: localTime(l.startTime, l.from?.tz ?? tz).slice(11),
          minutes: Math.round(l.duration / 60),
        })),
    };
  });
}

/** Timetables are out for the coming weeks only: past this many days, the same weekday soon stands in for the date. */
const TIMETABLE_DAYS = 56;
/** The day to ask for: the date itself, or (far ahead, or past) the same weekday two to three weeks from now. */
export function timetableDay(ymd: string, now = Date.now()): string {
  const today = Math.floor(now / 86400000), day = Math.floor(Date.parse(ymd + 'T00:00:00Z') / 86400000);
  if (day >= today && day <= today + TIMETABLE_DAYS) return ymd;
  const soon = today + 14;
  return new Date((soon + ((((day - soon) % 7) + 7) % 7)) * 86400000).toISOString().slice(0, 10);
}
/** How far (ms) `tz` is ahead of UTC at a moment. */
const aheadOf = (tz: string, at: number) => Date.parse(localTime(new Date(at).toISOString(), tz).replace(' ', 'T') + ':00Z') - Math.floor(at / 60000) * 60000;
const zones = new Map<string, string>(); // half a degree → its time zone, as the timetables gave it

/**
 * Public transport from a to b. `time` with an offset is that moment. Without one ("2027-04-12T09:00") it is the clock where the
 * ride starts: the timetable tells the time zone, so the first question there goes by the longitude and is asked again when that
 * was off. A date whose timetable isn't out yet is answered with the same weekday soon (`sample`; `date` = the day it is from).
 */
async function transitLeg(a: Point, b: Point, time: string, fetchImpl: FetchLike): Promise<Row> {
  const plan = async (at: number) => {
    const q = new URLSearchParams({ fromPlace: `${a.lat},${a.lng}`, toPlace: `${b.lat},${b.lng}`, time: new Date(at).toISOString(), numItineraries: '5' });
    const res = await politeFetch(`${TRANSITOUS}?${q}`, fetchImpl);
    return { status: res.status, ok: res.ok, json: res.ok ? await res.json() as any : null };
  };
  const local = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)(?::\d\d)?$/.exec(time);
  let r, extra: Row = {};
  if (!local) r = await plan(Date.parse(time));
  else {
    const day = timetableDay(local[1]!), wall = Date.parse(`${day}T${local[2]}:00Z`), cell = `${Math.round(a.lat * 2)},${Math.round(a.lng * 2)}`;
    const known = zones.get(cell), guess = wall - (known ? aheadOf(known, wall) : Math.round(a.lng / 15) * 3600000);
    r = await plan(guess);
    const tz = r.json?.itineraries?.flatMap((i: any) => i.legs ?? []).find((l: any) => l.from?.tz)?.from.tz as string | undefined;
    if (tz) {
      zones.set(cell, tz);
      const at = wall - aheadOf(tz, wall);
      if (at !== guess) r = await plan(at);
    }
    extra = { date: day, ...(day !== local[1] ? { sample: true } : {}) };
  }
  const options = r.ok ? fromTransitous(r.json) : [];
  return options.length ? { minutes: options[0]!.minutes, options, ...extra }
    : { minutes: null, options: [], ...extra, error: r.ok ? 'no public transport found in open data for this leg and time' : `HTTP ${r.status}` };
}

/**
 * Travel time between consecutive points, per mode:
 *   drive / taxi  OSRM car times (cached); walk / bike: OSRM foot / bike (cached);
 *   transit       Transitous timetables for `time` (see transitLeg); empty where no open data exists;
 *   flight        an estimate from the distance (no free schedule data).
 * Ferries and anything else: Claude estimates. At most 1 request per second per server.
 * `db`: a Store, or a SharedStore's `use`: the cache is read before and written after the web calls,
 * so the database is free while they run.
 */
export async function travelTime(db: Store | UseStore, points: Point[], mode: TravelMode = 'drive', time?: string, fetchImpl: FetchLike = fetch): Promise<Row> {
  if (points.length < 2) throw new Error('give at least two points');
  if (points.length > 26) throw new Error('at most 26 points per call');
  if (!TRAVEL_MODES.includes(mode)) throw new Error(`mode must be one of ${TRAVEL_MODES.join(', ')}`);
  for (const p of points) if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) throw new Error('every point needs lat and lng');
  if (mode === 'transit' && (!time || Number.isNaN(Date.parse(time)))) throw new Error('transit needs time: departure as ISO 8601, e.g. 2026-11-02T08:00 (local) or 2026-11-02T08:00+13:00');
  if (mode === 'transit' && points.length > 6) throw new Error('transit: at most 6 points per call');

  const use = useOf(db);
  const profile = mode === 'walk' ? 'foot' : mode === 'bike' ? 'bike' : 'driving';
  const routed = mode !== 'flight' && mode !== 'transit';
  const keys = points.slice(1).map((b, i) => legKey(points[i]!, b, profile));
  const cache = new Map<string, Row>();
  if (routed) {
    for (const r of (await use((s) => s.db.query<Row>('select key, minutes, km from route_cache where key = any($1)', [keys]))).rows) {
      cache.set(r.key, { minutes: Math.round(r.minutes), km: r.km });
    }
  }
  const fresh: [string, Row][] = [];
  const legs: Row[] = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!, b = points[i + 1]!;
    const ends = { from: a.name ?? null, to: b.name ?? null };
    if (mode === 'flight') {
      const intl = !!a.country && !!b.country && a.country.toUpperCase() !== b.country.toUpperCase();
      legs.push({ ...ends, ...flightEstimate(a, b, intl), estimate: true });
    } else if (mode === 'transit') {
      legs.push({ ...ends, ...await transitLeg(a, b, time!, fetchImpl) });
    } else {
      let leg = cache.get(keys[i]!);
      if (!leg) {
        leg = await osrmLeg(a, b, profile, fetchImpl);
        if (leg.minutes != null) cache.set(keys[i]!, leg), fresh.push([keys[i]!, leg]);
      }
      legs.push({ ...ends, ...leg });
    }
  }
  if (fresh.length) {
    await use(async (s) => {
      for (const [key, leg] of fresh) {
        await s.db.query(
          `insert into route_cache (key, minutes, km) values ($1, $2, $3)
           on conflict (key) do update set minutes = excluded.minutes, km = excluded.km, fetched_at = now()`,
          [key, leg.minutes, leg.km],
        );
      }
    });
  }
  const ok = legs.filter((l) => l.minutes != null || l.air_minutes != null);
  const notes: Record<TravelMode, string> = {
    drive: 'OSRM car times without breaks; slower in a campervan or on mountain/gravel roads.',
    taxi: 'Driving time; add waiting time. The fare is not known here: estimate it and say so.',
    walk: 'Walking time on paths and streets (not hiking-track times; use the official track time for hikes).',
    bike: 'Cycling time, flat-road speed.',
    transit: 'Real timetables where open data exists; times are local. Timetables cover only the coming weeks: a leg with sample: true is from the same weekday soon (date), so check it nearer the trip. No result = not in open data (often long-distance coaches, ferries): estimate and say so.',
    flight: 'Estimate only: check real flights. door_to_door includes getting to the airport, security and bags (international when both points carry a different country).',
  };
  return {
    mode,
    legs,
    ...(mode === 'flight'
      ? { total_door_to_door_minutes: ok.reduce((s, l) => s + l.door_to_door_minutes, 0) }
      : { total_minutes: ok.reduce((s, l) => s + (l.minutes ?? 0), 0) }),
    ...(['drive', 'taxi', 'walk', 'bike'].includes(mode) ? { total_km: Math.round(ok.reduce((s, l) => s + l.km, 0) * 10) / 10 } : {}),
    note: notes[mode],
  };
}
