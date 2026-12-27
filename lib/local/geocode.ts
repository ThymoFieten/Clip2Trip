/**
 * geocode(q, cc) for the local app
 * (Nominatim, Photon as fallback, answers cached in geocode_cache, at most 1 request per second).
 * Returns up to 6 candidates: [{name, names[], display, lat, lng, type, cc, src, hours}], or [].
 */
import { useOf, type UseStore } from './shared-store.js';
import type { Store } from './store.js';
import { politeFetch, UA, type FetchLike } from './util.js';

export interface Candidate {
  name: string | null;
  names: string[];
  display: string | null;
  lat: number;
  lng: number;
  type: string;
  cc: string | null;
  src: 'nominatim' | 'photon';
  /** OpenStreetMap's opening_hours, as written there (artifact/src/plan/hours.js reads it); null: not there. */
  hours?: string | null;
}

/** Days an empty answer stays cached. */
const EMPTY_TTL_DAYS = 30;
/** Days opening hours stay cached. */
const HOURS_TTL_DAYS = 60;
const NAME_KEYS = new Set(['name', 'name:en', 'alt_name', 'official_name', 'old_name', 'short_name', 'loc_name']);

/** Pure: Nominatim jsonv2 answer → candidates. */
export function fromNominatim(list: any[]): Candidate[] {
  return (Array.isArray(list) ? list : []).map((e) => ({
    name: (e.name || String(e.display_name ?? '').split(',')[0] || null) as string | null,
    names: [...new Set(Object.entries(e.namedetails ?? {}).filter(([k]) => NAME_KEYS.has(k)).map(([, v]) => String(v)))],
    display: e.display_name ? String(e.display_name).slice(0, 160) : null,
    lat: Number(e.lat),
    lng: Number(e.lon),
    type: `${e.category}/${e.type}`,
    cc: e.address?.country_code ? String(e.address.country_code).toUpperCase() : null,
    src: 'nominatim' as const,
    hours: e.extratags?.opening_hours ? String(e.extratags.opening_hours).slice(0, 400) : null,
  }));
}

/** Pure: Photon GeoJSON answer → candidates in country `key` ('' = any). */
export function fromPhoton(json: any, key: string): Candidate[] {
  return (json?.features ?? [])
    .filter((f: any) => f?.properties?.name && (!key || String(f.properties.countrycode ?? '').toLowerCase() === key))
    .map((f: any) => {
      const p = f.properties;
      return {
        name: p.name,
        names: [p.name],
        display: [p.name, p.city, p.county, p.state, p.country].filter(Boolean).join(', ').slice(0, 160),
        lat: Number(f.geometry?.coordinates?.[1]),
        lng: Number(f.geometry?.coordinates?.[0]),
        type: `${p.osm_key}/${p.osm_value}`,
        cc: p.countrycode ? String(p.countrycode).toUpperCase() : null,
        src: 'photon' as const,
        hours: null,
      };
    });
}

/**
 * `db`: a Store, or a SharedStore's `use` (the database is not held during the OpenStreetMap calls). `hours`: the opening hours matter,
 * so an answer from before they were kept, or an old one, is asked again (and stays as it is when that fails).
 */
