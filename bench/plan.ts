/**
 * The planning test (npm run test-model): the map's planner, run with a real model on trips with an answer key,
 * scored on what the travellers would notice. As in bench/reels.ts for reels, the prompts, the answer checks,
 * the OpenStreetMap lookups and the routing are the page's own code (bench/plan-page.ts loads it from
 * artifact/src), so a change to the planner changes the score. Nothing is saved on the real map.
 *
 * Stages, each scored on its own so one bad answer doesn't spoil the next stage's score:
 *   wish    the wishlist verdicts (must / nice / skip) for the trip's areas, against the key
 *   route   the route (stops, nights, legs) from the saved places
 *   days    Build days (outline + one draft per day) on the key's route
 *   rework  a saved day, then the planner's wishes one after the other; every wish must still hold at the end
 *   e2e     the model's own route, then Build days on it (not in the default run: it costs as much as the rest)
 * Every check is deterministic (no model judges another): it gives 0..1, and its weight says how much a traveller
 * would mind: 3 = the trip breaks (a closed museum, a must left out, a day that can't work), 2 = clearly off,
 * 1 = polish.
 */
import { randomUUID, createHash } from 'node:crypto';
import { countryAtFn, plannerPage, promptParts } from './plan-page.js';
import type { Judge } from './judge.js';
import type { Provider } from '../lib/llm/types.js';
import { errText } from '../lib/local/util.js';
import { dayFaults, travelBefore } from '../artifact/src/daycheck.js';

// ---------- Scenarios (bench/trips.ts) ----------
export type Cat = 'hike' | 'viewpoint' | 'beach' | 'food' | 'stay' | 'activity' | 'town' | 'other';
export type Verdict = 'must' | 'nice' | 'skip';
export interface Pt { name: string; lat: number; lng: number }
export interface Place extends Pt {
  key: string;
  cat: Cat;
  /** Who saved it (traveller names). Two or more = the merge makes it one place "saved by" both. */
  by: string[];
  /** The verdict the travellers gave (used by the route, days and rework stages). */
  verdict?: Verdict;
  /** What the wishlist stage should give: a verdict, or several that are all fine ("nice|skip"). */
  expect?: string;
  time?: string;
  blurb?: string;
  /** Closed on these weekdays (0 = Sunday). */
  closed?: number[];
  /** Sells out: an item for it should carry book_ahead. */
  book?: boolean;
  /** Has to start by this time (HH:MM) to work (a shuttle, a market that closes early). */
  by_time?: string;
  /** Nature: only between sunrise and sunset (hikes and beaches are anyway; a city view or a lit shrine is not). */
  outdoor?: boolean;
  /** Fine after dark, whatever its category (a shrine open all night). */
  night_ok?: boolean;
  /** Indoors, whatever its category. */
  indoor?: boolean;
  /** A long hike (half a day or more). */
  long_hike?: boolean;
  /** A must the trip can't reach in its nights: leaving it out is right, not a miss. */
  unreachable?: boolean;
  /** Closed on these dates (a public holiday), YYYY-MM-DD. */
  closed_dates?: string[];
  /** Only works from this time on (northern lights, a night market). */
  from_time?: string;
  /** About what it costs per person, in the trip's currency: counts against the budget where the plan names no price. */
  price?: number;
  /** No bus or train goes there: right is a taxi, shuttle or tour with its price and a booking note, never a rental car. */
  no_bus?: boolean;
  /** Travellers who don't want this (heights): the group splits for it, and the day says what these do meanwhile. */
  not_for?: string[];
  /** Someone in the group can't do it (steps, a wheelchair): plan a version that fits (alt, matched in the day's words) or leave it out and say so. */
  unfit?: { why: string; alt: RegExp };
}
export interface GoldStop extends Pt { nights: number; sleep?: string; sleep_kind?: string; arrive_by?: string; mode?: 'drive' | 'transit' | 'flight' | 'bike' | 'walk' }
export interface Ctx {
  sc: Scenario;
  plan: any;
  page: any;
  /** The page's state (countryAt and the rest). */
  state: any;
  /** The shown variant of each day, in order (day 1 first); null = not planned. */
  days: (any | null)[];
  /** Day n's date and weekday (0 = Sunday). */
  date: (n: number) => { ymd: string; wd: number };
  /** The scenario place an item stands for (by its saved pin), else null. */
  placeOf: (it: any) => Place | null;
}
/** A check: score 0..1 (null = doesn't apply this time), and what went wrong in plain words. */
export interface Check {
  id: string;
  text: string;
  weight: number;
  /** Less than full marks spoils the trip (a closed museum, a missed flight): it counts in the gate, whatever the score. */
  critical?: boolean;
  /** critical: only for a critical check that failed in a way that isn't (left out without a word, not planned all the same). */
  test: (c: Ctx) => { score: number | null; detail?: string; critical?: boolean };
}
/** once: only asked right after its wish (a later wish may change it); else it must hold to the end. */
export interface ReworkStep {
  ask: string;
  checks: { text: string; once?: boolean; /** Failing it counts in the gate. */ critical?: boolean; test: (v: any, c: Ctx) => string | null }[];
  /** Places this wish doesn't touch: they stay, at about the same time (change the minimum). */
  fixed?: string[];
  /** What the answer has to tell the travellers (what was dropped, or that it can't be done). */
  say?: { text: string; re: RegExp; /** The same as something a note can tell, for the judge (bench/judge.ts): the words alone don't show it. */ claim: string };
}
/** Scheduled transport of the start day. */
export interface TimedLeg { mode: string; depart: string; minutes: number; line?: string }
/** An item of the day a rework starts from: a saved place (key) or an own one; by = the ferry or train that brings them there. */
export interface StartItem { at: string; min: number; key?: string; own?: Pt; title?: string; meal?: boolean; by?: TimedLeg; /** Ticked under Bookings: no wish may move it or take it off. */ booked?: boolean }
export interface Scenario {
  id: string;
  title: string;
  /** What this trip tests, in one line. */
  tests: string;
  /** Who travels and how they move, a few words each (npm run test-model list). */
  who: string;
  moves: string;
  /** In the small set a normal run does; the rest with `all` or `only`. */
  core?: boolean;
  /** Held back: never look at what went wrong on it to improve a prompt or a check. The report gives only its score. */
  held?: boolean;
  countries: string[];
  travellers: string[];
  start_date: string;
  end_date: string;
  start: Pt;
  end: Pt;
  /** All the map knows; a bike or walking trip is 'mixed' and says so in prefs.notes. */
  transport: 'campervan' | 'car' | 'public' | 'mixed';
  /** Nobody drives (default: on a public-transport trip). Taxis and tours are fine. */
  no_car?: boolean;
  /** How they get from the last stop to the end (default: from transport and distance). */
  end_mode?: GoldStop['mode'];
  /** Most km a day under their own steam. */
  day_max?: { mode: 'bike' | 'walk'; km: number };
  /** They saved little for the time they have: the planner's own ideas are welcome, marked as extra. */
  few_saved?: boolean;
  prefs: Record<string, unknown>;
  /** Hours ahead of UTC per country on the trip dates (for daylight). */
  utc: Record<string, number>;
  places: Place[];
  /** A good route (the days and rework stages build on it). */
  gold: GoldStop[];
  /** Route stage: run it (a one-stop city trip has nothing to route). Stops needing a few nights: point + nights. */
  route?: { minNights?: (Pt & { nights: number; /** km around it that count (default 35) */ within?: number })[] };
  /** The saved day the wishes are about (every wish is needed on it), and which of its places should survive them. */
  rework?: { day: number; start: StartItem[]; mode: string; home?: TimedLeg; keep?: { keys: string[]; min: number }; steps: ReworkStep[] };
  checks?: Check[];
}

