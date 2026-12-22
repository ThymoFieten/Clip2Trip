#!/usr/bin/env node
// Builds the inline map data for artifact/map.html (the block between /*GEO:BEGIN*/ and /*GEO:END*/):
//   WORLD_GEO   whole world at low detail (Natural Earth 110m, simplified), one feature per country, properties.c = ISO alpha-2
//   COUNTRIES   { "NZ": ["New Zealand", [[lngMin, latMin, lngMax, latMax], ...]], ... } from Natural Earth 10m.
//               Box 0 is the main land mass (used to fit the view); every box counts when checking a pin.
//   DETAIL_GEO  { "NZ": "<MultiPolygon coordinates as a JSON string>" } high-detail shapes (10m, simplified),
//               only for the countries given with --detail. The page parses one only when that country is tapped.
//
// Sources (jsdelivr): world-atlas@2 countries-110m.json + countries-10m.json (TopoJSON, ISO numeric ids),
// i18n-iso-countries@7 codes.json (alpha-2 <-> numeric) + langs/en.json (names).
//
// Usage:
//   node artifact/tools/build-geo.mjs [--src dir] [--detail NZ,JP] [--tol 0.0015] [--write]
// --src: a folder that already holds those four files (same names); otherwise they are fetched.
// --detail: countries that get a high-detail shape. Add a country here once it has pins, then rebuild.
// --write replaces the GEO block in artifact/map.html; otherwise the block is printed to stdout.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const TOL = Number(opt("--tol", "0.0015"));          // detail shapes, degrees
const WORLD_TOL = Number(opt("--world-tol", "0.2")); // low-detail world, degrees
const MIN_AREA = Number(opt("--min-area", "0.0004")); // deg^2, drops specks from detail shapes
const BOX_MIN_AREA = 0.05, BOX_GAP = 2, MAX_BOXES = 8;
const DETAIL = opt("--detail", "NZ").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
const SRC = opt("--src", null);

async function load(pkg, file) {
  if (SRC) return JSON.parse(readFileSync(path.join(SRC, path.basename(file)), "utf8"));
  const r = await fetch(`https://cdn.jsdelivr.net/npm/${pkg}/${file}`);
  if (!r.ok) throw new Error(`fetch ${pkg}/${file} failed ${r.status}`);
  return r.json();
}

// Minimal TopoJSON decoder (quantized arcs, delta encoded).
function decodeArcs(topo) {
  const [sx, sy] = topo.transform.scale, [tx, ty] = topo.transform.translate;
  return topo.arcs.map((arc) => {
    let x = 0, y = 0;
    return arc.map(([dx, dy]) => { x += dx; y += dy; return [x * sx + tx, y * sy + ty]; });
  });
}
function ringFromArcs(arcs, idxs) {
  const out = [];
  for (const i of idxs) {
    let a = i < 0 ? arcs[~i].slice().reverse() : arcs[i];
    if (out.length) a = a.slice(1);
    out.push(...a);
  }
  return out;
}
function polygons(topo) {
  const arcs = decodeArcs(topo);
  return topo.objects.countries.geometries.map((g) => {
    const list = g.type === "Polygon" ? [g.arcs] : g.type === "MultiPolygon" ? g.arcs : [];
    return { id: g.id, name: g.properties?.name, polys: list.map((poly) => poly.map((idxs) => ringFromArcs(arcs, idxs))) };
  });
}

function dp(pts, tol) {
  if (pts.length < 5) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-12;
    let md = -1, mi = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / L;
      const dd = L < 1e-11 ? Math.hypot(pts[i][0] - ax, pts[i][1] - ay) : d;
      if (dd > md) { md = dd; mi = i; }
    }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
// Closed ring: split at the farthest point from the start so DP has two open halves.
function simplifyRing(ring, tol) {
  const n = ring.length; let far = 0, fd = -1;
  for (let i = 0; i < n; i++) { const d = Math.hypot(ring[i][0] - ring[0][0], ring[i][1] - ring[0][1]); if (d > fd) { fd = d; far = i; } }
  const a = dp(ring.slice(0, far + 1), tol), b = dp(ring.slice(far), tol);
  return a.concat(b.slice(1));
}
const area = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]); return Math.abs(s / 2); };
const bbox = (r) => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (const [x, y] of r) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); } return [a, b, c, d]; };
const gap = (p, q) => Math.max(0, p[0] - q[2], q[0] - p[2], p[1] - q[3], q[1] - p[3]);
const round = (dp) => (v) => Math.round(v * 10 ** dp) / 10 ** dp;
function simplifyPoly(rings, tol, rnd) {
  return rings.map((r) => simplifyRing(r, tol).map(([x, y]) => [rnd(x), rnd(y)]))
    .map((r) => r.filter((p, i) => i === 0 || p[0] !== r[i - 1][0] || p[1] !== r[i - 1][1]))
    .filter((r) => r.length >= 4);
}

