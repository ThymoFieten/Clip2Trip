/**
 * Reads a set of reels with the configured model, the way the map's Process does, and reports what came out. The
 * prompt, the answer checks, the evidence rules and the OpenStreetMap match are the page's own code, cut out of
 * artifact/map.html, so a change there changes the result here. One difference: the page draws the contact sheets on
 * a canvas, here ffmpeg does (same grids, same order, same frame number). Nothing is saved on the map.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFfmpeg } from '../media.js';
import { parseReelLink } from '../local/links.js';
import { spread } from '../local/media.js';
import type { Candidate } from '../local/geocode.js';
import type { Provider, Tier } from './types.js';
import { errText } from '../local/util.js';

export interface SavedReel {
  url: string;
  tests: string;
  caption: string | null;
  transcript: string | null;
  frames: string[];
  via: string;
  expect?: Expect;
}

/**
 * What a reel should give (scripts/try-reels.ts). places: names that must be found (a place counts when its name holds
 * every word of one of these, or the other way round); also: names that may be found as well; all: nothing else may
 * be pinned (else it counts as invented); atLeast: for places named only on screen; unplaced: the right answer is
 * "can't tell"; country: where every pin must be.
 */
export interface Expect {
  country: string;
  places: string[];
  also?: string[];
  all?: boolean;
  atLeast?: number;
  unplaced?: boolean;
}

const words = (s: string) => new Set(s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’]s\b/g, '').split(/[^a-z0-9]+/)
  .filter((w) => w.length > 1 && !['the', 'and', 'of'].includes(w)).map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)));
const holds = (a: Set<string>, b: Set<string>) => [...b].every((w) => a.has(w));
/** Whether a pinned name is the expected one. */
export const sameAs = (pinned: string, expected: string) => {
  const a = words(pinned), b = words(expected);
  return b.size > 0 && (holds(a, b) || (a.size > 0 && holds(b, a)));
};

/** found/missed/invented against the key; a wrong country counts as invented. */
export function score(e: Expect, pins: { name: string; country?: string | null; evidence?: string }[], status: string) {
  const checked = pins.filter((p) => p.evidence !== 'visual');
  const found = e.places.filter((x) => pins.some((p) => sameAs(p.name, x)));
  const known = [...e.places, ...(e.also ?? [])];
  const invented = pins.filter((p) => (p.country && p.country !== e.country) || (e.all && !known.some((x) => sameAs(p.name, x))) || (e.unplaced && p.evidence !== 'visual'));
  const ok = e.unplaced ? status !== 'placed' : found.length === e.places.length && checked.length >= (e.atLeast ?? 0) && !invented.length;
  return { found: found.length, missed: e.places.filter((x) => !found.includes(x)), invented: invented.map((p) => p.name), ok };
}

interface CompareRow {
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
  /** Contact sheets the answer was based on (0 = text only). */
  images: number;
  models: string[];
  note: string;
  /** Against the answer key, when the reel has one. */
  key?: ReturnType<typeof score>;
}

