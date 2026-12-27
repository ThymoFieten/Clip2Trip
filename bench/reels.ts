/**
 * The reel test (npm run test-model): reads a set of reels with the configured model, the way the map's Process does, and reports what came out. The
 * prompt, the answer checks, the evidence rules and the OpenStreetMap match are the page's own code, from
 * artifact/src, so a change there changes the result here. One difference: the page draws the contact sheets on
 * a canvas, here ffmpeg does (same grids, same order, same frame number). Nothing is saved on the map.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pageFiles } from '../artifact/tools/build-page.mjs';
import { loadSrc } from '../artifact/tools/load-src.mjs';
import { runFfmpeg } from '../lib/media.js';
import { parseReelLink } from '../lib/local/links.js';
import { spread } from '../lib/local/media.js';
import type { Candidate } from '../lib/local/geocode.js';
import type { SavedReel } from '../lib/local/sample-reels.js';
import { km, tokensOf } from './plan.js';
import type { Provider, Tier } from '../lib/llm/types.js';
import { errText } from '../lib/local/util.js';

/** A place a reel is about, and where its pin has to land. */
export interface Spot {
  name: string;
  /** Other names that are as good (another language or script). */
  aka?: string[];
  lat: number;
  lng: number;
  /** So far off is still right (default 3): more for a lake or a town, whose point can be anywhere in it. */
  km?: number;
}
/**
 * What a reel should give (bench/reel-keys.ts, bench/reel-tasks.ts). places: what must be found, by name (a place counts when
 * its name holds every word of one of these, or the other way round) and, for a Spot, at the right point; also: names that may be
 * found as well; all: nothing else may be pinned (else it counts as invented); never: names that must not be pinned; atLeast: for
 * places named only on screen; unplaced: the right answer is "can't tell"; country: where every pin must be.
 */
export interface Expect {
  country: string;
  places: (string | Spot)[];
  also?: string[];
  never?: string[];
  all?: boolean;
  atLeast?: number;
  unplaced?: boolean;
  /** Named only in the pictures, where no code can check it: the map has to show these pins as ones to check. */
  check?: string[];
}
export interface KeyedReel extends SavedReel {
  expect?: Expect;
  /** What the sender wrote with it. */
  note?: string | null;
  /** The map before this reel is read: its pins (the fields the page looks at). */
  pins?: Record<string, unknown>[];
  /** Held back: the report says only whether it was right (see Scenario.held in bench/plan.ts). */
  held?: boolean;
}

// Letters of every script count: 浅草寺 is one word, and not 清水寺.
const words = (s: string) => new Set(s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase().replace(/['’]s\b/g, '').split(/[^\p{L}\p{M}\p{N}]+/u)
  .filter((w) => (w.length > 1 || /[^a-z0-9]/.test(w)) && !['the', 'and', 'of'].includes(w)).map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)));
const holds = (a: Set<string>, b: Set<string>) => [...b].every((w) => a.has(w));
/** Whether a pinned name is the expected one. */
export const sameAs = (pinned: string, expected: string) => {
  const a = words(pinned), b = words(expected);
  return b.size > 0 && (holds(a, b) || (a.size > 0 && holds(b, a)));
};

const nameOf = (x: string | Spot) => (typeof x === 'string' ? x : x.name);
const isIt = (pinned: string, x: string | Spot) => sameAs(pinned, nameOf(x)) || (typeof x !== 'string' && !!x.aka?.some((a) => sameAs(pinned, a)));
export interface Pin { name: string; country?: string | null; evidence?: string; lat?: number | null; lng?: number | null; /** The map shows it as one to check. */ check?: boolean }
const off = (p: Pin, x: Spot) => (p.lat == null || p.lng == null ? Infinity : km({ lat: p.lat, lng: p.lng }, x));
/** Further off than this, a pin sends people to another town. */
const FAR_KM = 25;

/**
 * The pins that were saved against the key. A right name at the wrong point is `misplaced`, not found; a wrong country counts as
 * invented. critical: pins the map shows as sure (the reel is placed) that would send somebody to the wrong place.
 * online: OpenStreetMap was asked, so a reel that names a place has to end up placed.
 */
