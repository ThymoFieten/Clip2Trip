/** The copy of the street map that a phone can read. */
import { sleep } from "../base/browser.js";
import { state } from "../base/state.js";
import { noteProblem } from "../store/problems.js";
import { hasMap, osmOff, OSM_HOST } from "../map/base.js";
import { pieceQueue, piecesInFlight, askPiece, b64bytes } from "../map/pieces.js";
import { osmStyle } from "../map/styles.js";
import { clone, canPlan, dbTry } from "../plan/store.js";
import { phoneCopy, phoneCopyOn, hashText } from "./pin-copy.js";

// ---------- Map copy for phones ----------
// A phone can't reach the computer and the page may not fetch, so the computer also copies the street map around the
// pins into storage: one document per tile, trimmed (slimTile) and gzipped. Coarse levels cover the region, level 10
// (towns, main roads) about 15 km around each pin; the phone stretches that level when zooming in further and reads
// only the tiles in view. ~300 pins are ~700 tiles, ~25 MB of the storage's 100 MB; only missing tiles are copied.
//   tiles/<z>-<x>-<y>  { gz }            map/tiles  { v, sizes: {<tile>: bytes}, styles, at }            map/style-<light|dark>  { json }
export const NOT_COPIED = "tile not copied";
const COPY_V = 1, COPY_ZOOM = 10, COPY_MAX_DOC = 240000;
const COPY_MAX_BYTES = 45e6; // trips and plans share this storage: the copy must never fill it
const COPY_LEVELS = [[0, 0], [1, 0.6], [2, 0.6], [3, 0.6], [4, 0.6], [5, 0.6], [6, 0.6], [8, 0.5], [COPY_ZOOM, 0.5]]; // [level, tiles around a pin]
function copyTiles(pins) {
  const out = new Set();
  for (const [z, m] of COPY_LEVELS) {
    const n = 2 ** z;
    for (const p of pins) {
      const lat = Math.max(-85, Math.min(85, p.lat)) * Math.PI / 180;
      const x = (p.lng + 180) / 360 * n, y = (1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2 * n;
      for (let i = Math.floor(x - m); i <= Math.floor(x + m); i++)
        for (let k = Math.max(0, Math.floor(y - m)); k <= Math.min(n - 1, Math.floor(y + m)); k++) out.add(`${z}-${((i % n) + n) % n}-${k}`);
    }
  }
  return [...out]; // coarse levels first: at the size limit only fine ones are missing
}
// A vector tile without what the phone's map doesn't draw: whole layers, and the names in 60 languages on every feature.
const SLIM_DROP = new Set(["building", "housenumber", "poi", "mountain_peak", "aerodrome_label"]);
const SLIM_KEEP = new Set(["class", "subclass", "name", "name:latin", "name:nonlatin", "name_en", "rank", "capital", "admin_level", "maritime", "disputed", "claimed_by", "iso_a2", "brunnel", "ramp", "ref", "ref_length", "network", "intermittent", "service"]);
const pbVar = (n) => { const o = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
const pbField = (no, bytes) => [Uint8Array.from([...pbVar(no * 8 + 2), ...pbVar(bytes.length)]), bytes];
function pbJoin(parts) { const u = new Uint8Array(parts.reduce((t, p) => t + p.length, 0)); let at = 0; for (const p of parts) { u.set(p, at); at += p.length; } return u; }
function pbNumber(b, at) { let v = 0, m = 1, c; do { c = b[at++]; v += (c & 127) * m; m *= 128; } while (c > 127); return [v, at]; }
// Every field of a message: { no, raw (with its tag), body (length-delimited ones) }.
function pbFields(b) {
  const out = [];
  for (let at = 0; at < b.length;) {
    const start = at; let tag, n; [tag, at] = pbNumber(b, at);
    const type = tag % 8, no = Math.floor(tag / 8);
    if (type === 2) { [n, at] = pbNumber(b, at); const body = b.subarray(at, at + n); at += n; out.push({ no, body, raw: b.subarray(start, at) }); }
    else { if (type === 0) [, at] = pbNumber(b, at); else if (type === 5) at += 4; else if (type === 1) at += 8; else throw new Error("not a vector tile"); out.push({ no, raw: b.subarray(start, at) }); }
  }
  return out;
}
function slimTile(bytes) {
  const text = new TextDecoder(), out = [];
  for (const l of pbFields(bytes)) {
    if (l.no !== 3) continue;
    const fs = pbFields(l.body), name = text.decode(fs.find((f) => f.no === 1).body);
    if (SLIM_DROP.has(name)) continue;
    const keys = fs.filter((f) => f.no === 3).map((f) => text.decode(f.body)), vals = fs.filter((f) => f.no === 4);
    const kn = new Map(), vn = new Map(), parts = fs.filter((f) => ![2, 3, 4].includes(f.no)).map((f) => f.raw);
    const idx = (m, i) => { if (!m.has(i)) m.set(i, m.size); return m.get(i); };
    for (const f of fs) {
      if (f.no !== 2) continue;
      const fp = [];
      for (const a of pbFields(f.body)) {
        if (a.no === 1) continue; // feature id
        if (a.no !== 2) { fp.push(a.raw); continue; }
        const tags = [];
        for (let at = 0, k, v; at < a.body.length;) { [k, at] = pbNumber(a.body, at); [v, at] = pbNumber(a.body, at); if (SLIM_KEEP.has(keys[k])) tags.push(...pbVar(idx(kn, k)), ...pbVar(idx(vn, v))); }
        if (tags.length) fp.push(...pbField(2, Uint8Array.from(tags)));
      }
      parts.push(...pbField(2, pbJoin(fp)));
    }
    for (const k of kn.keys()) parts.push(...pbField(3, new TextEncoder().encode(keys[k])));
    for (const v of vn.keys()) parts.push(vals[v].raw);
    out.push(...pbField(3, pbJoin(parts)));
  }
  return pbJoin(out);
}
const squeeze = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
function bytesB64(u) { let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); }
// The phone's style: the same colours and lines, without symbol sheets and font files (the phone's own fonts draw the
// names), its tiles from storage.
function copyStyle(style) {
  const s = clone(style);
  delete s.sprite; delete s.glyphs;
  s.sources = { openmaptiles: { type: "vector", tiles: ["rb://copy/{z}/{x}/{y}.pbf"], minzoom: 0, maxzoom: COPY_ZOOM,
    attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>' } };
  s.layers = s.layers.filter((l) => !l.source || (l.source === "openmaptiles" && !SLIM_DROP.has(l["source-layer"])));
  for (const l of s.layers) { if (l.layout) for (const k of Object.keys(l.layout)) if (k.startsWith("icon-")) delete l.layout[k]; }
  s.layers = s.layers.filter((l) => !(l.paint && l.paint["fill-pattern"]) && (l.type !== "symbol" || (l.layout && l.layout["text-field"])));
  return s;
}
export let mapCopying = false;
export async function copyMap() {
  // Only where another device reads this storage: not with npm start, whose storage stays on this computer.
  if (mapCopying || !hasMap || typeof CompressionStream === "undefined" || (window.claude && window.claude.standalone)) return;
  const ok = () => phoneCopy.on !== false && state.mode === "sql" && state.host === "up" && canPlan() && !state.loadError && state.pins.length > 0;
  if (!ok() || osmOff) return;
  mapCopying = true;
  const save = async (path, body) => { // storage has a rate limit: wait and go on
    for (let i = 0; ; i++) { try { return await dbTry(() => state.db.doc(path).set(body)); } catch (e) { if (!e || e.code !== "resource_exhausted" || i >= 4) throw e; await sleep(5000 * (i + 1)); } }
  };
  try {
    if (!(await phoneCopyOn())) return;
    const snap = await dbTry(() => state.db.doc("map/tiles").get());
    if (snap.metadata && snap.metadata.fromCache) return;
    const old = (snap.exists && snap.data()) || {}, have = new Map(Object.entries((old.v === COPY_V && old.sizes) || {}));
    const want = copyTiles(state.pins), wanted = new Set(want), todo = want.filter((k) => !have.has(k)), gone = [...have.keys()].filter((k) => !wanted.has(k));
    const styles = {};
    for (const n of ["light", "dark"]) { const json = JSON.stringify(copyStyle(await osmStyle(n === "dark"))); styles[n] = hashText(json); if (!old.styles || old.styles[n] !== styles[n]) await save("map/style-" + n, { json }); }
    const note = () => {
      phoneCopy.tiles = { have: have.size, want: want.length };
      return save("map/tiles", { v: COPY_V, sizes: Object.fromEntries(have), styles, at: Date.now() });
    };
    phoneCopy.tiles = { have: want.length - todo.length, want: want.length };
    if (gone.length) { for (const k of gone) have.delete(k); await note(); for (const k of gone) await dbTry(() => state.db.doc("tiles/" + k).delete()); }
    else if (JSON.stringify(old.styles) !== JSON.stringify(styles)) await note();
    let used = [...have.values()].reduce((t, n) => t + n, 0), url = "";
    for (let i = 0; i < todo.length && used < COPY_MAX_BYTES && ok(); i += 12) {
      while (pieceQueue.length || piecesInFlight) await sleep(500); // the map on screen goes first
      url ||= JSON.parse(new TextDecoder().decode(await askPiece("planet"))).tiles[0].slice(OSM_HOST.length);
      const round = todo.slice(i, i + 12);
      const raw = await Promise.all(round.map((key) => { const [z, x, y] = key.split("-"); return askPiece(url.replace("{z}", z).replace("{x}", x).replace("{y}", y)); }));
      for (let k = 0; k < round.length && used < COPY_MAX_BYTES; k++) { // one write at a time
        const gz = bytesB64(await squeeze(slimTile(raw[k]), new CompressionStream("gzip")));
        const fits = gz.length <= COPY_MAX_DOC; // too big for one document: noted as 0, the phone shows the level above
        if (fits) await save("tiles/" + round[k], { gz });
        have.set(round[k], fits ? gz.length : 0); used += fits ? gz.length : 0;
      }
      await note();
      await sleep(1500);
    }
  } catch (e) { console.warn("Copying the map for phones failed", e); noteProblem("map copy for phones", e); }
  finally { mapCopying = false; }
}
// On the phone: which tiles the copy has, then one tile at a time.
export async function loadMapCopy() {
  const snap = await dbTry(() => state.db.doc("map/tiles").get()).catch(() => null), d = snap && snap.exists ? snap.data() : null;
  state.mapCopy = d && d.v === COPY_V && d.sizes && typeof DecompressionStream !== "undefined" ? new Set(Object.keys(d.sizes).filter((k) => d.sizes[k])) : null;
}
export async function copiedTile(path) {
  const key = path.slice("copy/".length, -".pbf".length).replaceAll("/", "-");
  // An error, not a 404: MapLibre takes a 404 as an empty tile, but after an error it asks for the level above.
  if (!state.mapCopy || !state.mapCopy.has(key)) throw new Error(NOT_COPIED);
  const read = () => dbTry(() => state.db.doc("tiles/" + key).get());
  const snap = await read().catch(async (e) => { if (!e || e.code !== "resource_exhausted") throw e; await sleep(2000); return read(); });
  if (!snap.exists) throw new Error(NOT_COPIED);
  return squeeze(b64bytes(snap.data().gz), new DecompressionStream("gzip"));
}

