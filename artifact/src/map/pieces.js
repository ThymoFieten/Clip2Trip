/** Pieces of the street map (tiles, fonts, symbols): asked for in batches and kept in the browser. */
import { SERVER } from "../base/constants.js";
import { sleep } from "../base/browser.js";
import { state } from "../base/state.js";
import { noteProblem } from "../store/problems.js";
import { OSM_HOST, hasMap } from "./base.js";
import { copiedTile } from "../phone/map-copy.js";
import { toolValue } from "../screens/update.js";

// --- map pieces (tiles, fonts, symbols) from the computer: gathered into few calls, kept in the browser ---
// The desktop app rate-limits tool calls, so requests wait 60 ms and go out together (map_files, up to 40 paths),
// at most 2 calls at a time; a rate-limit answer pauses the queue and retries (1, 2, 4, 8 s).
export const pieceQueue = [];
export let piecesInFlight = 0, pieceTimer = 0, piecesPausedUntil = 0;
export const rateLimited = (e) => /rate.?limit/i.test(String((e && e.message) || e));
export const b64bytes = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
async function callPieces(paths) {
  if (!state.mcp) throw new Error("no computer");
  return (toolValue(await state.mcp.callTool(SERVER, "map_files", { paths }, { cache: false })) || {}).files || {};
}
function schedulePieces() { if (!pieceTimer) pieceTimer = setTimeout(pumpPieces, 60); }
function pumpPieces() {
  pieceTimer = 0;
  while (pieceQueue.length && piecesInFlight < 2) {
    const wait = piecesPausedUntil - Date.now();
    if (wait > 0) { pieceTimer = setTimeout(pumpPieces, wait); return; }
    const jobs = pieceQueue.splice(0, 40).filter((j) => !(j.signal && j.signal.aborted));
    if (!jobs.length) continue;
    piecesInFlight++;
    (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          const files = await callPieces(jobs.map((j) => j.path));
          for (const j of jobs) {
            const v = files[j.path];
            if (v && v.later) { pieceQueue.unshift(j); continue; }
            if (!v || typeof v.b64 !== "string") { const err = new Error((v && v.error) || "no answer for " + j.path); noteProblem("map pieces", String(err.message).replace(/\S*\/\S*/g, "<path>")); j.reject(err); continue; }
            j.resolve(b64bytes(v.b64));
          }
          break;
        } catch (e) {
          if (rateLimited(e) && attempt < 4) { const ms = 1000 * 2 ** attempt; piecesPausedUntil = Math.max(piecesPausedUntil, Date.now() + ms); await sleep(ms); continue; }
          noteProblem("map_files", e);
          for (const j of jobs) j.reject(e);
          break;
        }
      }
      piecesInFlight--; schedulePieces();
    })();
  }
}
export const askPiece = (path, signal) => new Promise((resolve, reject) => { pieceQueue.push({ path, resolve, reject, signal }); schedulePieces(); });

// Pieces seen before come from this browser (IndexedDB "map-pieces", newest ~60 MB). Styles and the tile index are
// not kept here: they change; tiles, fonts and symbol sheets have fixed addresses.
const PIECE_MAX = 60e6;
const pieceCache = (() => {
  let dbp = null, total = null;
  const req = (r) => new Promise((res) => { r.onsuccess = () => res(r.result); r.onerror = () => res(null); });
  const open = () => (dbp ??= new Promise((res) => {
    try {
      const r = indexedDB.open("map-pieces", 1);
      r.onupgradeneeded = () => { const s = r.result.createObjectStore("p", { keyPath: "k" }); s.createIndex("t", "t"); };
      r.onsuccess = () => res(r.result); r.onerror = () => res(null); r.onblocked = () => res(null);
    } catch { res(null); }
  }));
  async function size(db) {
    if (total != null) return total;
    total = 0;
    await new Promise((res) => {
      const c = db.transaction("p").objectStore("p").openCursor();
      c.onsuccess = () => { const cur = c.result; if (!cur) return res(); total += cur.value.n || 0; cur.continue(); };
      c.onerror = () => res();
    });
    return total;
  }
  async function trim(db) {
    await new Promise((res) => {
      const tx = db.transaction("p", "readwrite"), c = tx.objectStore("p").index("t").openCursor();
      c.onsuccess = () => { const cur = c.result; if (!cur || total <= PIECE_MAX * 0.8) return res(); total -= cur.value.n || 0; cur.delete(); cur.continue(); };
      c.onerror = () => res();
    });
  }
  return {
    keep: (path) => /\.(pbf|png)$/.test(path) || path.startsWith("sprites/"),
    async get(k) { try { const db = await open(); if (!db) return null; const v = await req(db.transaction("p").objectStore("p").get(k)); return v ? v.b : null; } catch { return null; } },
    async put(k, b) {
      try {
        const db = await open(); if (!db) return;
        await size(db);
        db.transaction("p", "readwrite").objectStore("p").put({ k, b, n: b.byteLength, t: Date.now() });
        total += b.byteLength;
        if (total > PIECE_MAX) await trim(db);
      } catch { /* no room or no IndexedDB: the computer still has it */ }
    },
  };
})();
async function getPiece(path, signal) {
  if (pieceCache.keep(path)) {
    const hit = await pieceCache.get(path);
    if (hit) return new Uint8Array(hit);
  }
  const bytes = path.startsWith("copy/") ? await copiedTile(path) : await askPiece(path, signal);
  if (bytes.byteLength && pieceCache.keep(path)) pieceCache.put(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  return bytes;
}
export const toLocal = (s) => (typeof s === "string" ? s.split(OSM_HOST).join("rb://") : s);
if (hasMap) maplibregl.addProtocol("rb", async (params, ac) => {
  const path = params.url.slice("rb://".length);
  const bytes = await getPiece(path, ac && ac.signal);
  if (params.type === "json") {
    const j = JSON.parse(new TextDecoder().decode(bytes));
    if (Array.isArray(j.tiles)) j.tiles = j.tiles.map(toLocal);
    return { data: j };
  }
  return { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
});