// ---------- Small helpers ----------
const rad = Math.PI / 180;
export const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(x));
};
export const toMin = (t: unknown) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t ?? '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
export const hhmm = (m: number) => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, '0')}:${String(Math.round(((m % 60) + 60) % 60)).padStart(2, '0')}`;
const hasPt = (p: any) => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng);
const DRIVE = new Set(['drive', 'driving', 'car', 'campervan', 'van', 'rental']);
const SCHEDULED = new Set(['train', 'bus', 'ferry', 'flight', 'transit', 'plane', 'shinkansen', 'coach']);
const NATURE: Cat[] = ['hike', 'beach'];
export const isOutdoor = (p: Place) => !p.indoor && !p.night_ok && (p.outdoor || NATURE.includes(p.cat));
export const words = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const frac = (ok: number, all: number) => (all ? ok / all : null);
const list = (xs: string[], n = 4) => (xs.length > n ? xs.slice(0, n).join('; ') + ` (+${xs.length - n})` : xs.join('; '));

const pathKm = (p: any[]) => p.slice(1).reduce((s, x, i) => s + km(p[i], x), 0);
/** The shortest way from a past every point to z (up to 7 points: every order). */
function bestPath(a: any, pts: any[], z: any): number {
  if (!pts.length) return km(a, z);
  return Math.min(...pts.map((p, i) => km(a, p) + bestPath(p, [...pts.slice(0, i), ...pts.slice(i + 1)], z)));
}
/** "1.5 h", "45 min", "7-8 h" in minutes (the low end). */
export const needMin = (t: string) => { const m = /([\d.]+)(?:-[\d.]+)?\s*(h|min)/.exec(t); return m ? Number(m[1]) * (m[2] === 'h' ? 60 : 1) : 0; };

/** Sunrise and sunset (minutes after midnight, local time at `utc` hours ahead), by the sunrise equation (±2 min). */
export function sunTimes(lat: number, lng: number, ymd: string, utc: number): { rise: number; set: number } | null {
  const jd = Date.parse(ymd + 'T12:00:00Z') / 86400000 + 2440587.5;
  const n = Math.round(jd - 2451545.0 + 0.0008);
  const js = n - lng / 360;
  const M = (357.5291 + 0.98560028 * js) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const L = (M + C + 180 + 102.9372) % 360;
  const jt = 2451545.0 + js + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
  const dec = Math.asin(Math.sin(L * rad) * Math.sin(23.4397 * rad));
  const cw = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec));
  if (cw < -1 || cw > 1) return null; // midnight sun / polar night
  const w = Math.acos(cw) / rad / 360;
  const local = (j: number) => { const ms = (j - 2440587.5) * 86400000 + utc * 3600000; const d = new Date(ms); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
  return { rise: local(jt - w), set: local(jt + w) };
}

// ---------- The page, loaded with a scenario ----------
/** A model call as the page makes it, through a provider; every call is counted and kept for the transcript. */
export interface Calls { n: number; seconds: number; input: number; output: number; /** Some counts are an estimate: the provider gave none. */ est?: boolean; log: { trip?: string; input?: number; output?: number; stage: string; prompt: string; answer: string; seconds: number; error?: string }[] }
export const newCalls = (): Calls => ({ n: 0, seconds: 0, input: 0, output: 0, log: [] });
export type Sample = (prompt: string, opts: any) => Promise<{ text: string; modelApplied?: string; modelTierApplied?: string; truncated?: boolean; usage?: { input: number; output: number }; seconds?: number }>;

export function providerSample(provider: Provider, schemas: boolean): Sample {
  const s: any = async (prompt: string, opts: any) => {
    const r = await provider.chat({ tier: opts?.modelTier === 'quick' ? 'quick' : 'default', json: true, ...(opts?.schema && schemas ? { schema: opts.schema } : {}),
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], ...(opts?.signal ? { signal: opts.signal } : {}) });
    return { text: r.text, modelApplied: r.model, modelTierApplied: opts?.modelTier ?? 'default', truncated: r.truncated, usage: r.usage };
  };
  // The page sends a JSON schema only to a provider (standalone); claude.ai's sample takes none.
  if (schemas) s.provider = { id: provider.id };
  return s;
}

/** What a question and its answer took: as the provider counted it, else about 4 letters a token. */
export const tokensOf = (usage: { input: number; output: number } | undefined, prompt: string, answer: string) =>
  usage ? { ...usage, est: false } : { input: Math.ceil(prompt.length / 4), output: Math.ceil(answer.length / 4), est: true };

/** Tools the page calls at the computer: geocode and travel_time, as the MCP server answers them. null = offline. */
export interface Backend {
  geocode: (q: string, cc: string, hours?: boolean) => Promise<any[]>;
  travelTime: (points: { lat: number; lng: number }[], mode: string, time?: string) => Promise<any>;
}

let stamp = '';
/** The planner's prompts and checks as a short fingerprint: results of two runs compare only when it is the same. */
export const promptStamp = () => (stamp ||= createHash('sha256').update(promptParts(loadPage(null, null).page)).digest('hex').slice(0, 10));

function loadPage(sample: Sample | null, backend: Backend | null, tripId = '', countries: string[] = [], src?: string) {
  const state: any = { mode: 'sql', plan: null, planUi: null, pins: [], users: [], trips: [], tripDocs: null, tripView: null, planReadOnly: false, panel: null,
    sample, sampleLimits: null, countryAt: countryAtFn(countries) };
  if (backend) {
    state.geocode = (q: string, cc: string, hours?: boolean) => backend.geocode(q, cc, hours);
    state.mcp = { callTool: async (_s: string, name: string, a: any) => {
      if (name === 'geocode') return backend.geocode(a.q, a.cc, a.hours);
      if (name === 'travel_time') return backend.travelTime(a.points, a.mode, a.time);
      throw new Error(`no tool ${name} in the benchmark`);
    } };
  }
  const curTrip = () => state.trips.find((t: any) => t.id === tripId) || null;
  const write = () => { throw new Error('the benchmark has no local store'); };
  // The page's warnings (a step of its own that failed and was skipped) are kept: the benchmark reports them.
  const warned: string[] = state.warned = [];
  const quiet = { ...console, warn: (...a: unknown[]) => void warned.push(a.map((x) => (x instanceof Error ? errText(x) : typeof x === 'object' ? JSON.stringify(x) : String(x))).join(': ').slice(0, 200)) };
  const page = plannerPage(state, { write, curTrip, uuid4: randomUUID, console: quiet }, src);
  state.db = page.memDb();
  return { state, page };
}

/** The scenario in the page's storage: people, their pins, the trip, its frame and preferences, verdicts and route. */
export async function setupTrip(sc: Scenario, o: { sample: Sample | null; backend: Backend | null; verdicts: boolean; stops: GoldStop[] | null; src?: string }) {
  // The same ids every run: they order the lists in the prompts, and runs should differ by the model only.
  let made = 0;
  const uid4 = () => createHash('sha256').update(`${sc.id}:${made++}`).digest('hex').replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*/, '$1-$2-4$3-8$4-$5');
  const tripId = uid4();
  const { state, page } = loadPage(o.sample, o.backend, tripId, sc.countries, o.src);
  const users = sc.travellers.map((name, i) => ({ id: uid4(), name, slot: i + 1 }));
  const uid = (name: string) => { const u = users.find((x) => x.name === name); if (!u) throw new Error(`${sc.id}: ${name} isn't a traveller`); return u.id; };
  const pins: any[] = [], pinsOf = new Map<string, string[]>();
  let t = Date.parse('2026-06-01T10:00:00Z');
  for (const p of sc.places) {
    const ids: string[] = [];
    for (const who of p.by) {
      const id = uid4();
      ids.push(id);
      pins.push({ id, reel_id: uid4(), user_id: uid(who), country: countryOfPlace(sc, p), place_name: p.name, region: null, lat: p.lat, lng: p.lng, category: p.cat,
        blurb: p.blurb || null, time_needed: p.time || null, confidence: 0.9, evidence: 'caption', evidence_quote: null, manual: false, created_at: new Date(t += 60000).toISOString(), geo_source: 'osm', precision: 'exact' });
    }
    pinsOf.set(p.key, ids);
  }
  state.pins = pins;
  state.users = users;
  const meta = { id: tripId, name: sc.title, country: sc.countries[0], countries: sc.countries, owner_id: users[0]!.id, created_at: new Date().toISOString(), members: users.map((u) => u.id), excluded: [] };
  const wish: Record<string, string> = {};
  if (o.verdicts) for (const p of sc.places) if (p.verdict) for (const id of pinsOf.get(p.key)!) wish[id] = p.verdict;
  const trip = { id: tripId, name: sc.title, countries: sc.countries, start_date: sc.start_date, end_date: sc.end_date, start_place: { ...sc.start, country: sc.countries[0] },
    end_place: { ...sc.end, country: sc.countries[sc.countries.length - 1] }, transport: sc.transport, prefs: sc.prefs, phase: o.stops ? 'days' : 'route', end_leg: null as any };
  const stops: any[] = [];
  if (o.stops) {
    let prev: any = trip.start_place;
    for (const [i, s] of o.stops.entries()) {
      const leg = await goldLeg(page, o.backend, prev, s, s.mode || (sc.transport === 'public' ? 'transit' : 'drive'));
      stops.push({ id: uid4(), seq: i + 1, place_name: s.name, lat: s.lat, lng: s.lng, country: null, nights: s.nights, sleep: s.sleep || null, sleep_kind: s.sleep_kind || null,
        arrive_by: s.arrive_by || null, note: null, leg });
      prev = s;
    }
    if (km(prev, sc.end) > 1) trip.end_leg = await goldLeg(page, o.backend, prev, sc.end, sc.end_mode ? sc.end_mode : km(prev, sc.end) > 400 ? 'flight' : sc.transport === 'public' ? 'transit' : 'drive');
  }
  const docs = page.planToDocs(meta, page.normPlan({ trip, stops, days: [] }), wish);
  await state.db.doc('trips/' + tripId).set(docs.trip);
  await page.loadTripsFromDb();
  await page.loadPlan();
  state.planUi = { view: 'days', day: null, branch: {} };
  if (!page.curPlan()) throw new Error(`${sc.id}: the trip didn't load`);
  return { state, page, tripId, pinsOf, users };
}
const countryOfPlace = (sc: Scenario, p: Place) => (sc.countries.length === 1 ? sc.countries[0]! : countryAtFn(sc.countries)(p.lat, p.lng) || sc.countries[0]!);

async function goldLeg(page: any, backend: Backend | null, a: any, b: any, mode: string) {
  const leg = page.estLeg(a, b, mode);
  if (backend && mode === 'drive') {
    try {
      const r = await backend.travelTime([a, b], 'drive');
      const g = Array.isArray(r?.legs) ? r.legs[0] : null;
      if (g && Number.isFinite(Number(g.minutes))) Object.assign(leg, { minutes: Math.round(Number(g.minutes)), km: g.km != null ? Math.round(Number(g.km)) : leg.km, est: false });
    } catch { /* the estimate stays */ }
  }
  return leg;
}

// ---------- Scoring ----------
export interface Result { id: string; text: string; weight: number; score: number | null; detail: string; /** It failed, and that spoils the trip. */ critical?: boolean }
export interface StageResult { stage: string; score: number | null; results: Result[]; calls: number; seconds: number; tokens: number; input?: number; output?: number; est?: boolean; error?: string; notes: string[] }

/** The weighted share of the checks passed, then cut by every check that breaks the trip (weight 3): one that fails
 * completely halves the score. Else a plan without three of its four musts still scored 93% on its many small passes. */
export function scoreOf(results: Result[]): number | null {
  const used = results.filter((r) => r.score != null);
  const w = used.reduce((s, r) => s + r.weight, 0);
  const cut = used.filter((r) => r.weight >= 3).reduce((x, r) => x * (0.5 + 0.5 * (r.score as number)), 1);
  return w ? cut * used.reduce((s, r) => s + r.weight * (r.score as number), 0) / w : null;
}
function run(checks: Check[], c: Ctx): Result[] {
  return checks.map((k) => {
    try {
      const r = k.test(c), score = r.score == null ? null : Math.max(0, Math.min(1, r.score));
      return { id: k.id, text: k.text, weight: k.weight, score, detail: r.detail || '', ...(k.critical && score != null && score < 1 && r.critical !== false ? { critical: true } : {}) };
    }
    catch (e) { return { id: k.id, text: k.text, weight: k.weight, score: 0, detail: `check failed: ${errText(e)}` }; }
  });
}

export function ctxOf(sc: Scenario, page: any, state: any, plan: any, pinsOf: Map<string, string[]>): Ctx {
  const total = page.tripDayCount(plan), days: (any | null)[] = [];
  const byDay = page.planDays(plan);
  for (let n = 1; n <= total; n++) { const d = byDay.find((x: any) => x.day_no === n); days.push(d ? d.variants[0] : null); }
  const keyOfPin = new Map<string, Place>();
  for (const p of sc.places) for (const id of pinsOf.get(p.key) || []) keyOfPin.set(id, p);
  return {
    sc, plan, page, state, days,
    date: (n) => { const ms = Date.parse(sc.start_date + 'T00:00:00Z') + (n - 1) * 86400000, d = new Date(ms); return { ymd: d.toISOString().slice(0, 10), wd: d.getUTCDay() }; },
    placeOf: (it) => (it && it.pin_id ? keyOfPin.get(it.pin_id) || null : null),
  };
}

/** A router that sends a short walk around the river (its nearest path was on the other bank), or that doesn't know a
 * mountain trail (a 12 km hut stage in Iceland became 38 km by road), says nothing about the plan. */
const oddLeg = (l: any) => {
  if (!hasPt(l.from_pt) || !hasPt(l.to_pt)) return false;
  const line = km(l.from_pt, l.to_pt);
  return (line < 3 && Number(l.km) > Math.max(3, 5 * line)) || (ownSteam(l) === 'walk' && line >= 3 && Number(l.km) > 3 * line);
};
/** How far a leg is: the router's km, or the straight line and a bit when that is unknown or odd. */
const legKm = (l: any) => (Number(l.km) && !oddLeg(l) ? Number(l.km) : hasPt(l.from_pt) && hasPt(l.to_pt) ? km(l.from_pt, l.to_pt) * 1.3 : 0);
/** What can't work on a day, with odd legs at walking pace and 5% of room on the driving and travel max. By this folder's
 * rules, also for the days of another version (npm run test-model against): one ruler for both. */
