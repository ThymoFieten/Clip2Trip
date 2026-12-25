/** Small helpers the benchmark's trips share (bench/trips.ts, bench/trips-types.ts). */
import type { Check, Ctx, Place } from './plan.js';
import { words } from './plan.js';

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
/** Whether this is about resting ("Rest at the hotel"), not a thing to do. What stands in brackets or after "while" can be about
 * someone else: "Trümmelbach Falls (Paul, Fleur, Tijn; Riet and Karin rest at the hotel)" is a waterfall. */
export const resting = (title: string) => words(title).replace(/\([^)]*\)/g, ' ').split(/\bwhile\b|\bmeanwhile\b|;/).filter((x) => x.trim())
  .every((x) => /\b(rests?|resting|naps?|sleeps?|lie-?in|relax(es|ing)?|(slow|quiet|easy|lazy|free) (morning|start|time))\b|\b(stays?|staying|morning|time|at|in) (at |in )?(the |their )?hotel\b|^\s*(the )?hotel\b/.test(x));
export const long = (it: any) => (it.minutes || 0) >= 180;
export const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

export const P = (key: string, name: string, lat: number, lng: number, cat: Place['cat'], by: string[], more: Partial<Place> = {}): Place =>
  ({ key, name, lat, lng, cat, by, ...more });

