import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { createProvider, readLlmConfig, RED_JPEG } from '../../lib/llm/index.js';
import { LogRing } from '../../lib/local/diag.js';
import { Store } from '../../lib/local/store.js';
import { createClip2Trip } from '../../lib/local/tools.js';
import { slimPage } from '../../lib/local/publish-page.js';
import { buildPage } from '../../artifact/tools/build-page.mjs';
import { standalonePage, startWebServer } from '../../lib/web/server.js';
import { chatAnswer, fakeEndpoint } from '../helpers/fake-llm.js';
import { fakeTelegram, text, TOKEN } from '../helpers/fake-telegram.js';

// The click-through tests run the real thing: the page (artifact/src) in a real browser, the real web server and
// tools (npm start), the real database in a temp folder. Only the internet is fake: the Telegram Bot API, the reel
// pages, OpenStreetMap, the road router and the AI model. No yt-dlp here, so media is the page's cover and caption.

/** Places the fake OpenStreetMap knows. */
const OSM: Record<string, { lat: number; lng: number; cc: string; type: [string, string] }> = {
  'Cathedral Cove': { lat: -36.8277, lng: 175.7903, cc: 'nz', type: ['natural', 'beach'] },
  'Hot Water Beach': { lat: -36.8889, lng: 175.8231, cc: 'nz', type: ['natural', 'beach'] },
  'Roys Peak': { lat: -44.638, lng: 169.069, cc: 'nz', type: ['natural', 'peak'] },
  'Fushimi Inari Taisha': { lat: 34.9671, lng: 135.7727, cc: 'jp', type: ['tourism', 'attraction'] },
  Auckland: { lat: -36.8509, lng: 174.7645, cc: 'nz', type: ['place', 'city'] },
  Hahei: { lat: -36.8413, lng: 175.8037, cc: 'nz', type: ['place', 'village'] },
};
const km = (a: number[], b: number[]) => Math.hypot(a[1]! - b[1]!, (a[0]! - b[0]!) * Math.cos((a[1]! * Math.PI) / 180)) * 111;