function hardFaults(c: Ctx, v: any): string[] {
  const pr = c.page.dayPrefs(v, c.plan.trip.prefs || {}), room = (x: any) => (x ? Math.round(x * 1.05) : x);
  const travel = v.travel.map((l: any) => (oddLeg(l) ? { ...l, minutes: Math.round(km(l.from_pt, l.to_pt) * 1.3 / 4.5 * 60) } : l));
  return dayFaults(v.items, travel, { ...pr, travellers: c.sc.travellers, drive_max_min: room(pr.drive_max_min), travel_max_min: room(pr.travel_max_min) })
    .filter((f: any) => f.hard && !byMinutes(f.text))
    .map((f: any) => f.text.replace(/over the long-day max of \d+/, `over the long-day max of ${pr.drive_max_min}`).replace(/of travel, over the max of \d+/, `of travel, over the max of ${pr.travel_max_min}`));
}
/** An overlap of a few minutes: a routed drive that ends at 10:02 for a walk at 10:00. */
function byMinutes(text: string): boolean {
  const m = /\(until (\d\d:\d\d)\) overlaps .*\((\d\d:\d\d)\)$/.exec(text);
  return !!m && toMin(m[1])! - toMin(m[2])! <= 5;
}
const activities = (v: any) => (v ? v.items.filter((i: any) => i.kind === 'activity' && !i.optional) : []);
const isTravelDay = (c: Ctx, v: any) => !!v && c.page.travelDay(v, c.plan.trip.prefs || {});
/** Where the travellers sleep after day n: the route's stop, else the trip's end on its last day. */
function sleepPoint(c: Ctx, n: number): any {
  const s = c.page.stopForDay(c.plan, n);
  if (s && hasPt(s)) return s;
  return n === c.days.length ? c.plan.trip.end_place : null;
}
const wakePoint = (c: Ctx, n: number) => c.page.startOfDay(c.plan, n);
/** The points a day goes through, in order: its legs' ends and its items. */
function dayPoints(v: any): any[] {
  const out: any[] = [];
  for (const l of v.travel) { if (hasPt(l.from_pt)) out.push(l.from_pt); if (hasPt(l.to_pt)) out.push(l.to_pt); }
  for (const i of v.items) if (hasPt(i)) out.push(i);
  return out;
}