export function score(e: Expect, pins: Pin[], status: string, online = false) {
  const checked = pins.filter((p) => p.evidence !== 'visual');
  const at = (x: string | Spot) => pins.filter((p) => isIt(p.name, x));
  const near = (x: string | Spot) => typeof x === 'string' || at(x).some((p) => off(p, x) <= (x.km ?? 3));
  const found = e.places.filter((x) => at(x).length && near(x)), astray = e.places.filter((x): x is Spot => typeof x !== 'string' && at(x).length > 0 && !near(x));
  const misplaced = astray.map((x) => { const d = Math.min(...at(x).map((p) => off(p, x))); return { name: x.name, km: d }; });
  const known = [...e.places, ...(e.also ?? [])];
  const banned = pins.filter((p) => (p.country && p.country !== e.country) || e.never?.some((x) => sameAs(p.name, x)));
  const invented = pins.filter((p) => banned.includes(p) || (e.all && !known.some((x) => isIt(p.name, x))) || (e.unplaced && p.evidence !== 'visual'));
  const waits = online && e.places.length > 0 && !e.unplaced && status !== 'placed';
  const unchecked = (e.check ?? []).filter((x) => status === 'placed' && at(x).some((p) => !p.check));
  const ok = e.unplaced ? status !== 'placed' : found.length === e.places.length && checked.length >= (e.atLeast ?? 0) && !invented.length && !waits && !unchecked.length;
  const critical = status !== 'placed' ? [] : e.unplaced ? [`placed though nothing says where it is${pins[0] ? ` (${pins[0].name})` : ''}`]
    : [...banned.map((p) => `${p.name}${p.country && p.country !== e.country ? ` in ${p.country}` : ''} is not what the reel is about`), ...misplaced.filter((m) => m.km > FAR_KM).map((m) => `${m.name} is ${m.km === Infinity ? 'nowhere' : `${Math.round(m.km)} km off`}`)];
  return { found: found.length, missed: e.places.filter((x) => !found.includes(x) && !astray.includes(x as Spot)).map(nameOf), invented: invented.map((p) => p.name),
    misplaced: misplaced.map((m) => `${m.name} (${m.km === Infinity ? 'no point' : `${m.km < 10 ? m.km.toFixed(1) : Math.round(m.km)} km off`})`), ...(waits ? { waits } : {}), ...(unchecked.length ? { unchecked } : {}), critical, ok };
}

export interface CompareRow {
  url: string;
  tests: string;
  /** placed | unplaced | failed */
  status: string;
  /** Places the model named with a usable point. */
  found: number;
  /** Of those: named in text that was checked, or on screen. */
  evidenced: number;
  osm: number;
  places: { name: string; evidence: string; geo: string }[];
  seconds: number;
  calls: number;
  /** Tokens of the questions (with the images, when the provider counts) and the answers; est: about, it doesn't count. */
  input?: number;
  output?: number;
  est?: boolean;
  held?: boolean;
  /** Contact sheets the answer was based on (0 = text only). */
  images: number;
  models: string[];
  note: string;
  /** Against the answer key, when the reel has one. */
  key?: ReturnType<typeof score>;
}

/** The files of artifact/src that read a reel. */
const FILES = ['base/constants.js', 'base/geo-data.js', 'base/values.js', 'base/countries.js', 'base/rows.js', 'merge.js', 'reels/prompt.js', 'reels/contact-sheets.js',
  'reels/answer.js', 'geomatch.js', 'evidence.js', 'reels/locate.js', 'reels/read.js'];

let reader: any = null;
/** Whether the map can read this answer (parseAnswer in artifact/src/reels/read.js). */
export function readable(text: string): boolean {
  reader ??= loadSrc(FILES, { state: {}, aiName: () => 'The model', tell: () => {}, senderName: () => '', toolValue: (v: unknown) => v, framesToSheets: () => [], opInsertPins: () => {}, opSetStatus: () => {} });
  try { return typeof reader.parseAnswer(text) === 'object'; } catch { return false; }
}

