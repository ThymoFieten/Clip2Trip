#!/usr/bin/env node
// The demo on GitHub Pages: the real map (artifact/map.html) with sample reels and one trip in it, as a single static page.
// No server, no AI, nothing is saved. The street map comes straight from OpenFreeMap.
//   npm run build-demo              writes dist/demo/index.html
//   npm run build-demo -- --roads   first fetches the trip's roads again (after a change of its route)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mock, routeLegs } from "../demo/data.mjs";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const ROADS = at("../demo/roads.json");
const REPO = "https://github.com/ThymoFieten/Clip2Trip";

async function fetchRoads() {
  const r4 = (v) => Math.round(v * 1e4) / 1e4, out = [];
  for (const [a, b] of routeLegs) {
    const res = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=full&geometries=geojson`, { headers: { "user-agent": "Clip2Trip build-demo" } });
    const line = (await res.json()).routes[0].geometry.coordinates, step = Math.max(1, line.length / 150);
    out.push([[a, b].map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join(";"), Array.from({ length: Math.ceil(line.length / step) }, (_, i) => line[Math.floor(i * step)]).concat([line.at(-1)]).map(([x, y]) => [r4(x), r4(y)])]);
    await new Promise((ok) => setTimeout(ok, 1100)); // the public router allows one request a second
  }
  writeFileSync(ROADS, JSON.stringify(out) + "\n");
}

/** The page as it goes online. Throws when map.html no longer has the lines the demo changes. */
export function demoPage(map = readFileSync(at("../map.html"), "utf8")) {
  map = map.replace(/\r\n/g, "\n");
  const js = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
  const put = (from, to) => { if (map.split(from).length !== 2) throw new Error("build-demo: map.html no longer has exactly one: " + from); map = map.replace(from, () => to); };
  put("const MOCK = null;", `const MOCK = ${js(mock)};`);
  put('const street = state.mode === "sql" && state.host === "up" && !osmOff;', "const street = !osmOff;");
  put('  if (!state.mcp) throw new Error("no computer");\n', `  return Object.fromEntries(await Promise.all(paths.map(async (p) => {
    try { const r = await fetch(OSM_HOST + p); if (!r.ok) throw new Error("HTTP " + r.status); return [p, { b64: bytesB64(new Uint8Array(await r.arrayBuffer())) }]; }
    catch (e) { return [p, { error: String(e.message || e) }]; }
  })));\n`);
  put('<div class="modebadge" id="modeBadge" hidden>Sample data</div>', `<a class="modebadge" id="modeBadge" href="${REPO}" hidden>Sample data. Get Clip2Trip on GitHub</a>`);
  const icon = encodeURIComponent(readFileSync(at("../../docs/brand/icon-small.svg"), "utf8"));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="description" content="Travel reels as pins on a map, and a day-by-day trip made from them. A demo of Clip2Trip with sample data.">
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${icon}">
<style>:root{padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0}[hidden]{display:none!important}
/* No bot or server here, so no inbox and settings; the link sits above the logo, clear of the map credits. */
#inboxBtn,#settingsBtn{display:none!important}#modeBadge.modebadge{bottom:calc(80px + env(safe-area-inset-bottom,0px))}</style>
</head><body>
<script>
// Every visit starts the same: everyone's places on the world map, the trip's roads known.
try {
  for (const k of Object.keys(localStorage)) if (k.startsWith("clip2trip.")) localStorage.removeItem(k);
  localStorage.setItem("clip2trip.person", "all");
  localStorage.setItem("clip2trip.lines", ${js(readFileSync(ROADS, "utf8").trim())});
} catch { /* storage blocked: the route is drawn straight */ }
</script>
${map}
<script>setCountry(null, false);</script>
</body></html>
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes("--roads")) await fetchRoads();
  mkdirSync(at("../../dist/demo"), { recursive: true });
  writeFileSync(at("../../dist/demo/index.html"), demoPage());
  console.log("dist/demo/index.html is ready");
}