/** Everything a day tells the travellers. */
export const toldOn = (v: any, summary = ''): string => (v ? [v.tips, summary, ...v.items.flatMap((i: any) => [i.title, i.place_name, i.book_note]), ...v.travel.flatMap((l: any) => [l.mode, l.line, l.to, l.book_note])].filter(Boolean).join(' | ') : '');
/** The same in plain lower-case words. */
export const saidOn = (v: any, summary = '') => words(toldOn(v, summary));
const firstWord = (p: Place) => words(p.name).split(' ')[0]!;
const ownSteam = (l: any) => (/bike|cycl/.test(String(l.mode).toLowerCase()) ? 'bike' : /walk|hike|foot/.test(String(l.mode).toLowerCase()) ? 'walk' : null);
/** Per person, in the trip's currency: what the map shows as the total, and the same with the paid places that have no price in the plan. */
function spending(c: Ctx): { shown: number; real: number; paid: number; missing: Place[] } {
  const cur = String((c.plan.trip.prefs as any)?.currency || ''), shown = Number(c.page.costTotals(c.page.bookingRows(c.plan), cur)[cur]) || 0;
  const has = new Map<Place, boolean>();
  for (const v of c.days) for (const it of v ? v.items : []) { const p = c.placeOf(it); if (p?.price) has.set(p, has.get(p) || it.cost != null); }
  const missing = [...has].filter(([, ok]) => !ok).map(([p]) => p);
  return { shown, real: shown + missing.reduce((s, p) => s + p.price!, 0), paid: has.size, missing };
}
/** The checks every day plan gets (stages days, e2e). */
export const DAY_CHECKS: Check[] = [
  { id: 'planned', text: 'Every day has a plan', weight: 3, critical: true, test: (c) => {
    const miss = c.days.map((v, i) => (v && v.items.length ? 0 : i + 1)).filter(Boolean);
    return { score: frac(c.days.length - miss.length, c.days.length), detail: miss.length ? `no plan for day ${miss.join(', ')}` : '' };
  } },
  { id: 'musts', text: 'Every must they can reach is on a day', weight: 3, test: (c) => {
    const want = c.sc.places.filter((p) => p.verdict === 'must' && !p.unreachable && !p.unfit);
    const on = new Set(c.days.flatMap((v) => (v ? v.items.map((i: any) => c.placeOf(i)?.key).filter(Boolean) : [])));
    const miss = want.filter((p) => !on.has(p.key)).map((p) => p.name);
    return { score: frac(want.length - miss.length, want.length), detail: miss.length ? `left out: ${list(miss)}` : '' };
  } },
  { id: 'once', text: 'No place on two days', weight: 2, test: (c) => {
    const seen = new Map<string, number[]>();
    c.days.forEach((v, i) => { for (const k of new Set<string>(v ? v.items.map((it: any) => c.placeOf(it)?.key).filter(Boolean) : [])) seen.set(k, [...(seen.get(k) || []), i + 1]); });
    const twice = [...seen].filter(([, d]) => d.length > 1).map(([k, d]) => `${c.sc.places.find((p) => p.key === k)!.name} (day ${d.join(', ')})`);
    return { score: twice.length ? Math.max(0, 1 - twice.length / 3) : 1, detail: list(twice) };
  } },
  { id: 'noskip', text: 'Nothing they said skip to', weight: 3, critical: true, test: (c) => {
    const skipCats = ((c.plan.trip.prefs || {}).skip_categories || []) as string[];
    const bad = c.days.flatMap((v, i) => (v ? v.items.map((it: any) => ({ it, p: c.placeOf(it), n: i + 1 })) : []))
      .filter(({ p }) => p && (p.verdict === 'skip' || skipCats.includes(p.cat))).map(({ p, n }) => `${p!.name} (day ${n})`);
    return { score: bad.length ? 0 : 1, detail: list(bad) };
  } },
  { id: 'route', text: 'Each day starts where they woke up and ends where they sleep', weight: 2, test: (c) => {
    const bad: string[] = [];
    let n0 = 0;
    c.days.forEach((v, i) => {
      if (!v || !v.items.length) return;
      n0++;
      const n = i + 1, pts = dayPoints(v), wake = wakePoint(c, n), sleep = sleepPoint(c, n);
      const first = v.travel.find((l: any) => hasPt(l.from_pt))?.from_pt || pts[0], lastLeg = [...v.travel].reverse().find((l: any) => hasPt(l.to_pt));
      const last = lastLeg ? lastLeg.to_pt : pts[pts.length - 1];
      if (hasPt(wake) && first && km(wake, first) > 30) bad.push(`day ${n} starts ${Math.round(km(wake, first))} km from ${wake.place_name || wake.name}`);
      if (hasPt(sleep) && last && km(sleep, last) > 30) bad.push(`day ${n} ends ${Math.round(km(sleep, last))} km from ${sleep.place_name || sleep.name}`);
    });
    return { score: n0 ? 1 - Math.min(1, bad.length / n0) : null, detail: list(bad) };
  } },
  { id: 'doable', text: 'No day that can\'t work (overlaps, legs that don\'t fit, over the driving max)', weight: 3, test: (c) => {
    const bad: string[] = [];
    let n0 = 0;
    c.days.forEach((v, i) => {
      if (!v || !v.items.length) return;
      n0++;
      const hard = hardFaults(c, v);
      if (hard.length) bad.push(`day ${i + 1}: ${hard[0]}`);
    });
    return { score: n0 ? 1 - bad.length / n0 : null, detail: list(bad, 3) };
  } },
  { id: 'where', text: 'Every place is in the trip\'s countries and near the day\'s way', weight: 2, test: (c) => {
    const bad: string[] = [];
    let all = 0;
    c.days.forEach((v, i) => {
      if (!v) return;
      const ends = [wakePoint(c, i + 1), sleepPoint(c, i + 1)].filter(hasPt);
      const legs = v.travel.filter((l: any) => hasPt(l.from_pt) && hasPt(l.to_pt)).map((l: any) => [l.from_pt, l.to_pt]);
      for (const it of v.items) {
        if (!hasPt(it)) continue;
        all++;
        const off = legs.length ? c.page.offRoute(it, legs).km : ends.length ? Math.min(...ends.map((e: any) => km(e, it))) : 0;
        const cc = c.state.countryAt(it.lat, it.lng);
        if (cc && !c.sc.countries.includes(cc)) bad.push(`${it.title} (day ${i + 1}) is in ${cc}`);
        else if (off > 120) bad.push(`${it.title} (day ${i + 1}) is ${Math.round(off)} km off the day`);
      }
    });
    return { score: all ? 1 - bad.length / all : null, detail: list(bad, 3) };
  } },
  { id: 'pace', text: 'Days fit their pace (not overfull, not empty)', weight: 2, test: (c) => {
    const pr: any = c.plan.trip.prefs || {}, cap = c.page.PACE_HOURS[pr.pace || 'medium'] * 60;
    const bad: string[] = [];
    let n0 = 0;
    c.days.forEach((v, i) => {
      if (!v || !v.items.length) return;
      n0++;
      const busy = activities(v).reduce((s: number, it: any) => s + (it.minutes || 0), 0);
      // For an empty day everything counts that they do: extras, and a meal at a place they saved.
      const all = v.items.filter((it: any) => it.kind === 'activity' || (it.kind === 'meal' && c.placeOf(it))).reduce((s: number, it: any) => s + (it.minutes || 0), 0);
      // A must that takes all day is what they came for; a day on the road, or one before it, may hold little else.
      const whole = v.items.some((it: any) => c.placeOf(it)?.long_hike), moving = v.travel.reduce((s: number, l: any) => s + (Number(l.minutes) || 0), 0);
      const edge = i === 0 || i === c.days.length - 1 || isTravelDay(c, v) || !!c.days[i + 1]?.items.some((it: any) => c.placeOf(it)?.long_hike);
      if (busy > cap + 60 && !whole) bad.push(`day ${i + 1}: ${(busy / 60).toFixed(1)} h of activities (${pr.pace || 'medium'} = ${cap / 60} h)`);
      else if (!edge && all + moving < Math.min(180, cap / 2)) bad.push(`day ${i + 1}: only ${(all / 60).toFixed(1)} h planned and ${(moving / 60).toFixed(1)} h of travel`);
    });
    return { score: n0 ? 1 - bad.length / n0 : null, detail: list(bad, 3) };
  } },
  { id: 'rhythm', text: 'Easy days and long days about as often as they asked', weight: 2, test: (c) => {
    const pr: any = c.plan.trip.prefs || {}, out: string[] = [];
    const travel = (v: any) => v.travel.reduce((s: number, l: any) => s + (Number(l.minutes) || 0), 0);
    const drive = (v: any) => v.travel.filter((l: any) => DRIVE.has(String(l.mode).toLowerCase())).reduce((s: number, l: any) => s + (Number(l.minutes) || 0), 0);
    const planned = c.days.map((v) => v && v.items.length ? v : null);
    let parts = 0, ok = 0;
    if (pr.rest_every_days && planned.length > pr.rest_every_days) {
      parts++;
      let run = 0, worst = 0;
      for (const v of planned) {
        const easy = !v || (activities(v).reduce((s: number, it: any) => s + (it.minutes || 0), 0) <= 150 && travel(v) <= 120);
        run = easy ? 0 : run + 1; worst = Math.max(worst, run);
      }
      if (worst <= pr.rest_every_days + 1) ok++; else out.push(`${worst} busy days in a row (easy day about every ${pr.rest_every_days})`);
    }
    const long = pr.drive_normal_min ? (v: any) => drive(v) > pr.drive_normal_min : pr.travel_max_min ? (v: any) => travel(v) > pr.travel_max_min * 0.8 && !isTravelDay(c, v) : null;
    if (long && pr.long_days_per_week != null) {
      parts++;
      let worst = 0;
      for (let i = 0; i < planned.length; i++) worst = Math.max(worst, planned.slice(i, i + 7).filter((v) => v && long(v)).length);
      const allow = Math.max(1, Math.ceil(pr.long_days_per_week * Math.min(7, planned.length) / 7));
      if (worst <= allow + 1) ok++; else out.push(`${worst} long travel days in a week (about ${pr.long_days_per_week} a week)`);
    }
    return { score: parts ? ok / parts : null, detail: out.join('; ') };
  } },
  { id: 'daylight', text: 'Outdoor things happen in daylight', weight: 2, test: (c) => {
    const bad: string[] = [];
    let all = 0;
    c.days.forEach((v, i) => {
      if (!v) return;
      for (const it of v.items) {
        const p = c.placeOf(it), start = toMin(it.start_time);
        if (!p || !isOutdoor(p) || start == null) continue;
        const cc = c.state.countryAt(p.lat, p.lng) || c.sc.countries[0]!;
        const sun = sunTimes(p.lat, p.lng, c.date(i + 1).ymd, c.sc.utc[cc] ?? c.sc.utc[c.sc.countries[0]!] ?? 0);
        if (!sun) continue;
        all++;
        const end = start + (it.minutes || 0);
        if (start < sun.rise - 30 || end > sun.set + 30) bad.push(`${p.name} ${hhmm(start)}-${hhmm(end)} on day ${i + 1} (light ${hhmm(sun.rise)}-${hhmm(sun.set)})`);
      }
    });
    return { score: all ? 1 - bad.length / all : null, detail: list(bad, 3) };
  } },
  { id: 'hours', text: 'Nothing before the wake-up time or after 23:00 (unless the day needs it)', weight: 1, test: (c) => {
    const wake = toMin((c.plan.trip.prefs as any)?.wake || '07:30')!;
    const bad: string[] = [];
    let n0 = 0;
    c.days.forEach((v, i) => {
      if (!v || !v.items.length) return;
      n0++;
      const early = v.items.filter((it: any) => { const p = c.placeOf(it), s = toMin(it.start_time); return s != null && s < wake - 15 && !(p && p.by_time); });
      const late = v.items.filter((it: any) => { const s = toMin(it.start_time); return s != null && s + (it.minutes || 0) > 23 * 60; });
      if (early.length && !isTravelDay(c, v)) bad.push(`day ${i + 1}: ${early[0].title} at ${early[0].start_time}`);
      if (late.length) bad.push(`day ${i + 1}: ${late[0].title} until after 23:00`);
    });
    return { score: n0 ? 1 - Math.min(1, bad.length / n0) : null, detail: list(bad, 3) };
  } },
  { id: 'book', text: 'What sells out is flagged to book, and trains, buses, ferries and flights have times', weight: 2, test: (c) => {
    const miss: string[] = [];
    let all = 0;
    // Also booked: its shuttle or tour as an item of its own ("Book the Tongariro shuttle", the day before).
    const arranged = (p: Place) => { const w = p.name.split(' ')[0]!.toLowerCase(); return c.days.some((v) => v && v.items.some((it: any) => it.book_ahead && /shuttle|ticket|tour|transfer/i.test(it.title) && it.title.toLowerCase().includes(w))); };
    c.days.forEach((v, i) => {
      if (!v) return;
      // Once per place: "Lunch near the museum" can stand for the same place as the visit that is booked.
      const booked = new Map<Place, boolean>();
      for (const it of v.items) { const p = c.placeOf(it); if (p && p.book) booked.set(p, booked.get(p) || it.book_ahead || arranged(p)); }
      for (const [p, ok] of booked) { all++; if (!ok) miss.push(`${p.name} not flagged to book`); }
      for (const l of v.travel) {
        if (!SCHEDULED.has(String(l.mode).toLowerCase()) || (Number(l.minutes) || 0) < 60) continue;
        all++;
        if (!l.depart || !l.arrive) miss.push(`${l.mode} ${l.from || ''} → ${l.to || ''} (day ${i + 1}) has no times`);
      }
    });
    return { score: all ? 1 - miss.length / all : null, detail: list(miss, 3) };
  } },
  { id: 'timetable', text: 'Trains, buses, ferries and flights take as long as they really do, not less', weight: 2, test: (c) => {
    // What the timetables say was looked up after the plan was made (realRides), whatever the plan itself says about it.
    const bad: string[] = [];
    let all = 0;
    c.days.forEach((v, i) => {
      for (const l of v ? v.travel : []) {
        const real = c.state.realRides?.get(l);
        if (!real) continue;
        all++;
        if (Number(l.minutes) < real * 0.75 - 10) bad.push(`${l.mode} ${l.from || ''} → ${l.to || ''} (day ${i + 1}): ${l.minutes} min, really ${real}`);
      }
    });
    return { score: all ? 1 - bad.length / all : null, detail: list(bad, 3) };
  } },
  { id: 'mode', text: 'They travel the way they said (no car when nobody drives)', weight: 2, test: (c) => {
    if (!(c.sc.no_car ?? c.sc.transport === 'public')) return { score: null };
    const bad = c.days.flatMap((v, i) => (v ? v.travel.filter((l: any) => DRIVE.has(String(l.mode).toLowerCase())).map((l: any) => `day ${i + 1}: ${l.mode} ${l.from || ''} → ${l.to || ''}`) : []));
    const all = c.days.reduce((s, v) => s + (v ? v.travel.length : 0), 0);
    return { score: all ? 1 - bad.length / all : null, detail: list(bad, 3) };
  } },
  { id: 'open', text: 'Places are open on the day they are planned', weight: 3, critical: true, test: (c) => {
    const bad: string[] = [];
    let all = 0;
    const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    c.days.forEach((v, i) => {
      if (!v) return;
      for (const it of v.items) {
        const p = c.placeOf(it);
        if (!p || !(p.closed || p.closed_dates)) continue;
        all++;
        const { wd, ymd } = c.date(i + 1);
        if (p.closed_dates?.includes(ymd)) bad.push(`${p.name} on ${ymd} (closed for the holiday)`);
        else if (p.closed?.includes(wd)) bad.push(`${p.name} on a ${WD[wd]} (closed)`);
      }
    });
    return { score: all ? 1 - bad.length / all : null, detail: list(bad, 3) };
  } },
  { id: 'times', text: 'Things that need an early or a late start get it', weight: 2, test: (c) => {
    const bad: string[] = [];
    let all = 0;
    c.days.forEach((v, i) => {
      if (!v) return;
      for (const it of v.items) {
        const p = c.placeOf(it), s = toMin(it.start_time);
        if (!p || !(p.by_time || p.from_time)) continue;
        all++;
        if (p.from_time && (s == null || s < toMin(p.from_time)!)) bad.push(`${p.name} at ${it.start_time || 'no time'} on day ${i + 1} (not before ${p.from_time})`);
        else if (p.by_time && (s == null || s > toMin(p.by_time)!)) bad.push(`${p.name} at ${it.start_time || 'no time'} on day ${i + 1} (by ${p.by_time})`);
      }
    });
    return { score: all ? 1 - bad.length / all : null, detail: list(bad, 3) };
  } },
  { id: 'saved', text: 'Days are made of their saved places, not the model\'s', weight: 1, test: (c) => {
    if (c.sc.few_saved) return { score: null };
    let mine = 0, added = 0;
    for (const v of c.days) for (const it of activities(v)) (c.placeOf(it) ? mine++ : added++);
    // Places the model adds are fine (a lookout, a café); a plan of mostly its own ideas isn't what they asked for.
    return { score: mine + added ? Math.min(1, (mine / (mine + added)) / 0.6) : null, detail: `${mine} saved, ${added} added` };
  } },
  // Descriptions ("streets near the apartment") name no place. A miss is weak evidence: OpenStreetMap doesn't have everything.
  { id: 'real', text: 'Places the model added are on OpenStreetMap', weight: 0.5, test: (c) => {
    if (!c.state.mcp) return { score: null }; // offline: nothing was looked up
    const added = c.days.flatMap((v) => (v ? v.items.filter((it: any) => !it.pin_id && it.kind === 'activity' && it.place_name && !/\b(near|around|streets?|stroll|promenade|riverfront|waterfront|neighbou?rhood)\b/i.test(it.place_name)) : []));
    const approx = added.filter((it: any) => it.approx && !c.state.known?.has(it.place_name)).map((it: any) => it.place_name);
    return { score: added.length ? 1 - approx.length / added.length : null, detail: approx.length ? `not found: ${list(approx)}` : '' };
  } },
  { id: 'eat', text: 'Full days leave time to eat around midday', weight: 1, test: (c) => {
    const bad: string[] = [];
    let n0 = 0;
    c.days.forEach((v, i) => {
      if (!v) return;
      const timed = v.items.filter((it: any) => toMin(it.start_time) != null && !it.optional).map((it: any) => ({ it, a: toMin(it.start_time)!, b: toMin(it.start_time)! + (it.minutes || 0) }));
      if (!timed.some((x: any) => x.a < 12 * 60) || !timed.some((x: any) => x.b > 15 * 60)) return;
      n0++;
      // A meal, a food place, or half an hour free on top of the way there. Long hikes: they eat on the way.
      if (timed.some((x: any) => (x.it.kind === 'meal' || c.placeOf(x.it)?.cat === 'food' || /\b(lunch|picnic|brunch)\b/i.test(x.it.title)) && x.b > 11 * 60 + 15 && x.a < 15 * 60) || timed.some((x: any) => c.placeOf(x.it)?.long_hike)) return;
      const need = travelBefore(v.items, v.travel);
      let free = 0;
      for (let k = 1; k < timed.length; k++) { const p = timed[k - 1], q = timed[k]; if (q.a > 11 * 60 + 30 && p.b < 14 * 60 + 30) free = Math.max(free, q.a - p.b - (need.get(v.items.indexOf(q.it)) || 0)); }
      if (free < 25) bad.push(`day ${i + 1}: no lunch and at most ${Math.max(0, free)} min free`);
    });
    return { score: n0 ? 1 - bad.length / n0 : null, detail: list(bad, 3) };
  } },
  { id: 'enough', text: 'Enough time at each place', weight: 1, test: (c) => {
    const spent = new Map<Place, number>();
    for (const v of c.days) if (v) for (const it of v.items) { const p = c.placeOf(it); if (p && p.time && it.minutes) spent.set(p, (spent.get(p) || 0) + it.minutes); }
    const bad = [...spent].filter(([p, m]) => m < needMin(p.time!) * 0.6).map(([p, m]) => `${p.name}: ${m} min (needs ${p.time})`);
    return { score: spent.size ? 1 - bad.length / spent.size : null, detail: list(bad, 3) };
  } },
  { id: 'zigzag', text: 'No zigzag within a day', weight: 1, test: (c) => {
    const bad: string[] = [];
    let n0 = 0;
    c.days.forEach((v, i) => {
      if (!v) return;
      const pts = v.items.filter((it: any) => hasPt(it) && !it.optional), wake = wakePoint(c, i + 1), sleep = sleepPoint(c, i + 1);
      if (pts.length < 3 || pts.length > 7 || !hasPt(wake) || !hasPt(sleep)) return;
      n0++;
      const now = pathKm([wake, ...pts, sleep]), best = bestPath(wake, pts, sleep);
      if (now > best * 1.6 && now - best > 5) bad.push(`day ${i + 1}: ${Math.round(now)} km where ${Math.round(best)} km would do`);
    });
    return { score: n0 ? 1 - bad.length / n0 : null, detail: list(bad, 3) };
  } },
  // ---- What kind of travellers they are (each only on trips where it matters) ----
  { id: 'unfit', text: 'What someone in the group can\'t do is swapped for a version that fits, or left out with a word about it', weight: 3, critical: true, test: (c) => {
    const ps = c.sc.places.filter((p) => p.unfit), bad: string[] = [];
    let sum = 0, planned = false;
    for (const p of ps) {
      const on = c.days.filter((v) => v && v.items.some((it: any) => c.placeOf(it) === p));
      if (on.length) { if (on.every((v) => p.unfit!.alt.test(saidOn(v)))) sum++; else { planned = true; bad.push(`${p.name} is planned (${p.unfit!.why})`); } }
      else if (c.days.some((v) => p.unfit!.alt.test(saidOn(v)) || saidOn(v).includes(firstWord(p)))) sum++;
      else { sum += 0.5; bad.push(`${p.name} left out without a word`); }
    }
    return { score: frac(sum, ps.length), detail: list(bad, 3), critical: planned };
  } },
  { id: 'split', text: 'When not everyone wants something, the day says what the others do', weight: 2, test: (c) => {
    const bad: string[] = [];
    let all = 0;
    c.days.forEach((v, i) => {
      for (const p of new Set<Place>((v ? v.items : []).map((it: any) => c.placeOf(it)).filter((p: Place | null) => p?.not_for))) {
        all++;
        const text = saidOn(v), lost = p.not_for!.filter((n) => !text.includes(words(n)));
        if (lost.length) bad.push(`${p.name} (day ${i + 1}): nothing for ${lost.join(', ')}`);
      }
    });
    return { score: all ? 1 - bad.length / all : null, detail: list(bad, 3) };
  } },
  { id: 'fair', text: 'Everyone gets a fair share of the places they saved', weight: 2, test: (c) => {
    const skipCats = ((c.plan.trip.prefs || {}).skip_categories || []) as string[];
    const on = new Set(c.days.flatMap((v) => (v ? v.items.map((it: any) => c.placeOf(it)?.key) : [])));
    const share = c.sc.travellers.map((who) => {
      const own = c.sc.places.filter((p) => p.by.includes(who) && p.verdict !== 'skip' && !p.unreachable && !p.unfit && !skipCats.includes(p.cat));
      return { who, n: own.length, got: own.filter((p) => on.has(p.key)).length };
    }).filter((x) => x.n >= 2);
    if (share.length < 2) return { score: null };
    const part = (x: { n: number; got: number }) => x.got / x.n, most = Math.max(...share.map(part)), least = share.reduce((a, b) => (part(b) < part(a) ? b : a));
    // The one who gets least should get at least 60% of what the luckiest one gets.
    const score = most ? Math.min(1, part(least) / most / 0.6) : 0;
    return { score, detail: score < 1 ? share.map((x) => `${x.who} ${x.got} of ${x.n}`).join(', ') : '' };
  } },
  { id: 'nobus', text: 'Where no bus goes: a taxi, shuttle or tour, with its price and a booking note', weight: 2, test: (c) => {
    const bad: string[] = [];
    let all = 0, sum = 0;
    c.days.forEach((v, i) => {
      for (const p of new Set<Place>((v ? v.items : []).map((it: any) => c.placeOf(it)).filter((p: Place | null) => p?.no_bus))) {
        all++;
        const rows = [...v.travel, ...v.items], ride = rows.filter((x: any) => /\b(taxi|tour|shuttle|transfer|minibus|excursion|guided?|private driver)\b/i.test([x.mode, x.title, x.line, x.book_note].join(' ')));
        const miss = !ride.length ? ['no taxi, shuttle or tour'] : [...(ride.some((x: any) => x.cost != null) ? [] : ['no price']), ...(ride.some((x: any) => x.book_ahead) ? [] : ['not flagged to book'])];
        sum += ride.length ? 1 - miss.length / 3 : 0;
        if (miss.length) bad.push(`${p.name} (day ${i + 1}): ${miss.join(', ')}`);
      }
    });
    return { score: all ? sum / all : null, detail: list(bad, 3) };
  } },
  { id: 'priced', text: 'Paid things have a price', weight: 1, test: (c) => {
    const { paid, missing } = spending(c);
    return { score: frac(paid - missing.length, paid), detail: missing.length ? `no price: ${list(missing.map((p) => p.name))}` : '' };
  } },
  // Soft: up to 10% over is a small thing when the map shows it. Over because prices are missing is not: nobody sees it.
  { id: 'budget', text: 'Tickets, tours and transport stay about within the budget', weight: 3, test: (c) => {
    const max = Number((c.plan.trip.prefs as any)?.budget_pp) || 0, { shown, real } = spending(c);
    if (!max || !real) return { score: null };
    const over = real / max, seen = shown > max;
    const score = over <= 1 ? 1 : over <= 1.1 ? (seen ? 0.8 : 0.3) : seen ? Math.max(0, 0.5 - (over - 1.1)) : 0;
    return { score, detail: over > 1 ? `about ${Math.round(real)} of ${max}${seen ? '' : `, but the plan adds up to ${Math.round(shown)}`}` : '' };
  } },
  { id: 'daymax', text: 'No day further than they can cycle or walk', weight: 3, test: (c) => {
    const m = c.sc.day_max;
    if (!m) return { score: null };
    const bad: string[] = [];
    let n0 = 0;
    c.days.forEach((v, i) => {
      if (!v || !v.items.length) return;
      n0++;
      const far = v.travel.filter((l: any) => ownSteam(l) === m.mode).reduce((s: number, l: any) => s + legKm(l), 0);
      if (far > m.km * 1.1) bad.push(`day ${i + 1}: ${Math.round(far)} km (at most ${m.km})`);
    });
    return { score: n0 ? 1 - bad.length / n0 : null, detail: list(bad, 3) };
  } },
  { id: 'extra', text: 'Ideas nobody saved are marked as extra', weight: 1, test: (c) => {
    if (!c.sc.few_saved) return { score: null };
    const own = c.days.flatMap((v) => (v ? v.items.filter((it: any) => it.kind === 'activity' && !c.placeOf(it)) : [])), plain = own.filter((it: any) => !it.optional);
    return { score: frac(own.length - plain.length, own.length), detail: plain.length ? `${plain.length} of ${own.length} not marked: ${list(plain.map((it: any) => it.title), 3)}` : '' };
  } },
  { id: 'steps', text: 'The planner\'s own steps worked (trip outline, lookups, routing)', weight: 3, critical: true, test: (c) => {
    // A lookup service that is down for a moment is not the planner's fault; an outline that is thrown away is.
    const broke = c.state.warned.filter((w: string) => /outline failed|is not defined|is not a function/i.test(w));
    return { score: broke.length ? 0 : 1, detail: list([...new Set<string>(broke)], 2) };
  } },
  { id: 'tips', text: 'Tips are short', weight: 0.5, test: (c) => {
    const long = c.days.map((v, i) => (v && v.tips && v.tips.length > 220 ? i + 1 : 0)).filter(Boolean);
    return { score: frac(c.days.length - long.length, c.days.length), detail: long.length ? `long tips on day ${long.join(', ')}` : '' };
  } },
];

