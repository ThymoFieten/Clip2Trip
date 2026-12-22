/**
 * Street map for the map artifact (docs/osm-basemap-plan.html, spike in docs/osm-map-spike.md): OpenStreetMap vector tiles, fonts and
 * sprites from OpenFreeMap (free, no key), fetched here because the artifact may not fetch, and kept on disk.
 * The page asks for a path under https://tiles.openfreemap.org/ and gets the bytes back as base64. The cache stays
 * under 2 GB (pruneMapCache).
 */
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { errText, UA, type FetchLike } from './util.js';

const MAP_HOST = 'https://tiles.openfreemap.org/';

// Only what a map style needs: the style, the tile index, tiles, fonts, sprites, the low-zoom relief.
const ALLOWED: { re: RegExp; mime: string; ttlDays: number }[] = [
  { re: /^styles\/[a-z0-9-]+$/, mime: 'application/json', ttlDays: 1 },
  { re: /^planet$/, mime: 'application/json', ttlDays: 1 },
  { re: /^planet\/[0-9a-z_]+\/\d{1,2}\/\d{1,6}\/\d{1,6}\.pbf$/, mime: 'application/x-protobuf', ttlDays: 3650 },
  { re: /^fonts\/[A-Za-z0-9 ,-]+\/\d{1,5}-\d{1,5}\.pbf$/, mime: 'application/x-protobuf', ttlDays: 3650 },
  { re: /^sprites\/[a-z0-9_]+\/[a-z0-9_]+(@2x)?\.(json|png)$/, mime: '', ttlDays: 365 },
  { re: /^natural_earth\/[a-z0-9]+\/\d{1,2}\/\d{1,4}\/\d{1,4}\.png$/, mime: 'image/png', ttlDays: 3650 },
];

type MapFile = { mime: string; b64: string; bytes: number; cached: boolean };
/** Accepts a bare path or a full OpenFreeMap URL; refuses anything else. */
export function mapPath(p: string): { path: string; mime: string; ttlDays: number } {
  let s = String(p ?? '').trim();
  if (s.startsWith(MAP_HOST)) s = s.slice(MAP_HOST.length);
  s = s.replace(/^\/+/, '').split('?')[0];
  try { s = decodeURIComponent(s); } catch { /* keep as is */ }
  if (s.includes('..')) throw new Error(`not a map file: ${p}`);
  const rule = ALLOWED.find((a) => a.re.test(s));
  if (!rule) throw new Error(`not a map file: ${p}`);
  const mime = rule.mime || (s.endsWith('.png') ? 'image/png' : 'application/json');
  return { path: s, mime, ttlDays: rule.ttlDays };
}

/** One map file, from the disk cache in `cacheDir` when fresh enough, else from OpenFreeMap. */
export async function mapFile(p: string, cacheDir: string, fetchImpl: FetchLike = fetch): Promise<MapFile> {
  const { path: rel, mime, ttlDays } = mapPath(p);
  // Extension-less paths (style, tile index) get .json: `planet` is both a file and the tiles' folder.
  const file = path.join(cacheDir, ...(/\.[a-z]+$/.test(rel) ? rel : `${rel}.json`).split('/'));
  try {
    const st = await stat(file);
    if (Date.now() - st.mtimeMs < ttlDays * 86_400_000) {
      const buf = await readFile(file);
      return { mime, b64: buf.toString('base64'), bytes: buf.length, cached: true };
    }
  } catch { /* not cached yet */ }
  const r = await fetchImpl(MAP_HOST + rel.split('/').map(encodeURIComponent).join('/'), { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) });
  if (r.status === 404 || r.status === 204) return { mime, b64: '', bytes: 0, cached: false }; // empty tile
  if (!r.ok) throw new Error(`openfreemap HTTP ${r.status} for ${rel}`);
  const buf = Buffer.from(await r.arrayBuffer());
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, buf);
  await rename(tmp, file);
  noteDownload(cacheDir);
  return { mime, b64: buf.toString('base64'), bytes: buf.length, cached: false };
}

/** Most bytes one map_files answer carries; the rest come back as `later` for the next call. */
const BATCH_BYTES = 1_500_000;
type BatchItem = { b64: string; cached: boolean } | { error: string } | { later: true };

/**
 * Many map files in one call (the desktop app rate-limits tool calls, and a view needs dozens of tiles).
 * Fetches up to 6 at a time; once `maxBytes` is used, the remaining paths answer `{ later: true }`.
 */
export async function mapFiles(paths: string[], cacheDir: string, fetchImpl: FetchLike = fetch, maxBytes = BATCH_BYTES): Promise<Record<string, BatchItem>> {
  const out: Record<string, BatchItem> = {};
  const list = [...new Set(paths)];
  let used = 0, next = 0;
  const worker = async () => {
    while (next < list.length) {
      const p = list[next++];
      if (used >= maxBytes) { out[p] = { later: true }; continue; }
      try {
        const f = await mapFile(p, cacheDir, fetchImpl);
        if (used > 0 && used + f.b64.length > maxBytes) { out[p] = { later: true }; continue; }
        used += f.b64.length;
        out[p] = { b64: f.b64, cached: f.cached };
      } catch (e) { out[p] = { error: errText(e) }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
  return out;
}

/** Most the map cache in data/map-cache may hold; pruneMapCache deletes the oldest files above it. */
const CACHE_MAX_BYTES = 2e9;

/**
 * Keep the map cache under `maxBytes`: delete the least recently written files until it is at 80 % of it.
 * Run by the server at start and after every 500 new downloads; never throws.
 */
export async function pruneMapCache(cacheDir: string, maxBytes = CACHE_MAX_BYTES): Promise<{ files: number; bytes: number; deleted: number }> {
  const files: { f: string; n: number; t: number }[] = [];
  const walk = async (dir: string): Promise<void> => {
    let list: import('node:fs').Dirent[];
    try { list = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) await walk(f);
      else if (e.isFile()) { try { const st = await stat(f); files.push({ f, n: st.size, t: st.mtimeMs }); } catch { /* gone */ } }
    }
  };
  await walk(cacheDir);
  let bytes = files.reduce((s, x) => s + x.n, 0), deleted = 0;
  if (bytes > maxBytes) {
    files.sort((a, b) => a.t - b.t);
    for (const x of files) {
      if (bytes <= maxBytes * 0.8) break;
      try { await unlink(x.f); bytes -= x.n; deleted++; } catch { /* in use or gone */ }
    }
  }
  return { files: files.length - deleted, bytes, deleted };
}

let downloadsSincePrune = 0;
/** Counts fresh downloads; every 500th starts a prune in the background. */
function noteDownload(cacheDir: string): void {
  if (++downloadsSincePrune < 500) return;
  downloadsSincePrune = 0;
  pruneMapCache(cacheDir).catch(() => {});
}