const html = () => readFileSync(new URL('../../artifact/map.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function pageCode(h: string): string {
  const cut = (from: string, to: string) => {
    const a = h.indexOf(from), b = h.indexOf(to, a + from.length);
    if (a < 0 || b < 0) throw new Error(`"${from}" not found in artifact/map.html`);
    return h.slice(a, b);
  };
  const line = (from: string) => cut(from, '\n') + '\n';
  return (
    line('const COUNTRIES = ') + line('const CATS = ') + line('const MAX_PLACES = ') +
    cut("// The answer's shape, for endpoints", '// ---------- Countries') +
    line('const clip = ') +
    'const senderName = () => "Test"; const renderJob = () => {}; const SERVER = "host:clip2trip"; const toolValue = (v) => v;' +
    cut('const BOX_PAD', '// The country at a point') + cut('function countryAt(', '\n}\n') + '\n}\n' +
    'const aiName = () => env.name;' +
    'const framesToSheets = env.sheets; const opInsertPins = env.pins; const opSetStatus = env.status;' +
    cut('// Where a reel was posted', 'function normPin(') +
    cut('function buildPrompt(reel', '// Pack frames into contact sheets') +
    line('const SHEET_GRIDS = ') +
    cut('function nameKey(', '\n}\n') + '\n}\n' +
    cut('// The answer as JSON (same tolerant', '// A short hiccup') +
    cut('function validateResult(r)', '// Frames only exist so') +
    '; return { askClaude, readReel, validateAnswer, applyResult, SHEET_GRIDS };'
  );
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
  reels: SavedReel[],
  provider: Provider,
  o: { geocode: (q: string, cc: string) => Promise<Candidate[]>; onRow?: (r: CompareRow, i: number) => void },
): Promise<{ rows: CompareRow[]; stopped: string | null }> {
  const caps = await provider.capabilities();
  const h = html();
  const rows: CompareRow[] = [];
  // Kept between reels, as in the page: a model that takes fewer sheets is asked with fewer from then on.
  const limits = { images: caps.vision ? { mediaTypes: ['image/jpeg'], maxCount: caps.maxImages } : null, singleModel: provider.models.quick === provider.models.default };
  let imagesOff = false;
  let noBig = false;
  for (const [i, s] of reels.entries()) {
    let saved: { status: string; pins: any[]; reason: string | null } = { status: 'unplaced', pins: [], reason: null };
    const row: CompareRow = { url: s.url, tests: s.tests, status: 'failed', found: 0, evidenced: 0, osm: 0, places: [], seconds: 0, calls: 0, images: 0, models: [], note: '' };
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
      return { text: r.text, modelApplied: r.model, modelTierApplied: tier, truncated: r.truncated, usage: r.usage };
    };
    const state: any = { mode: 'sql', pins: [], imagesOff, sample: Object.assign(sample, { provider: { id: provider.name } }), sampleLimits: limits, mcp: { callTool: async (_s: string, _t: string, a: { q: string; cc: string }) => o.geocode(a.q, a.cc) } };
    let grids: [number, number][] = [];
    const env = {
      name: provider.name,
      sheets: (frames: { idx: number; b64: string }[], lim: { maxCount: number } | null) => sheets(frames, lim?.maxCount ?? 0, grids),
      pins: async (_r: unknown, pins: any[], status: string, reason: string | null) => void (saved = { status, pins, reason }),
      status: async (_r: unknown, status: string, reason: string | null) => void (saved = { status, pins: [], reason }),
    };
    const page = new Function('state', 'env', pageCode(h))(state, env);
    grids = page.SHEET_GRIDS;
    const reel = { id: String(i), kind: 'ig_reel', source: parseReelLink(s.url)?.source ?? 'instagram', caption: s.caption, note: null, transcript: s.transcript };
    const frames = s.frames.map((b64, idx) => ({ idx, b64 }));
    const job: any = { stats: {}, noBig };
    const t0 = Date.now();
    let fatal: string | null = null;
    try {
      // The page's own steps (readReel): the quick model first, the bigger one when no place has evidence we can
      // check, and once more for the places the caption promises but the answer lacks.
      const raw = await page.readReel(reel, job, (tier: Tier, extra?: string) => page.askClaude(reel, frames, job, tier, extra));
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
      if (s.expect) row.key = score(s.expect, saved.pins.map((p) => ({ name: p.place_name, country: p.country, evidence: p.evidence })), saved.status);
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
  !r.key ? '' : (r.key.ok ? 'right' : 'wrong') + (r.key.missed.length ? `, missed ${r.key.missed.join(', ')}` : '') + (r.key.invented.length ? `, invented ${r.key.invented.join(', ')}` : '');
/** The table as Markdown. */
export function compareTable(rows: CompareRow[], label: string): string {
  const esc = (s: string) => s.replace(/\|/g, '/').replace(/\s+/g, ' ').trim();
  const sum = (f: (r: CompareRow) => number) => rows.reduce((n, r) => n + f(r), 0);
  return [
    `# ${label}`,
    '',
    '| Reel | Tests | Result | Key | Found | Evidence checked | On OSM | Places | Model s | Calls | Sheets | Note |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.url.split('/').filter(Boolean).pop()} | ${esc(r.tests)} | ${r.status} | ${keyCell(r)} | ${r.found} | ${r.evidenced} | ${r.osm} | ${esc(r.places.map((p) => `${p.name} (${p.evidence}, ${p.geo === 'osm' ? 'OSM' : 'estimate'})`).join('; '))} | ${r.seconds.toFixed(1)} | ${r.calls} | ${r.images} | ${esc(r.note)} |`),
    '',
    `Answer key: ${rows.filter((r) => r.key?.ok).length} of ${rows.filter((r) => r.key).length} right, ${sum((r) => r.key?.missed.length ?? 0)} places missed, ${sum((r) => r.key?.invented.length ?? 0)} invented. ` +
    `${rows.filter((r) => r.status === 'placed').length} of ${rows.length} reels placed, ${rows.filter((r) => r.status === 'failed').length} failed. ${sum((r) => r.found)} places found, ${sum((r) => r.evidenced)} with checked evidence, ${sum((r) => r.osm)} matched on OpenStreetMap. ${sum((r) => r.calls)} model calls, ${sum((r) => r.seconds).toFixed(0)} s of model time.`,
    '',
  ].join('\n');
}