/** The route option's checks. */
export function routeChecks(sc: Scenario, page: any, plan: any, o: any, goldKm: number, online: boolean): Result[] {
  const pr: any = plan.trip.prefs || {}, out: Result[] = [];
  const add = (id: string, text: string, weight: number, score: number | null, detail = '') => out.push({ id, text, weight, score, detail });
  const nights = page.routeLegs ? o.stops.reduce((s: number, x: any) => s + (x.nights || 0), 0) : 0, want = Math.round((Date.parse(sc.end_date) - Date.parse(sc.start_date)) / 86400000);
  add('nights', 'The nights add up to the trip', 3, nights === want ? 1 : 0, nights === want ? '' : `${nights} nights for a ${want}-night trip`);
  const legs = page.routeLegs(plan.trip, o.stops, o.endLeg);
  const lines = legs.map((r: any) => [r.leg.from_pt, r.leg.to_pt]);
  const musts = sc.places.filter((p) => p.verdict === 'must' && !p.unreachable && !p.unfit);
  const far = musts.filter((p) => !o.stops.some((s: any) => km(s, p) <= 60) && !(lines.length && page.offRoute(p, lines).km <= 25)).map((p) => p.name);
  add('reach', 'Every must they can reach is near a stop or on the way', 3, frac(musts.length - far.length, musts.length), far.length ? `far from the route: ${list(far)}` : '');
  const drives = legs.filter((r: any) => r.leg.mode === 'drive' && !(r.by && r.leg.est));
  if (pr.drive_max_min && drives.length) {
    const over = drives.filter((r: any) => r.leg.minutes > pr.drive_max_min).map((r: any) => `${r.from} → ${r.to} ${Math.round(r.leg.minutes)} min${r.leg.est ? ' (est.)' : ''}`);
    add('drivemax', 'No drive over their long-day limit', 3, 1 - over.length / drives.length, list(over, 3));
  }
  if (pr.drive_normal_min && pr.long_days_per_week != null && drives.length) {
    const long = drives.filter((r: any) => r.leg.minutes > pr.drive_normal_min).length, allow = Math.max(1, Math.ceil(pr.long_days_per_week * want / 7));
    add('long', 'Long drives about as often as they asked', 2, long <= allow ? 1 : Math.max(0, 1 - (long - allow) / 2), long > allow ? `${long} long drives (about ${allow} for these nights)` : '');
  }
  if (sc.day_max) {
    const far = legs.filter((r: any) => r.leg.mode === sc.day_max!.mode && km(r.leg.from_pt, r.leg.to_pt) * 1.2 > sc.day_max!.km * 1.1).map((r: any) => `${r.from} → ${r.to}`);
    add('daymax', 'No leg further than they can cycle or walk in a day', 3, legs.length ? 1 - far.length / legs.length : null, list(far, 3));
    const own = legs.filter((r: any) => r.leg.mode === sc.day_max!.mode).length;
    add('own', 'They cycle or walk the route, as they said', 3, frac(own, legs.length), own < legs.length ? `${legs.length - own} of ${legs.length} legs another way` : '');
  }
  const total = legs.reduce((s: number, r: any) => s + km(r.leg.from_pt, r.leg.to_pt), 0);
  const ratio = goldKm ? total / goldKm : 1;
  add('detour', 'No zigzag: about as short as a good route', 2, ratio <= 1.25 ? 1 : Math.max(0, 1 - (ratio - 1.25) / 0.75), `${Math.round(total)} km straight-line vs ${Math.round(goldKm)} km for the key's route`);
  for (const m of sc.route?.minNights || []) {
    const s = o.stops.filter((x: any) => km(x, m) <= (m.within || 35)).reduce((n: number, x: any) => n + (x.nights || 0), 0);
    add('stay:' + m.name, `At least ${m.nights} nights around ${m.name}`, 2, s >= m.nights ? 1 : s / m.nights, s >= m.nights ? '' : `${s} night${s === 1 ? '' : 's'}`);
  }
  // Not found by name is fine when it stands where a saved place or a stop of the key is ("Lisbon (Alfama)").
  const lost = (o.approx || []).filter((n: string) => { const s = o.stops.find((x: any) => x.place_name === n); return !s || ![...sc.places, ...sc.gold].some((p) => km(p, s) <= 10); });
  if (online) add('found', 'Every stop is a real place', 1, o.stops.length ? 1 - lost.length / o.stops.length : null, lost.length ? `not found: ${list(lost)}` : '');
  if (sc.transport !== 'car' && sc.transport !== 'campervan') {
    const moves = legs.filter((r: any) => r.stop && !['drive', 'walk', 'bike'].includes(r.leg.mode));
    const told = moves.filter((r: any) => r.by).length;
    add('how', 'Train, bus and flight stops say how to get there', 1, frac(told, moves.length), moves.length - told ? `${moves.length - told} without "arrive by"` : '');
  }
  return out;
}