/** The street map host: one style, and the same small tile everywhere (a town, and house numbers the phone copy drops). */
function streetMap(path: string): Response {
  const f = (no: number, v: number | string | Buffer): Buffer => {
    if (typeof v === 'number') return Buffer.from([no * 8, ...(v > 127 ? [(v & 127) | 128, v >> 7] : [v])]);
    const b = Buffer.from(v as string); return Buffer.concat([Buffer.from([no * 8 + 2, b.length]), b]);
  };
  const layer = (name: string) => f(3, Buffer.concat([f(15, 2), f(1, name), f(2, Buffer.concat([f(2, Buffer.from([0, 0, 1, 1, 2, 2])), f(3, 1), f(4, Buffer.from([9, 128, 32, 128, 32]))])),
    f(3, 'name'), f(3, 'class'), f(3, 'name:fr'), f(4, f(1, 'Testtown')), f(4, f(1, 'town')), f(4, f(1, 'Ville')), f(5, 4096)]));
  if (path.startsWith('/styles/')) return Response.json({ version: 8, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf', sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } }, layers: [
    { id: 'background', type: 'background', paint: { 'background-color': path.includes('dark') ? '#222' : '#eee' } },
    { id: 'town', type: 'symbol', source: 'openmaptiles', 'source-layer': 'place', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'] } }] });
  if (path === '/planet') return Response.json({ tilejson: '3.0.0', minzoom: 0, maxzoom: 14, tiles: ['https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf'] });
  return path.endsWith('.pbf') && path.startsWith('/planet/') ? new Response(new Uint8Array(Buffer.concat([layer('place'), layer('housenumber')]))) : new Response('', { status: 503 });
}

/**
 * The map libraries the page loads from a CDN, downloaded once per test file and tried again when that fails: without
 * them the page works on without a map, and a test would wait for a map that never comes.
 */
const LIBRARIES = /^https:\/\/(cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com)\//;
const downloads = new Map<string, Promise<{ body: Buffer; contentType: string }>>();
async function download(url: string, get: typeof fetch): Promise<{ body: Buffer; contentType: string }> {
  for (let i = 1; ; i++) {
    try {
      const r = await get(url, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return { body: Buffer.from(await r.arrayBuffer()), contentType: r.headers.get('content-type') ?? '' };
    } catch (e) {
      if (i === 4) throw new Error(`could not download ${url}: ${e}`);
      await new Promise((ok) => setTimeout(ok, 1000 * i));
    }
  }
}

/** How long after a click the desktop app still runs a tool that changes data (Chrome's user activation: 5 s). */
export const GATE_MS = 5000;

export interface World {
  url: string;
  tg: ReturnType<typeof fakeTelegram>;
  /** Share a reel with the bot: its page has this caption. */
  share(from: number, code: string, caption: string): void;
  say(from: number, words: string): void;
  /** What the AI model answers, by a piece of text that must be in the prompt (newest rule first). */
  ai: { has: string; answer: (prompt: string) => unknown }[];
  aiCalls: string[];
  /** Every page opened so far, closed ones too (their script errors are in `errors`). */
  pages: Page[];
  store<T>(fn: (s: Store) => Promise<T>): Promise<T>;
  /** A fresh browser profile on the map. `phone`: 390×844 touch, in claude.ai's app, where the computer is out of reach. */
  /** `at`: another address than npm start's own (the phone link). */
  open(o?: { phone?: boolean; host?: 'up' | 'never' | 'late' | 'off'; dark?: boolean; at?: string; /** Someone the owner shared the map with, who runs a Clip2Trip server of their own. */ as?: 'editor' | 'viewer'; /** false: no click gate (npm start) */ gate?: boolean }): Promise<Page>;
  close(): Promise<void>;
}

async function launch(): Promise<Browser> {
  const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--host-resolver-rules=MAP phone.test 127.0.0.1'];
  const errors: string[] = [];
  for (const channel of ['chrome', 'msedge', undefined]) {
    try { return await chromium.launch({ channel, args, headless: !process.env.HEADED }); } catch (e) { errors.push(String(e).split('\n')[0]!); }
  }
  throw new Error('No Chrome or Edge found for the click-through tests (or run: npx playwright-core install chromium).\n' + errors.join('\n'));
}

export async function startWorld(): Promise<World> {
  // What was started, so a start that fails halfway (no browser here) also stops everything and removes its folder.
  const undo: (() => unknown)[] = [];
  const close = async () => {
    const errors: unknown[] = [];
    while (undo.length) try { await undo.pop()!(); } catch (e) { errors.push(e); }
    if (errors.length) throw errors[0];
  };
  try { return { ...(await build(undo)), close }; } catch (e) { await close().catch(() => {}); throw e; }
}

async function build(undo: (() => unknown)[]): Promise<Omit<World, 'close'>> {
  // E2E_PUBLISHED=1: the smaller copy that goes to claude.ai (npm run prepare-map) instead of the map as it is. Made before
  // the chdir below: esbuild's process keeps the folder it started in, and Windows then can't delete that.
  const published = process.env.E2E_PUBLISHED ? slimPage(buildPage()) : null;
  const tmp = mkdtempSync(join(tmpdir(), 'clip2trip-e2e-'));
  undo.push(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }));
  const env = { ...process.env }, realFetch = globalThis.fetch, cwd = process.cwd();
  undo.push(() => {
    globalThis.fetch = realFetch;
    for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
    Object.assign(process.env, env);
    process.chdir(cwd);
  });
  process.chdir(tmp); // the server reads .env again as it runs: never the one of this checkout
  for (const k of Object.keys(process.env)) if (/^(IG|LLM|GROQ|TELEGRAM|CLIP2TRIP)_/.test(k)) delete process.env[k];
  Object.assign(process.env, {
    CLIP2TRIP_DB: join(tmp, 'pglite'), CLIP2TRIP_MAP_CACHE: join(tmp, 'map'), CLIP2TRIP_BACKUPS: join(tmp, 'backups'),
    CLIP2TRIP_CHANNELS: 'telegram', TELEGRAM_BOT_TOKEN: TOKEN,
    YTDLP_PATH: process.execPath, // answers --version, fails on any reel: the next media steps take over
  });

  const tg = fakeTelegram();
  const captions = new Map<string, string>();
  let mid = 1;
  const now = () => Math.floor((Date.now() - Date.parse('2026-12-18T10:00:00Z')) / 1000);
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
    if (url.hostname === '127.0.0.1') return realFetch(input, init);
    if (url.hostname === 'api.telegram.org') return tg.fetchImpl(url.href, init);
    if (url.hostname === 'cdn.test') return new Response(Buffer.from(RED_JPEG, 'base64'));
    if (url.hostname === 'www.instagram.com') {
      const caption = captions.get(/\/(?:reel|p)\/([^/]+)/.exec(url.pathname)?.[1] ?? '');
      return caption == null || url.pathname.includes('embed') ? new Response('', { status: 404 })
        : new Response(`<meta property="og:image" content="https://cdn.test/cover.jpg"><meta property="og:description" content="1 likes - robin on Instagram: &quot;${caption}&quot;">`);
    }
    if (url.hostname === 'nominatim.openstreetmap.org') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      return json(Object.entries(OSM).filter(([n]) => q.includes(n.toLowerCase())).map(([name, p]) => ({
        name, display_name: name, lat: String(p.lat), lon: String(p.lng), category: p.type[0], type: p.type[1], address: { country_code: p.cc }, namedetails: { name },
      })));
    }
    if (url.hostname.startsWith('photon')) {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      return json({ features: Object.entries(OSM).filter(([n]) => n.toLowerCase().startsWith(q)).map(([name, p]) => ({
        geometry: { coordinates: [p.lng, p.lat] }, properties: { name, countrycode: p.cc.toUpperCase(), country: p.cc, osm_key: p.type[0], osm_value: p.type[1] },
      })) });
    }
    const pts = /\/([-\d.]+),([-\d.]+);([-\d.]+),([-\d.]+)$/.exec(url.pathname);
    if (pts) {
      const [a, b] = [[+pts[1]!, +pts[2]!], [+pts[3]!, +pts[4]!]];
      const d = km(a, b) * 1.3;
      return json({ code: 'Ok', routes: [{ distance: d * 1000, duration: (d / 60) * 3600, geometry: { type: 'LineString', coordinates: [a, b] } }] });
    }
    if (url.hostname === 'tiles.openfreemap.org') return process.env.E2E_REAL_MAP ? realFetch(input, init) : streetMap(url.pathname);
    return new Response('', { status: 503 });
  }) as typeof fetch;

  const ai: World['ai'] = [], aiCalls: string[] = [];
  const ep = await fakeEndpoint((s) => {
    const c = s.body.messages.at(-1).content, prompt = typeof c === 'string' ? c : c.find((p: any) => p.type === 'text').text;
    aiCalls.push(prompt);
    const rule = [...ai].reverse().find((r) => prompt.includes(r.has));
    return rule ? { json: chatAnswer(JSON.stringify(rule.answer(prompt))) } : { status: 400, json: { error: { message: 'no rule for this prompt: ' + prompt.slice(0, 200) } } };
  });
  undo.push(() => ep.close());
  const provider = createProvider(readLlmConfig({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_API_KEY: 'sk-test', LLM_MODEL: 'fake-vision', LLM_VISION: 'yes', LLM_MAX_IMAGES: '3' }));
  const bot = createClip2Trip({ version: 'test', logRing: new LogRing(), runtime: 'test' });
  undo.push(() => bot.shutdown());
  const web = await startWebServer({ server: bot.server, shared: bot.shared, provider, port: 0, log: () => {},
    ...(published ? { page: (boot: string) => standalonePage(boot, published) } : {}),
    // A phone comes in on a network name, not on 127.0.0.1: plain http there has fewer browser features, as on real Wi-Fi.
    phone: { port: 0, bind: '127.0.0.1', addresses: async () => [{ kind: 'wifi', address: 'phone.test' }, { kind: 'tailscale', address: '100.100.1.2' }] } });
  undo.push(() => web.close());
  const browser = await launch();
  undo.push(() => browser.close());
  const contexts: BrowserContext[] = [], pages: Page[] = [];
  undo.push(async () => { for (const c of contexts) await c.close(); });

  return {
    url: web.url, tg, ai, aiCalls, pages,
    share(from, code, caption) {
      captions.set(code, caption);
      tg.add(text(mid++, from, now(), `https://www.instagram.com/reel/${code}/`));
    },
    say: (from, words) => tg.add(text(mid++, from, now(), words)),
    store: (fn) => bot.shared.use(fn),
    async open({ phone = false, at = web.url, host = phone && at === web.url ? 'never' : 'up', dark = false, gate = true, as } = {}) {
      const ctx = await browser.newContext({
        viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, hasTouch: phone, isMobile: phone, colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce',
      });
      contexts.push(ctx);
      ctx.setDefaultTimeout(15_000);
      const page = await ctx.newPage();
      pages.push(page);
      page.on('pageerror', (e) => errors.push(e.message));
      const errors: string[] = ((page as any).errors = []);
      await ctx.route(LIBRARIES, async (route) => {
        const url = route.request().url();
        if (!downloads.has(url)) downloads.set(url, download(url, realFetch));
        const file = await downloads.get(url)!.catch((e) => { errors.push(e.message); return null; });
        // The page can be closed by now; then there is nothing to answer.
        await (file ? route.fulfill({ ...file, headers: { 'access-control-allow-origin': '*' } }) : route.abort()).catch(() => {});
      });
      // append(null) prints the word "null" on the screen: report it as a page error, on every screen the tests open.
      await page.addInitScript(`for (const k of ["append", "prepend", "replaceChildren"]) {
        const real = Element.prototype[k];
        Element.prototype[k] = function (...kids) {
          if (kids.some((x) => x == null || x === false)) { const e = new Error(k + "() would print " + kids.find((x) => x == null || x === false) + " in ." + this.className + "#" + this.id); setTimeout(() => { throw e; }); }
          return real.apply(this, kids);
        };
      }`);
      // claude.ai: the storage is the same on every device, the computer's tools are declared everywhere, but a phone
      // refuses each call, and the desktop app does too until its local servers are up. Texts as seen in the apps.
      if (as) await page.addInitScript(`
        // The storage refuses what the declared rules don't allow this person (docs/publish-artifact.md), as claude.ai does.
        let rt; const seen = (window.__guest = { tools: [], refused: [] });
        const runtime = () => (rt ??= createStandalone(window.__CLIP2TRIP__));
        const may = (path) => ${as === 'editor'} && /^(trips|locks)\\//.test(path);
        const guard = (ref) => new Proxy(ref, { get: (t, k) => {
          if (k === "doc" || k === "collection") return (p) => guard(t[k](p));
          if (["set", "swap", "update", "delete"].includes(k) && t[k] && !may(t.path)) return async () => { seen.refused.push(t.path); throw { code: "invalid_argument", message: "refused by the rules" }; };
          return typeof t[k] === "function" ? t[k].bind(t) : t[k];
        } });
        const callTool = async (...a) => { seen.tools.push(a[1]); return runtime().mcp.callTool(...a); };
        const user = { isOwner: async () => false, canEdit: async () => ${as === 'editor'}, id: async () => "u_guest" };
        window.claude = { use: async (n) => (n === "mcp" ? { callTool } : n === "user" ? user : n === "db" ? guard(runtime().db) : runtime()[n] ?? null) };`);
      else if (host !== 'up') await page.addInitScript(`
        let rt, refused = 0;
        const runtime = () => (rt ??= createStandalone(window.__CLIP2TRIP__));
        const callTool = async (...a) => {
          if (${host === 'never'}) throw { code: "server_not_connected", message: "host:clip2trip is not available on this surface — this view offers no local tools" };
          if (${host === 'off'} || refused++ < 2) throw { code: "server_not_connected", message: "host:clip2trip is not connected" };
          return runtime().mcp.callTool(...a);
        };
        window.claude = { use: async (n) => (n === "mcp" ? Object.freeze({ callTool }) : runtime()[n] ?? null) };`);
      // The Claude desktop app runs a tool that changes data (readOnlyHint false: save_changes, pull) only right after
      // a real click or key press in the artifact, and cancels it otherwise (seen 2026-12-20). Playwright's clicks are
      // real ones, so the page must make such calls in the click itself, not after a long wait or on a timer.
      if (gate) {
        await page.addInitScript(`for (const t of ["pointerdown", "keydown"]) addEventListener(t, (e) => { if (e.isTrusted) window.__act = Date.now(); }, true);`);
        await page.route('**/api/tool', async (route) => {
          const tool = (() => { try { return JSON.parse(route.request().postData() || '{}').tool; } catch { return ''; } })();
          // `lapsed`: a test says the clicks up to then are too long ago, however fast this computer is.
          const act = ['save_changes', 'pull'].includes(tool) ? await page.evaluate(() => (window as any).__act ?? -1e15) : Infinity;
          if (Date.now() - act <= GATE_MS && act > ((page as any).lapsed ?? 0)) return route.continue();
          (page as any).gated = [...((page as any).gated ?? []), tool];
          return route.fulfill({ status: 403, contentType: 'application/json',
            body: JSON.stringify({ code: 'cancelled', message: 'This tool only runs right after you act in this Artifact — click into the Artifact and try again.' }) });
        });
      }
      if (host === 'off') await page.clock.install(); // the test skips the waits between tries
      await page.goto(at);
      return page;
    },
  };
}