export async function geocode(db: Store | UseStore, q: string, cc?: string | null, fetchImpl: FetchLike = fetch, hours = false): Promise<Candidate[]> {
  const qn = String(q ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const key = String(cc ?? '').trim().toLowerCase();
  if (!qn) return [];
  if (!/^([a-z]{2})?$/.test(key)) throw new Error(`bad country code ${cc}`);

  // A found place is kept for good; "nothing found" only for EMPTY_TTL_DAYS (OpenStreetMap grows).
  const use = useOf(db);
  const cached = await use((s) => s.db.query<{ results: Candidate[]; stale: boolean }>(
    `select results, (results->0->'hours') is null or fetched_at < now() - make_interval(days => ${HOURS_TTL_DAYS}) as stale from geocode_cache where q = $1 and cc = $2
       and (jsonb_array_length(results) > 0 or fetched_at > now() - make_interval(days => ${EMPTY_TTL_DAYS}))`,
    [qn.toLowerCase(), key],
  ));
  const had = cached.rows[0];
  if (had && !(hours && had.stale && had.results.length)) return had.results;

  let hits: Candidate[];
  try {
    const nom = new URL('https://nominatim.openstreetmap.org/search');
    nom.search = new URLSearchParams({ format: 'jsonv2', limit: '6', addressdetails: '1', namedetails: '1', extratags: '1', q: qn, ...(key ? { countrycodes: key } : {}) }).toString();
    const r = await politeFetch(nom.toString(), fetchImpl, 10_000);
    if (!r.ok) throw new Error(`nominatim HTTP ${r.status}`);
    hits = fromNominatim(await r.json());
  } catch (e) { if (had) return had.results; throw e; }
  // Asked for the hours only: a place that was found stays found.
  if (had && !hits.length) hits = had.results;

  if (hits.length === 0) {
    const ph = await politeFetch(`https://photon.komoot.io/api/?limit=6&q=${encodeURIComponent(qn)}`, fetchImpl, 10_000);
    if (ph.ok) hits = fromPhoton(await ph.json(), key);
  }

  await use((s) => s.db.query(
    `insert into geocode_cache (q, cc, results) values ($1, $2, $3::jsonb)
     on conflict (q, cc) do update set results = excluded.results, fetched_at = now()`,
    [qn.toLowerCase(), key, JSON.stringify(hits)],
  ));
  return hits;
}

/**
 * Suggestions while typing (the Plan tab's start/end fields): Photon only, since Nominatim's usage policy forbids
 * search-as-you-type. Kept in memory for the server's life (no database), places in country `cc` first, then the
 * rest (a trip can start across a border); `near` biases Photon towards that point. Up to `limit` (max 8).
 */
const suggestCache = new Map<string, Candidate[]>();
const SUGGEST_CACHE_MAX = 500;
export async function suggestPlaces(q: string, opts: { cc?: string | null; near?: { lat: number; lng: number } | null; limit?: number } = {}, fetchImpl: FetchLike = fetch): Promise<Candidate[]> {
  const qn = String(q ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const key = String(opts.cc ?? '').trim().toLowerCase();
  const limit = Math.min(Math.max(Number(opts.limit) || 6, 1), 8);
  if (qn.length < 2) return [];
  if (!/^([a-z]{2})?$/.test(key)) throw new Error(`bad country code ${opts.cc}`);
  const near = opts.near && Number.isFinite(opts.near.lat) && Number.isFinite(opts.near.lng) ? opts.near : null;
  const ck = [qn.toLowerCase(), key, near ? `${near.lat.toFixed(1)},${near.lng.toFixed(1)}` : '', limit].join('|');
  const hit = suggestCache.get(ck);
  if (hit) return hit;
  const u = new URL('https://photon.komoot.io/api/');
  u.search = new URLSearchParams({ q: qn, limit: '12', lang: 'en', ...(near ? { lat: String(near.lat), lon: String(near.lng), zoom: '6' } : {}) }).toString();
  const r = await fetchImpl(u.toString(), { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8_000) });
  if (!r.ok) throw new Error(`photon HTTP ${r.status}`);
  // Streets are no trip start; zoom 6 = a country-wide bias (the default ranks a nearby Queen Street above Queenstown).
  const all = fromPhoton(await r.json(), '').filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lng) && !c.type.startsWith('highway/'));
  const seen = new Set<string>();
  const out = [...all.filter((c) => !key || c.cc?.toLowerCase() === key), ...all.filter((c) => key && c.cc?.toLowerCase() !== key)]
    .filter((c) => { const d = (c.display ?? c.name ?? '').toLowerCase(); if (seen.has(d)) return false; seen.add(d); return true; })
    .slice(0, limit);
  suggestCache.set(ck, out);
  while (suggestCache.size > SUGGEST_CACHE_MAX) suggestCache.delete(suggestCache.keys().next().value!);
  return out;
}