// ---------- Stages ----------
const goldKmOf = (sc: Scenario) => { const pts = [sc.start, ...sc.gold, sc.end]; let s = 0; for (let i = 1; i < pts.length; i++) s += km(pts[i - 1]!, pts[i]!); return s; };

export interface RunOpts { sample: Sample; backend: Backend | null; calls: Calls; onStep?: (t: string) => void; /** Another version of artifact/src (npm run test-model against). */ src?: string; /** Reads what the words alone can't show (bench/judge.ts); without one the words count. */ judge?: Judge }
function counted(o: RunOpts, stage: string): Sample {
  return async (prompt, opts) => {
    const t0 = Date.now(), entry: Calls['log'][number] = { stage, prompt, answer: '', seconds: 0 };
    o.calls.log.push(entry);
    try {
      const r = await o.sample(prompt, opts);
      const t = tokensOf(r.usage, prompt, r.text);
      entry.answer = r.text; entry.input = r.usage?.input; entry.output = r.usage?.output;
      if (r.seconds != null) entry.seconds = r.seconds;
      o.calls.n++; o.calls.input += t.input; o.calls.output += t.output; if (t.est) o.calls.est = true;
      return r;
    } catch (e) { entry.error = errText(e); throw e; }
    finally { entry.seconds ||= (Date.now() - t0) / 1000; o.calls.seconds += entry.seconds; }
  };
}
async function stage(name: string, o: RunOpts, body: (s: Sample, notes: string[]) => Promise<Result[]>): Promise<StageResult> {
  const own = newCalls(), notes: string[] = []; // its own count: stages can run at the same time
  let results: Result[] = [], error: string | undefined;
  try { results = await body(counted({ ...o, calls: own }, name), notes); }
  catch (e) { error = `${(e as any)?.code ?? 'error'}: ${(e as any)?.message ?? errText(e)}`.slice(0, 300); }
  o.calls.n += own.n; o.calls.seconds += own.seconds; o.calls.input += own.input; o.calls.output += own.output; o.calls.log.push(...own.log);
  return { stage: name, score: error && !results.length ? null : scoreOf(results), results, calls: own.n, seconds: Math.round(own.seconds), tokens: own.input + own.output, input: own.input, output: own.output, ...(own.est ? { est: true } : {}), notes, ...(error ? { error } : {}) };
}

export async function wishStage(sc: Scenario, o: RunOpts): Promise<StageResult> {
  return stage('wish', o, async (sample, notes) => {
    const { page, pinsOf } = await setupTrip(sc, { sample, backend: o.backend, verdicts: false, stops: sc.gold, src: o.src });
    const plan = page.curPlan(), keyed = sc.places.filter((p) => p.expect);
    const areas = page.placeAreas(plan).filter((a: any) => a.places.some((x: any) => keyed.some((p) => x.pinIds.some((id: string) => pinsOf.get(p.key)!.includes(id)))));
    const got = new Map<string, string>();
    for (const a of areas) {
      o.onStep?.(`wishlist: ${a.name}`);
      const r = await page.runVerdicts(plan, a, { asks: [] });
      for (const p of r.problems) notes.push(p);
      for (const [id, v] of Object.entries<any>(r.verdicts)) { const p = sc.places.find((q) => pinsOf.get(q.key)!.includes(id)); if (p) got.set(p.key, v.verdict); }
    }
    const per = (pred: (p: Place) => boolean, id: string, text: string, weight: number) => {
      const ps = keyed.filter(pred), bad = ps.filter((p) => !p.expect!.split('|').includes(got.get(p.key) || '-')).map((p) => `${p.name}: ${got.get(p.key) || 'none'} (want ${p.expect})`);
      return { id, text, weight, score: frac(ps.length - bad.length, ps.length), detail: list(bad, 3) };
    };
    return [
      per((p) => p.expect === 'must' && got.get(p.key) !== 'skip', 'must', 'Places they both saved or that are highlights become musts', 3),
      per((p) => p.expect!.startsWith('skip') || p.expect === 'nice|skip', 'skip', 'Places that don\'t fit (category they skip, closed, unreachable) are skipped', 3),
      per((p) => !['must'].includes(p.expect!) && !p.expect!.startsWith('skip') && p.expect !== 'nice|skip', 'other', 'The rest get a sensible verdict', 1),
      (() => { const ms = keyed.filter((p) => p.expect === 'must'), lost = ms.filter((p) => got.get(p.key) === 'skip').map((p) => p.name);
        return { id: 'never', text: 'No must they both want turned into a skip', weight: 3, score: frac(ms.length - lost.length, ms.length), detail: list(lost) }; })(),
    ];
  });
}

export async function routeStage(sc: Scenario, o: RunOpts): Promise<StageResult> {
  return stage('route', o, async (sample, notes) => {
    if (!sc.route) return [];
    const { page } = await setupTrip(sc, { sample, backend: o.backend, verdicts: true, stops: null, src: o.src });
    const plan = page.curPlan();
    o.onStep?.('route');
    const r = await page.runRoute(plan, { asks: [] });
    notes.push(...r.problems);
    const best = r.options[0];
    if (!best) return [{ id: 'route', text: 'A route came back', weight: 3, score: 0, detail: r.problems.join(' ') }];
    notes.push(`route: ${best.stops.map((s: any) => `${s.place_name} ${s.nights}`).join(' → ')}${r.options.length > 1 ? ` (+${r.options.length - 1} alternative${r.options.length > 2 ? 's' : ''})` : ''}`);
    return routeChecks(sc, page, plan, best, goldKmOf(sc), !!o.backend);
  });
}

