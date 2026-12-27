#!/usr/bin/env node
// The demo on GitHub Pages: the real map (artifact/src) with sample reels and one trip in it, as a single static page.
// No server, no AI, nothing is saved. The street map comes straight from OpenFreeMap.
//   npm run build-demo              writes dist/demo/index.html
//   npm run build-demo -- --links   only checks that the videos are still online and name their places (needs yt-dlp)
//   npm run build-demo -- --roads   first fetches the trip's roads again (after a change of its route)
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPage } from "./build-page.mjs";
import { mock, pins, reels, routeLegs } from "../demo/data.mjs";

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

/** As ytdlpBin() in lib/local/ytdlp.ts: Node started from PowerShell doesn't find winget's yt-dlp by its short name. */
function ytdlp() {
  const winget = join(process.env.LOCALAPPDATA || "", "Microsoft", "WinGet", "Links", "yt-dlp.exe");
  return process.env.YTDLP_PATH?.trim() || (process.platform === "win32" && existsSync(winget) ? winget : "yt-dlp");
}

async function checkLinks() {
  const bin = ytdlp(), noStart = await new Promise((ok) => execFile(bin, ["--version"], { timeout: 40_000 }, (e) => ok(e)));
  if (noStart) { console.log(`Can't check the videos: yt-dlp doesn't start (${noStart.code || noStart.message}). Install it, or put its full path in YTDLP_PATH.`); process.exitCode = 1; return; }
  const todo = [...reels], run = (url) => new Promise((ok) => execFile(bin, ["--encoding", "utf-8", "--skip-download", "--no-warnings", "--print", "description", url], { timeout: 40_000 }, (e, out, err) => ok(e ? { why: (err || e.message).trim().split("\n").at(-1).slice(0, 200) } : { text: out })));
  let bad = 0;
  await Promise.all([1, 2, 3].map(async () => {
    for (let r; (r = todo.shift());) {
      const { text, why } = await run(r.permalink), gone = pins.filter((p) => p.reel_id === r.id && !(text || "").includes(p.evidence_quote)).map((p) => p.evidence_quote);
      if (why || gone.length) { bad++; console.log(`${r.permalink}: ${why ? "can't be opened: " + why : "caption doesn't have: " + gone.join(", ")}`); }
    }
  }));
  console.log(`${reels.length - bad} of ${reels.length} videos are fine`);
  if (bad) process.exitCode = 1;
}

/** The page as it goes online. Throws when the map no longer has the lines the demo changes. */
export function demoPage(map = buildPage()) {
  const js = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
  const put = (from, to) => { if (map.split(from).length !== 2) throw new Error("build-demo: the map no longer has exactly one: " + from); map = map.replace(from, () => to); };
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
// Every visit starts the same: the trip with its plan open, its roads known. Everyone's places are one click away.
try {
  for (const k of Object.keys(localStorage)) if (k.startsWith("clip2trip.")) localStorage.removeItem(k);
  localStorage.setItem("clip2trip.person", "all");
  localStorage.setItem("clip2trip.trip", ${js(mock.trips[0].id)});
  localStorage.setItem("clip2trip.view", '{"panel":"plan"}');
  localStorage.setItem("clip2trip.lines", ${js(readFileSync(ROADS, "utf8").trim())});
} catch { /* storage blocked: the route is drawn straight */ }
</script>
${map}
<script>
// The whole route beside the plan: fitted once the plan is in the panel, because the panel's size counts.
(function fit(tries) { if (state.panel === "plan" && curPlan()) requestAnimationFrame(() => setCountry(tripStart(), false)); else if (tries) requestAnimationFrame(() => fit(tries - 1)); })(600);
</script>
</body></html>
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes("--links")) { await checkLinks(); process.exit(); }
  if (process.argv.includes("--roads")) await fetchRoads();
  mkdirSync(at("../../dist/demo"), { recursive: true });
  writeFileSync(at("../../dist/demo/index.html"), demoPage());
  console.log("dist/demo/index.html is ready");
}
