/** Small helpers the benchmark's trips share (scripts/try-trips.ts, scripts/try-trips-types.ts). */
import type { Check, Ctx, Place } from '../lib/llm/plan-bench.js';
import { toMin, words } from '../lib/llm/plan-bench.js';

export const itemsOf = (v: any) => (v ? (v.items as any[]) : []);
export const placeKeys = (v: any, c: Ctx) => itemsOf(v).map((i) => c.placeOf(i)?.key).filter(Boolean) as string[];
export const said = (v: any, re: RegExp) => re.test(words([v?.tips, ...itemsOf(v).flatMap((i) => [i.title, i.place_name, i.book_note])].join(' ')));
/** A check on the day(s) a place is on (null when it isn't on any day). */
export const onItsDay = (key: string, f: (v: any, it: any, n: number, c: Ctx) => string | null): Check['test'] => (c) => {
  const hits = c.days.flatMap((v, i) => itemsOf(v).filter((it) => c.placeOf(it)?.key === key).map((it) => ({ v, it, n: i + 1 })));
  if (!hits.length) return { score: null };
  const bad = hits.map((h) => f(h.v, h.it, h.n, c)).filter(Boolean) as string[];
  return { score: bad.length ? 0 : 1, detail: bad.join('; ') };
};
export const long = (it: any) => (it.minutes || 0) >= 180;
export const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

export const P = (key: string, name: string, lat: number, lng: number, cat: Place['cat'], by: string[], more: Partial<Place> = {}): Place =>
  ({ key, name, lat, lng, cat, by, ...more });