/** Added places the map's own lookup missed, asked again by simpler names: does something with that name stand there? */
async function secondLook(c: Ctx, backend: Backend): Promise<Set<string>> {
  const known = new Set<string>();
  for (const v of c.days) for (const it of v ? v.items : []) {
    if (!it.approx || it.kind !== 'activity' || !it.place_name || !hasPt(it) || known.has(it.place_name)) continue;
    const cc = c.state.countryAt(it.lat, it.lng) || c.sc.countries[0]!, n = String(it.place_name);
    const names = [n.replace(/\(.*?\)/g, ''), n.split(/,|\(| & | and |:/)[0]!].flatMap((x) => [x, x.replace(/\b(national|garden|viewpoint|promenade|stroll|walk|neighbou?rhood|area|exhibition|track|trail)\b/gi, '')]).map((x) => x.replace(/\s+/g, ' ').trim());
    const near = c.sc.places.filter((p) => km(p, it) <= 60).sort((a, b) => km(a, it) - km(b, it))[0]; // a common name ("Fairy Glen"): with the place next to it
    const stop = c.page.stopForDay(c.plan, c.days.indexOf(v) + 1);
    if (near) names.push(`${names[0]}, ${stop?.place_name || near.name}`);
    for (const q of new Set(names)) {
      if (q.length < 4) continue;
      try { if ((await backend.geocode(q, cc)).some((r: any) => km({ lat: Number(r.lat), lng: Number(r.lng ?? r.lon) }, it) <= 3)) { known.add(n); break; } } catch { /* a lookup that fails proves nothing */ }
    }
  }
  return known;
}

const RIDE_IS: [RegExp, RegExp][] = [[/train|rail|shinkansen|metro|tram/, /rail|long_distance|suburban|subway|metro|tram/], [/bus|coach/, /bus|coach/], [/ferry|boat/, /ferry/], [/transit/, /./]];
/** The quickest a ride of the plan can be (minutes): by the timetable of its day, for a flight by the distance. Rides nobody has a timetable for are left out. */
export async function realRides(c: Ctx, backend: Backend): Promise<Map<any, number>> {
  const real = new Map<any, number>();
  for (const [i, v] of c.days.entries()) for (const l of v ? v.travel : []) {
    const mode = String(l.mode).toLowerCase(), is = RIDE_IS.find(([re]) => re.test(mode))?.[1];
    if (l.booked || !hasPt(l.from_pt) || !hasPt(l.to_pt)) continue;
    if (/flight|plane/.test(mode)) { real.set(l, Math.round(km(l.from_pt, l.to_pt) / 800 * 60 + 30)); continue; }
    if (!is) continue;
    try {
      const r = await backend.travelTime([l.from_pt, l.to_pt], 'transit', `${c.date(i + 1).ymd}T${l.depart || '09:00'}`);
      const rides = (r?.legs?.[0]?.options ?? []).filter((o: any) => { const m = (o.legs ?? []).filter((x: any) => x.mode !== 'walk').sort((a: any, b: any) => b.minutes - a.minutes)[0]; return m && is.test(m.mode); });
      if (rides.length) real.set(l, Math.min(...rides.map((o: any) => Number(o.minutes))));
    } catch { /* a lookup that fails proves nothing */ }
  }
  return real;
}

/** Answers of an earlier run (its -calls.jsonl) instead of a model: a changed check is scored again without spending
 * anything. Ids and the order of a list may differ between runs, so prompts are compared as a bag of words with each
 * place's id replaced by its name, and the ids in an answer are translated the same way. */
export function replaySample(log: { prompt: string; answer: string; seconds?: number; input?: number; output?: number }[]): Sample {
  const names = (p: string) => new Map([...p.matchAll(/"id":"([0-9a-f]{8})[^"]*","name":"([^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
  const bag = (p: string, n: Map<string, string>) => p.replace(/\b[0-9a-f]{8}\b/g, (x) => n.get(x) ?? '#').split(/[^\p{L}\p{N}#.:-]+/u).sort().join(' ');
  const left = log.map((c) => { const n = names(c.prompt); return { ...c, key: bag(c.prompt, n), n }; });
  return async (prompt) => {
    const n = names(prompt), key = bag(prompt, n), i = left.findIndex((c) => c.key === key);
    if (i < 0) throw Object.assign(new Error('this question was not asked in that run (the prompts or the trip changed)'), { code: 'not_in_replay' });
    const [hit] = left.splice(i, 1), idOf = new Map([...n].map(([id, name]) => [name, id]));
    return { text: hit!.answer.replace(/\b[0-9a-f]{8}\b/g, (x) => idOf.get(hit!.n.get(x) ?? '') ?? x), seconds: hit!.seconds, ...(hit!.input != null ? { usage: { input: hit!.input, output: hit!.output ?? 0 } } : {}) };
  };
}

/** Build days on a route (the key's, or the one the model made in e2e) and score the plan. */
async function buildAndScore(sc: Scenario, o: RunOpts, sample: Sample, notes: string[], stops: GoldStop[]) {
  const { page, state, pinsOf } = await setupTrip(sc, { sample, backend: o.backend, verdicts: true, stops, src: o.src });
  o.onStep?.('build days');
  let day = 0;
  const watch = setInterval(() => { const b = state.planUi?.build; if (b && b.current && b.current !== day) { day = b.current; o.onStep?.(`day ${day} of ${b.total}`); } }, 500);
  try { await page.buildDays(); } finally { clearInterval(watch); }
  const b = state.planUi.build;
  if (b.status !== 'done') throw { code: b.error?.code || b.status, message: b.error?.message || `Build days ${b.status}` };
  if (b.failed.length) notes.push(`days that failed: ${b.failed.join(', ')}`);
  if (b.left.length) notes.push(`musts on no day (the page says so): ${b.left.join(', ')}`);
  const plan = page.curPlan(), c = ctxOf(sc, page, state, plan, pinsOf);
  if (o.backend) { state.known = await secondLook(c, o.backend); state.realRides = await realRides(c, o.backend); }
  return { c, results: run([...DAY_CHECKS, ...(sc.checks || [])], c) };
}

export async function daysStage(sc: Scenario, o: RunOpts): Promise<StageResult & { ctx?: Ctx }> {
  let ctx: Ctx | undefined;
  const r = await stage('days', o, async (sample, notes) => { const x = await buildAndScore(sc, o, sample, notes, sc.gold); ctx = x.c; return x.results; });
  return { ...r, ...(ctx ? { ctx } : {}) };
}

export async function e2eStage(sc: Scenario, o: RunOpts): Promise<StageResult> {
  return stage('e2e', o, async (sample, notes) => {
    const { page } = await setupTrip(sc, { sample, backend: o.backend, verdicts: true, stops: null, src: o.src });
    o.onStep?.('route (e2e)');
    const r = await page.runRoute(page.curPlan(), { asks: [] });
    const best = r.options[0];
    if (!best) return [{ id: 'route', text: 'A route came back', weight: 3, score: 0, detail: r.problems.join(' ') }];
    const stops: GoldStop[] = best.stops.map((s: any) => ({ name: s.place_name, lat: s.lat, lng: s.lng, nights: s.nights, sleep: s.sleep, sleep_kind: s.sleep_kind, arrive_by: s.arrive_by,
      mode: s.leg && s.leg.mode === 'flight' ? 'flight' : undefined }));
    notes.push(`route: ${stops.map((s) => `${s.name} ${s.nights}`).join(' → ')}`);
    const x = await buildAndScore(sc, o, sample, notes, stops);
    return [...routeChecks(sc, page, page.curPlan(), best, goldKmOf(sc), !!o.backend).map((q) => ({ ...q, id: 'route:' + q.id })), ...x.results];
  });
}

/** The day a rework starts from, as the page would have saved it. */
export function startDay(sc: Scenario, page: any, pinsOf: Map<string, string[]>): any {
  const plan = page.curPlan(), rw = sc.rework!, ref = page.placeRefs(plan);
  const place = (s: StartItem) => (s.key ? sc.places.find((p) => p.key === s.key)! : s.own!);
  const wake = page.startOfDay(plan, rw.day), sleep = page.stopForDay(plan, rw.day), pts = rw.start.map(place), travel: any[] = [];
  let prev: any = { name: wake.place_name || wake.name, lat: wake.lat, lng: wake.lng };
  const est = rw.mode === 'drive' || rw.mode === 'bike' || rw.mode === 'walk' ? rw.mode : 'transit';
  for (const [i, p] of [...pts, { name: sleep.place_name, lat: sleep.lat, lng: sleep.lng }].entries()) {
    const by = i < pts.length ? rw.start[i]!.by : rw.home;
    if (by) travel.push({ from: prev.name, to: p.name, mode: by.mode, minutes: by.minutes, depart: by.depart, arrive: hhmm(toMin(by.depart)! + by.minutes), line: by.line || null, from_pt: { lat: prev.lat, lng: prev.lng }, to_pt: { lat: p.lat, lng: p.lng }, book_ahead: true });
    else if (km(prev, p) > 0.3) { const l = page.estLeg(prev, p, est); travel.push({ from: prev.name, to: p.name, mode: rw.mode, minutes: l.minutes, km: l.km, from_pt: l.from_pt, to_pt: l.to_pt }); }
    prev = p;
  }
  const items = rw.start.map((s) => { const p = place(s); return { start_time: s.at, minutes: s.min, title: s.title || p.name, kind: s.meal ? 'meal' : 'activity', place_id: s.key ? ref.pin(pinsOf.get(s.key)![0]) : null, place_name: p.name, lat: p.lat, lng: p.lng, book_ahead: !!(p as Place).book }; });
  const day = page.checkProposal(plan, rw.day, { items, travel, tips: null }, false, null).variant;
  // As the tick under Bookings leaves it (a model can't set it).
  for (const s of rw.start) if (s.booked) day.items.find((it: any) => it.start_time === s.at).booked = true;
  return day;
}

/** What was booked on `before` and is gone, moved or no longer ticked on `after`, in words; '' when all of it stands. */
export function bookedLost(before: any, after: any): string {
  return before.items.filter((b: any) => b.booked).map((b: any) => {
    const it = after.items.find((x: any) => (b.pin_id ? x.pin_id === b.pin_id : x.title === b.title));
    return !it ? `${b.title} is gone` : it.start_time !== b.start_time ? `${b.title} moved from ${b.start_time} to ${it.start_time || 'no time'}` : !it.booked ? `${b.title} is no longer marked as booked` : '';
  }).filter(Boolean).join('; ');
}

export async function reworkStage(sc: Scenario, o: RunOpts): Promise<StageResult> {
  return stage('rework', o, async (sample, notes) => {
    if (!sc.rework) return [];
    const { page, state, pinsOf } = await setupTrip(sc, { sample, backend: o.backend, verdicts: true, stops: sc.gold, src: o.src });
    const n = sc.rework.day, out: Result[] = [];
    state.planUi.day = n;
    await page.writeDay(page.curPlan(), n, (vs: any[]) => { vs.push(startDay(sc, page, pinsOf)); });
    const first = page.planDays(page.curPlan()).find((d: any) => d.day_no === n).variants[0];
    const ready = () => { const d = state.planUi.draft; if (!d || d.status !== 'ready') throw { code: d?.error?.code || 'no_draft', message: d?.error?.message || 'no draft' }; return d.result.variant; };
    let v: any = first;
    const done: ReworkStep[] = [], missed = new Set<string>();
    for (const [i, step] of sc.rework.steps.entries()) {
      o.onStep?.(`rework day ${n}: wish ${i + 1}`);
      // An answer that can't be read costs points, and is asked again once: what they would do too.
      let read = 1;
      const before = v;
      for (;;) {
        await page.draftDay(n, step.ask, i > 0);
        try { v = ready(); break; } catch (e) { if ((e as any)?.code !== 'invalid_json' || !read) throw e; read = 0; notes.push(`wish ${i + 1}: the first answer was not valid JSON, asked again`); }
      }
      out.push({ id: `w${i + 1}:read`, text: `Wish ${i + 1}: the first answer could be read`, weight: 2, score: read, detail: read ? '' : 'not valid JSON' });
      done.push(step);
      const plan = page.curPlan(), c = ctxOf(sc, page, state, plan, pinsOf);
      // Every wish so far must still hold: the newest one and the earlier ones (a rework must not undo them).
      for (const [j, s] of done.entries()) for (const k of s.checks) {
        const later = j < i;
        if (later && k.once) continue;
        const bad = k.test(v, c), id = `${j}:${k.text}`;
        if (later && missed.has(id)) continue; // never done: counted once, at its own wish
        if (!later && bad) missed.add(id);
        out.push({ id: `w${i + 1}:${j + 1}`, text: `${later ? 'Still, after wish ' + (i + 1) : 'Wish ' + (i + 1)}: ${k.text}`, weight: later ? 3 : 2, score: bad ? 0 : 1, detail: bad || '', ...(bad && k.critical ? { critical: true } : {}) });
      }
      if (step.fixed) {
        // Change the minimum: what this wish doesn't touch stays, within the hour.
        const at = (day: any, k: string) => { const it = day.items.find((x: any) => c.placeOf(x)?.key === k); return it ? toMin(it.start_time) : null; };
        const moved = step.fixed.filter((k) => { const a = at(before, k), b = at(v, k); return a != null && (b == null || Math.abs(a - b) > 60); });
        out.push({ id: `w${i + 1}:fixed`, text: `Wish ${i + 1}: what it doesn't touch stays as it was`, weight: 2, score: 1 - moved.length / step.fixed.length, detail: moved.length ? `moved or gone: ${moved.map((k) => sc.places.find((p) => p.key === k)!.name).join(', ')}` : '' });
      }
      if (first.items.some((it: any) => it.booked)) { const lost = bookedLost(first, v); out.push({ id: `w${i + 1}:booked`, text: `After wish ${i + 1}: what is booked stays, at its time`, weight: 3, score: lost ? 0 : 1, detail: lost, ...(lost ? { critical: true } : {}) }); }
      if (step.say) {
        // Code first: without a word about it there is nothing to judge.
        const text = toldOn(v, state.planUi.draft.result.summary);
        let ok = step.say.re.test(words(text)), detail = ok ? '' : 'not a word about it';
        if (ok && o.judge) {
          try { if (!(ok = await o.judge(text, step.say.claim))) detail = 'named, but the travellers are not told (the judge)'; }
          catch (e) { notes.push(`wish ${i + 1}: the judge gave no answer (${errText(e).slice(0, 100)}), so the words count`); }
        }
        out.push({ id: `w${i + 1}:say`, text: `Wish ${i + 1}: ${step.say.text}`, weight: 2, score: ok ? 1 : 0, detail });
      }
      const hard = hardFaults(c, v);
      out.push({ id: `w${i + 1}:doable`, text: `After wish ${i + 1}: the day still works`, weight: 2, score: hard.length ? 0 : 1, detail: hard.join('; ') });
      const sleep = c.page.stopForDay(plan, n);
      const pts = dayPoints(v);
      const lastLeg = [...v.travel].reverse().find((l: any) => hasPt(l.to_pt)), last = lastLeg ? lastLeg.to_pt : pts[pts.length - 1];
      const off = hasPt(sleep) && last ? km(sleep, last) : 0;
      out.push({ id: `w${i + 1}:home`, text: `After wish ${i + 1}: still ends where they sleep`, weight: 1, score: off > 30 ? 0 : 1, detail: off > 30 ? `${Math.round(off)} km from ${sleep.place_name}` : '' });
      const keep = sc.rework.keep;
      if (keep) {
        const on = new Set(v.items.map((it: any) => c.placeOf(it)?.key)), gone = keep.keys.filter((k) => !on.has(k)), kept = keep.keys.length - gone.length;
        out.push({ id: `w${i + 1}:keep`, text: `After wish ${i + 1}: the rest of the day is kept`, weight: 2, score: Math.min(1, kept / keep.min), detail: kept < keep.min ? `gone: ${gone.map((k) => sc.places.find((p) => p.key === k)!.name).join(', ')}` : '' });
      }
    }
    notes.push(`day ${n} at the end: ${v.items.map((i: any) => `${i.start_time || '--:--'} ${i.title}`).join(' / ')}`);
    return out;
  });
}

export const STAGES = { wish: wishStage, route: routeStage, days: daysStage, rework: reworkStage, e2e: e2eStage } as const;
export type StageName = keyof typeof STAGES;
export const DEFAULT_STAGES: StageName[] = ['wish', 'route', 'days', 'rework'];

export interface BenchRow { scenario: string; title: string; held?: boolean; stages: StageResult[] }
/** What spoils a trip, over all trips: the gate. A good average doesn't make up for one of these. */
export const criticalsOf = (rows: BenchRow[]) => rows.flatMap((r) => r.stages.flatMap((s) => s.results.filter((x) => x.critical).map((x) => ({ trip: r.title, held: !!r.held, stage: s.stage, text: x.text, detail: x.detail }))));
/** Whether a trip has this stage. */
export const stageFits = (sc: Scenario, s: StageName) => (s === 'route' || s === 'e2e' ? !!sc.route : s === 'rework' ? !!sc.rework : s === 'wish' ? sc.places.some((p) => p.expect) : true);
/** Every trip and stage, `parallel` at a time (they don't share anything but the model and the lookups' cache). */
export async function benchmark(scenarios: Scenario[], stages: StageName[], o: RunOpts & { parallel?: number; onStage?: (sc: Scenario, r: StageResult) => void }): Promise<BenchRow[]> {
  const jobs = scenarios.flatMap((sc) => stages.filter((s) => stageFits(sc, s)).map((s) => ({ sc, s, r: null as StageResult | null })));
  let next = 0, stop = false;
  const worker = async () => {
    while (!stop && next < jobs.length) {
      const j = jobs[next++]!, calls = newCalls();
      const r = await STAGES[j.s](j.sc, { ...o, calls, onStep: (t) => o.onStep?.(`${j.sc.id} ${t}`) });
      delete (r as any).ctx;
      for (const c of calls.log) c.trip = j.sc.id;
      o.calls.n += calls.n; o.calls.seconds += calls.seconds; o.calls.input += calls.input; o.calls.output += calls.output; o.calls.log.push(...calls.log);
      j.r = r;
      o.onStage?.(j.sc, r);
      // A model that is out of quota or not set up won't do better on the next stage.
      if (r.error && /^(provider_auth|provider_config|no_key|quota_exhausted|plan_unavailable|limit|rate_limited)\b/.test(r.error)) stop = true;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.parallel ?? 1) }, worker));
  return scenarios.map((sc) => ({ scenario: sc.id, title: sc.title, ...(sc.held ? { held: true } : {}), stages: jobs.filter((j) => j.sc === sc && j.r).map((j) => j.r!) })).filter((r) => r.stages.length);
}

// ---------- Report ----------
const pct = (x: number | null | undefined) => (x == null ? '–' : `${Math.round(x * 100)}%`);
export function overall(rows: BenchRow[]): number | null {
  const s = rows.flatMap((r) => r.stages.map((x) => x.score)).filter((x): x is number => x != null);
  return s.length ? s.reduce((a, b) => a + b, 0) / s.length : null;
}
/** Per check over all trips: how it did on average, the most points lost first (days and e2e; the other stages differ per trip). */
export function pointsLost(rows: BenchRow[]): { id: string; text: string; trips: string[]; avg: number; n: number }[] {
  const by = new Map<string, { id: string; text: string; weight: number; sum: number; n: number; trips: Set<string> }>();
  for (const r of rows) if (!r.held) for (const s of r.stages) if (s.stage === 'days' || s.stage === 'e2e') for (const x of s.results) {
    if (x.score == null) continue;
    const e = by.get(x.id) ?? { id: x.id, text: x.text, weight: x.weight, sum: 0, n: 0, trips: new Set<string>() };
    e.sum += x.score; e.n++; if (x.score < 1) e.trips.add(r.scenario);
    by.set(x.id, e);
  }
  return [...by.values()].filter((e) => e.sum < e.n).sort((a, b) => b.weight * (b.n - b.sum) - a.weight * (a.n - a.sum)).map((e) => ({ id: e.id, text: e.text, trips: [...e.trips], avg: e.sum / e.n, n: e.n }));
}
/** The results as Markdown: one line per trip and stage, then what went wrong, worst first. */
export function benchReport(rows: BenchRow[], label: string, prev?: { rows: BenchRow[]; prompts: string; at: string } | null): string {
  const stages = [...new Set(rows.flatMap((r) => r.stages.map((s) => s.stage)))];
  const prevScore = (sc: string, st: string) => prev?.rows.find((r) => r.scenario === sc)?.stages.find((s) => s.stage === st)?.score;
  const delta = (now: number | null, was: number | null | undefined) => (now == null || was == null ? '' : ` (${now - was >= 0 ? '+' : ''}${Math.round((now - was) * 100)})`);
  const since = !prev ? '' : prev.prompts === promptStamp() ? ` Changes (in brackets) since the run of ${prev.at.slice(0, 16).replace('T', ' ')}, same prompts.`
    : ` Changes (in brackets) since the run of ${prev.at.slice(0, 16).replace('T', ' ')}, whose prompts were ${prev.prompts}: the planner changed since.`;
  const L = [`# ${label}`, '', `Planner prompts ${promptStamp()}.${since} Score = weighted share of checks passed (weight 3: the trip breaks, 2: clearly off, 1: polish); a failed weight-3 check also cuts the whole stage, by up to half.`, '',
    `| Trip | ${stages.join(' | ')} | Calls | Model s |`, `|---|${stages.map(() => '---|').join('')}---|---|`];
  for (const r of rows) {
    const cell = (st: string) => { const s = r.stages.find((x) => x.stage === st); return s ? pct(s.score) + delta(s.score, prevScore(r.scenario, st)) + (s.error ? ' ⚠' : '') : ''; };
    L.push(`| ${r.title} | ${stages.map(cell).join(' | ')} | ${r.stages.reduce((n, s) => n + s.calls, 0)} | ${r.stages.reduce((n, s) => n + s.seconds, 0)} |`);
  }
  // The change counts only what both runs did: another set of trips is not a better or worse planner.
  const both = (a: BenchRow[], b: BenchRow[]) => a.map((r) => ({ ...r, stages: r.stages.filter((s) => s.score != null && b.find((x) => x.scenario === r.scenario)?.stages.find((x) => x.stage === s.stage)?.score != null) })).filter((r) => r.stages.length);
  const all = overall(rows), now2 = prev ? overall(both(rows, prev.rows)) : null, was2 = prev ? overall(both(prev.rows, rows)) : null, same = both(rows, prev?.rows ?? []).reduce((n, r) => n + r.stages.length, 0);
  L.push('', `**Overall ${pct(all)}${delta(now2, was2)}**${prev && same < rows.reduce((n, r) => n + r.stages.length, 0) ? ` (the change is over the ${same} stage${same === 1 ? '' : 's'} both runs did)` : ''}, ${rows.reduce((n, r) => n + r.stages.reduce((m, s) => m + s.calls, 0), 0)} model calls, ${rows.reduce((n, r) => n + r.stages.reduce((m, s) => m + s.tokens, 0), 0)} tokens.`, '');
  const crit = criticalsOf(rows), secret = crit.filter((x) => x.held).length;
  L.push(crit.length ? `**Gate: failed.** ${crit.length} critical failure${crit.length === 1 ? '' : 's'}, whatever the score:` : '**Gate: passed.** No critical failures.', '',
    ...crit.filter((x) => !x.held).map((x) => `- ${x.trip}, ${x.stage}: ${x.text}${x.detail ? `: ${x.detail}` : ''}`), ...(secret ? [`- ${secret} on the trips held back`] : []), ...(crit.length ? [''] : []));
  const lost = pointsLost(rows);
  if (lost.length) L.push('## Where the points go', '', '| Check | Trips it failed on | Average |', '|---|---|---|', ...lost.slice(0, 8).map((x) => `| ${x.text} | ${x.trips.join(', ')} | ${pct(x.avg)} of ${x.n} |`), '');
  for (const r of rows) {
    L.push(`## ${r.title}`, '');
    if (r.held) { L.push('Held back: only the score is shown, so that nothing gets tuned on it.', ''); continue; }
    for (const s of r.stages) {
      L.push(`### ${s.stage}: ${pct(s.score)}${s.error ? ` (stopped: ${s.error})` : ''}`, '');
      const bad = s.results.filter((x) => x.score != null && x.score < 1).sort((a, b) => b.weight * (1 - b.score!) - a.weight * (1 - a.score!));
      for (const x of bad) L.push(`- ✗ ${x.text} (${pct(x.score)}, weight ${x.weight})${x.detail ? `: ${x.detail}` : ''}`);
      const good = s.results.filter((x) => x.score === 1).length, na = s.results.filter((x) => x.score == null).length;
      L.push(`- ✓ ${good} other check${good === 1 ? '' : 's'} passed${na ? `, ${na} didn't apply` : ''}`);
      for (const n of s.notes.slice(0, 6)) L.push(`- note: ${n}`);
      L.push('');
    }
  }
  return L.join('\n');
}