/** The page's framesToSheets with ffmpeg: tiles in reading order, each with its frame number in the corner. */
export async function sheets(frames: { idx: number; b64: string }[], maxCount: number, grids: [number, number][]): Promise<Buffer[]> {
  if (!maxCount || !frames.length) return [];
  const per = Math.max(4, Math.ceil(frames.length / maxCount));
  const [cols, rows] = grids.find(([c, r]) => c * r >= per) ?? grids[grids.length - 1]!;
  const tiles = cols * rows;
  const use = frames.length > tiles * maxCount ? spread(frames, tiles * maxCount) : frames;
  const dir = await mkdtemp(join(tmpdir(), 'clip2trip-sheets-'));
  try {
    const font = ['C:/Windows/Fonts/arialbd.ttf', '/System/Library/Fonts/Helvetica.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'].find((f) => existsSync(f));
    let labels = !!font && use.length > 1;
    const out: Buffer[] = [];
    for (let a = 0; a < use.length && out.length < maxCount; a += tiles) {
      const group = use.slice(a, a + tiles);
      const c = Math.min(cols, group.length), r = Math.ceil(group.length / cols);
      const args = ['-y', '-loglevel', 'error'];
      for (const [i, f] of group.entries()) {
        const p = join(dir, `${a}-${i}.jpg`);
        await writeFile(p, Buffer.from(f.b64, 'base64'));
        args.push('-i', p);
      }
      // Slides of one post can differ in size: all tiles get the first one's shape (480 wide, like the frames).
      const label = (i: number) => (labels ? `,drawtext=fontfile='${font!.replace(':', '\\:')}':text='#${group[i]!.idx}':fontsize=26:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=8:x=14:y=12` : '');
      const parts = () => group.map((_, i) => `[${i}:v]scale=480:854:force_original_aspect_ratio=decrease,pad=480:854:(ow-iw)/2:(oh-ih)/2,setsar=1${label(i)}[t${i}]`);
      const layout = group.map((_, i) => `${(i % cols) * 480}_${Math.floor(i / cols) * 854}`).join('|');
      const join1 = group.length > 1 ? `;${group.map((_, i) => `[t${i}]`).join('')}xstack=inputs=${group.length}:layout=${layout}:fill=black[o]` : '';
      const file = join(dir, `sheet-${out.length}.jpg`);
      const draw = () => runFfmpeg([...args, '-filter_complex', parts().join(';') + join1, '-map', group.length > 1 ? '[o]' : '[t0]', '-frames:v', '1', '-q:v', '4', file]);
      let res = await draw();
      // ffmpeg-static on Linux has no drawtext: the sheets then go without the seconds.
      if (labels && res.code !== 0 && /drawtext/.test(res.stderr)) { labels = false; res = await draw(); }
      if (!(await readdir(dir)).includes(`sheet-${out.length}.jpg`)) throw new Error(`contact sheet of ${c}x${r} failed: ${res.stderr.slice(0, 200)}`);
      out.push(await readFile(file));
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Reads every reel once; stops early when the key or the quota makes the rest pointless. */
export async function compare(
  reels: KeyedReel[],
  provider: Provider,
  o: { geocode: (q: string, cc: string) => Promise<Candidate[]>; onRow?: (r: CompareRow, i: number) => void; /** OpenStreetMap is asked (else no reel can be placed). */ online?: boolean; /** Another version of artifact/src. */ src?: string },
): Promise<{ rows: CompareRow[]; stopped: string | null }> {
  const caps = await provider.capabilities();
  const rows: CompareRow[] = [];
  // Kept between reels, as in the page: a model that takes fewer sheets is asked with fewer from then on.
  const limits = { images: caps.vision ? { mediaTypes: ['image/jpeg'], maxCount: caps.maxImages } : null, singleModel: provider.models.quick === provider.models.default };
  let imagesOff = false;
  let noBig = false;
  for (const [i, s] of reels.entries()) {
    let saved: { status: string; pins: any[]; reason: string | null } = { status: 'unplaced', pins: [], reason: null };
    const row: CompareRow = { url: s.url, tests: s.tests, status: 'failed', found: 0, evidenced: 0, osm: 0, places: [], seconds: 0, calls: 0, input: 0, output: 0, images: 0, models: [], note: '', ...(s.held ? { held: true } : {}) };
    const sample = async (prompt: string, opts: { modelTier?: Tier; images?: Buffer[]; schema?: { name: string; schema: Record<string, unknown> } }) => {
      row.calls++;
      row.images = opts.images?.length ?? 0;
      const tier = opts.modelTier ?? 'default';
      const r = await provider.chat({
        tier,
        json: true,
        ...(opts.schema ? { schema: opts.schema } : {}),
        messages: [{ role: 'user', content: [...(opts.images ?? []).map((b) => ({ type: 'image' as const, mediaType: 'image/jpeg', data: b.toString('base64') })), { type: 'text' as const, text: prompt }] }],
      });
      row.models.push(r.model);
      const t = tokensOf(r.usage, prompt, r.text);
      row.input! += t.input; row.output! += t.output; if (t.est) row.est = true;
      return { text: r.text, modelApplied: r.model, modelTierApplied: tier, truncated: r.truncated, usage: r.usage };
    };
    const state: any = { mode: 'sql', pins: structuredClone(s.pins ?? []), imagesOff, sample: Object.assign(sample, { provider: { id: provider.name } }), sampleLimits: limits, mcp: { callTool: async (_s: string, _t: string, a: { q: string; cc: string }) => o.geocode(a.q, a.cc) } };
    let grids: [number, number][] = [];
    // Showing the progress: nothing here. An older version of the page has another function for it.
    const drawing = pageFiles(o.src).includes('base/tell.js') ? { tell: () => {} } : { renderJob: () => {} };
    const page = loadSrc(FILES, {
      state,
      aiName: () => provider.name,
      senderName: () => 'Test',
      ...drawing,
      toolValue: (v: unknown) => v,
      framesToSheets: (frames: { idx: number; b64: string }[], lim: { maxCount: number } | null) => sheets(frames, lim?.maxCount ?? 0, grids),
      opInsertPins: async (_r: unknown, pins: any[], status: string, reason: string | null) => void (saved = { status, pins, reason }),
      opSetStatus: async (_r: unknown, status: string, reason: string | null) => void (saved = { status, pins: [], reason }),
    }, o.src);
    grids = page.SHEET_GRIDS;
    const reel = { id: String(i), kind: 'ig_reel', source: parseReelLink(s.url)?.source ?? 'instagram', caption: s.caption, note: s.note ?? null, transcript: s.transcript };
    const frames = s.frames.map((b64, idx) => ({ idx, b64 }));
    const job: any = { stats: {}, noBig };
    const t0 = Date.now();
    let fatal: string | null = null;
    try {
      // The page's own steps (readReel): the quick model first, the bigger one when no place has evidence we can
      // check, and once more for the places the caption promises but the answer lacks.
      const raw = await page.readReel(reel, job, (tier: Tier, extra?: string) => page.askClaude(reel, frames, job, tier, extra)).catch((e: { code?: string }) => {
        // Process reads a reel once more when the answer was no JSON (RETRY_CODES in retries.js); so does the test.
        if (e?.code !== 'invalid_json') throw e;
        row.note = 'the first answer was no JSON. ';
        job.fresh = true;
        return page.readReel(reel, job, (tier: Tier, extra?: string) => page.askClaude(reel, frames, job, tier, extra));
      });
      if (job.noBig && !noBig) row.note = "the bigger model's quota is used up; first answer kept. ";
      noBig = !!job.noBig;
      row.seconds = (Date.now() - t0) / 1000; // the model's part, without the OpenStreetMap lookups
      const v = page.validateAnswer(raw, reel, job.hadImages);
      row.found = v.places.length;
      row.evidenced = v.evidenced.length;
      await page.applyResult(reel, raw, job);
      row.status = saved.status;
      row.places = saved.pins.map((p) => ({ name: p.place_name, evidence: p.evidence, geo: p.geo_source }));
      row.osm = row.places.filter((p) => p.geo === 'osm').length;
      // Without eyes, what is only in the pictures can't be known.
      const expect: Expect | undefined = s.expect?.check && !caps.vision ? { country: s.expect.country, places: [], unplaced: true } : s.expect;
      if (expect) row.key = score(expect, saved.pins.map((p) => ({ name: p.place_name, country: p.country, evidence: p.evidence, lat: p.lat, lng: p.lng, check: p.geo_source === 'claude' || !!page.onlyOnScreen?.([p]) })), saved.status, o.online);
      row.note += saved.reason ?? '';
      if (job.stats.cut) row.note += ' answer cut off: places may be missing';
    } catch (e) {
      row.seconds = (Date.now() - t0) / 1000;
      const code = (e as { code?: string })?.code ?? 'error';
      row.note += `${code}: ${errText(e)}`.slice(0, 300);
      if (['provider_auth', 'provider_config', 'plan_unavailable', 'no_key', 'quota_exhausted'].includes(code)) fatal = row.note;
    }
    imagesOff = state.imagesOff;
    rows.push(row);
    o.onRow?.(row, i);
    if (fatal) return { rows, stopped: fatal };
  }
  return { rows, stopped: null };
}

const keyCell = (r: CompareRow) =>
  !r.key ? '' : (r.key.ok ? 'right' : 'wrong') + (r.key.missed.length ? `, missed ${r.key.missed.join(', ')}` : '') + (r.key.misplaced.length ? `, in the wrong spot ${r.key.misplaced.join(', ')}` : '') + (r.key.waits ? ', left waiting' : '') + (r.key.unchecked ? `, shown as sure though only the video names it ${r.key.unchecked.join(', ')}` : '') + (r.key.invented.length ? `, invented ${r.key.invented.join(', ')}` : '');
/** The gate: what the map shows as sure and is wrong. A good average doesn't make up for one of these. */
const gate = (rows: CompareRow[]) => {
  const bad = rows.flatMap((r) => (r.key?.critical ?? []).map((t) => (r.held ? 'one of the reels held back' : `${r.tests}: ${t}`)));
  return bad.length ? [`**Gate: failed.** ${bad.length} pin${bad.length === 1 ? '' : 's'} would send people to the wrong place:`, '', ...bad.map((t) => `- ${t}`)] : ['**Gate: passed.** No pin that the map shows as sure is in the wrong place.'];
};
/** The table as Markdown. */
export function compareTable(rows: CompareRow[], label: string): string {
  const esc = (s: string) => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
  const sum = (f: (r: CompareRow) => number) => rows.reduce((n, r) => n + f(r), 0);
  return [
    `# ${label}`,
    '',
    '| Reel | Tests | Result | Key | Found | Evidence checked | On OSM | Places | Model s | Calls | Sheets | Note |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => r.held ? `| ${r.url.split('/').filter(Boolean).pop()} | held back | | ${r.key?.ok ? 'right' : 'wrong'} | | | | | ${r.seconds.toFixed(1)} | ${r.calls} | | |` : `| ${r.url.split('/').filter(Boolean).pop()} | ${esc(r.tests)} | ${r.status} | ${keyCell(r)} | ${r.found} | ${r.evidenced} | ${r.osm} | ${esc(r.places.map((p) => `${p.name} (${p.evidence}, ${p.geo === 'osm' ? 'OSM' : 'estimate'})`).join('; '))} | ${r.seconds.toFixed(1)} | ${r.calls} | ${r.images} | ${esc(r.note)} |`),
    '',
    `Answer key: ${rows.filter((r) => r.key?.ok).length} of ${rows.filter((r) => r.key).length} right, ${sum((r) => r.key?.missed.length ?? 0)} places missed, ${sum((r) => r.key?.misplaced.length ?? 0)} in the wrong spot, ${sum((r) => r.key?.invented.length ?? 0)} invented. ` +
    `${rows.filter((r) => r.status === 'placed').length} of ${rows.length} reels placed, ${rows.filter((r) => r.status === 'failed').length} failed. ${sum((r) => r.found)} places found, ${sum((r) => r.evidenced)} with checked evidence, ${sum((r) => r.osm)} matched on OpenStreetMap. ${sum((r) => r.calls)} model calls, ${sum((r) => r.seconds).toFixed(0)} s of model time, ${sum((r) => (r.input ?? 0) + (r.output ?? 0))} tokens${rows.some((r) => r.est) ? ' (about)' : ''}.`,
    '',
    ...gate(rows),
    '',
  ].join('\n');
}