// Islands closer than BOX_GAP degrees join one group (no wrap across 180°, Natural Earth splits there).
// Groups are sorted by land area; group 0 is the main land mass.
// A ring that touches both sides of 180° (Fiji, Chukotka) is shifted east so its box stays narrow; lng may then exceed 180.
const unwrap = (rings) => (bbox(rings[0])[2] - bbox(rings[0])[0] > 180 ? rings.map((r) => r.map(([x, y]) => [x < 0 ? x + 360 : x, y])) : rings);
function clusters(polys) {
  const items = polys.map(unwrap).map((rings) => ({ rings, box: bbox(rings[0]), area: area(rings[0]) })).filter((p) => p.area > 0);
  const groups = [];
  for (const it of items.sort((a, b) => b.area - a.area)) {
    const near = groups.filter((g) => gap(g.box, it.box) <= BOX_GAP);
    const g = near[0] || (groups.push({ items: [], box: it.box.slice(), area: 0 }), groups[groups.length - 1]);
    for (const o of near.slice(1)) { g.items.push(...o.items); g.area += o.area; g.box = [Math.min(g.box[0], o.box[0]), Math.min(g.box[1], o.box[1]), Math.max(g.box[2], o.box[2]), Math.max(g.box[3], o.box[3])]; groups.splice(groups.indexOf(o), 1); }
    g.items.push(it); g.area += it.area;
    g.box = [Math.min(g.box[0], it.box[0]), Math.min(g.box[1], it.box[1]), Math.max(g.box[2], it.box[2]), Math.max(g.box[3], it.box[3])];
  }
  return groups.sort((a, b) => b.area - a.area);
}

const [w110, w10, codes, en] = await Promise.all([
  load("world-atlas@2", "countries-110m.json"), load("world-atlas@2", "countries-10m.json"),
  load("i18n-iso-countries@7", "codes.json"), load("i18n-iso-countries@7", "langs/en.json"),
]);
const byNum = new Map(codes.map(([a2, , num]) => [num, a2]));
const EXTRA = { Kosovo: "XK" }; // no ISO numeric id in Natural Earth
const a2Of = (c) => byNum.get(String(c.id ?? "").padStart(3, "0")) || EXTRA[c.name] || null;
const nameOf = (a2, fallback) => { const n = en.countries[a2]; return (Array.isArray(n) ? n[0] : n) || fallback; };

// Low-detail world
const r1 = round(1);
const features = [];
for (const c of polygons(w110)) {
  const a2 = a2Of(c);
  if (a2 === "AQ") continue; // Antarctica only adds a band of white at the bottom
  const coords = c.polys.map((rings) => simplifyPoly(rings, WORLD_TOL, r1)).filter((p) => p.length);
  if (coords.length) features.push({ type: "Feature", properties: { c: a2 }, geometry: { type: "MultiPolygon", coordinates: coords } });
}
const world = { type: "FeatureCollection", features };

// Boxes + detail shapes from 10m
const countries = {}, detail = {};
const r2 = round(2), r3 = round(3);
for (const c of polygons(w10)) {
  const a2 = a2Of(c);
  if (!a2 || a2 === "AQ" || countries[a2]) continue;
  const groups = clusters(c.polys);
  if (!groups.length) continue;
  const keep = groups.filter((g, i) => i === 0 || g.area >= BOX_MIN_AREA).slice(0, MAX_BOXES);
  countries[a2] = [nameOf(a2, c.name), keep.map((g) => [r2(g.box[0]), r2(g.box[1]), r2(g.box[2]), r2(g.box[3])])];
  if (DETAIL.includes(a2)) {
    // Only the main land mass and its nearby islands (for NZ: North, South and Stewart Island, not the Chathams).
    const out = groups[0].items.filter((it) => it.area >= MIN_AREA).map((it) => simplifyPoly(it.rings, TOL, r3)).filter((p) => p.length);
    out.sort((a, b) => area(b[0]) - area(a[0]));
    detail[a2] = JSON.stringify(out);
  }
}
for (const code of DETAIL) if (!detail[code]) console.error(`warning: no detail shape for ${code}`);

const block = [
  "const WORLD_GEO = " + JSON.stringify(world) + ";",
  "const COUNTRIES = " + JSON.stringify(countries) + ";",
  "const DETAIL_GEO = " + JSON.stringify(detail) + ";",
].join("\n");
console.error(`world features=${features.length} countries=${Object.keys(countries).length} detail=${Object.keys(detail).join(",")} bytes=${block.length}`);

if (flag("--write")) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const htmlPath = path.join(here, "..", "map.html");
  const html = readFileSync(htmlPath, "utf8");
  const re = /\/\*GEO:BEGIN\*\/[\s\S]*?\/\*GEO:END\*\//;
  if (!re.test(html)) throw new Error("GEO markers not found in map.html");
  writeFileSync(htmlPath, html.replace(re, () => "/*GEO:BEGIN*/\n" + block + "\n/*GEO:END*/"));
  console.error("wrote " + htmlPath);
} else {
  process.stdout.write(block + "\n");
}
