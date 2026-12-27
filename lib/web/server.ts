/**
 * Standalone mode: the map without claude.ai or the Claude desktop app (`npm start`, scripts/web.ts).
 * A small web server on 127.0.0.1 that serves the map with artifact/runtime/standalone.js in front of it,
 * and answers what that runtime asks:
 *   GET  /               the map
 *   GET  /api/info       the AI model in use and what it can do (never the key)
 *   POST /api/tool       {tool, args}: the same Clip2Trip tools as the desktop app's host:clip2trip (lib/local/tools.ts,
 *                        called in-process over MCP, so validation and answers are identical)
 *   POST /api/llm        {tier, json, messages}: one call to the configured model (lib/llm)
 *   GET  /api/db?since   POST /api/db {ops}: the map's trips and plans (lib/web/docs.ts)
 *   GET  /api/phone      POST /api/phone {on}: "Show map on phone" (only asked from this computer)
 * Only this computer can use it, until the owner lets phones in (a second listener with its own key: lib/web/phone.ts).
 * It listens on 127.0.0.1, refuses any other Host (DNS rebinding) and any other Origin,
 * and every /api call needs the token that is put into the page it serves (a custom header, so another website's
 * request needs a CORS preflight, which this server never grants). Keys stay in this process.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { gzip } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { buildPage } from '../../artifact/tools/build-page.mjs';
import { redact } from '../local/diag.js';
import { listenHere } from '../local/listen.js';
import type { SharedStore, UseStore } from '../local/shared-store.js';
import { LlmError, type Capabilities, type Provider } from '../llm/types.js';
import { docStore } from './docs.js';
import { cookieOf, nearby, PAIR_PAGE, PHONE_PORT_STEP, phoneAddresses, phoneToken, qrPath, readPhone, sameSecret, savePhone, type PhoneAddress, type PhoneLink } from './phone.js';
import { errText } from '../local/util.js';

const MAX_BODY = 40 * 1024 * 1024; // a few contact sheets as base64

const LLM_ARGS = z.object({
  tier: z.enum(['quick', 'default']).default('default'),
  json: z.boolean().optional(),
  schema: z.object({ name: z.string().regex(/^[\w-]{1,64}$/), schema: z.record(z.string(), z.unknown()) }).optional(),
  maxTokens: z.number().int().min(16).max(32_000).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.array(
          z.discriminatedUnion('type', [
            z.object({ type: z.literal('text'), text: z.string().max(400_000) }),
            z.object({ type: z.literal('image'), mediaType: z.enum(['image/jpeg', 'image/png']), data: z.string().regex(/^[A-Za-z0-9+/=]+$/) }),
          ]),
        ).min(1),
      }),
    )
    .min(1)
    .max(40),
});
/** What a phone may ask: the map's own tools. Never raw SQL, also when CLIP2TRIP_SQL_TOOLS is on. */
const PHONE_TOOLS = new Set(['load_map', 'reel_frames', 'save_changes', 'pull', 'geocode', 'travel_time', 'route_line', 'suggest_places', 'map_files', 'server_info']);
const TOOL_ARGS = z.object({ tool: z.string().regex(/^[a-z_]{1,40}$/), args: z.record(z.string(), z.unknown()).default({}) });

interface AiInfo {
  provider: string;
  label: string;
  /** Short name for use inside a sentence ("Gemini"). */
  name: string;
  models: { default: string; quick: string };
  caps: Capabilities;
  /** Both tiers are the same model. */
  singleModel: boolean;
  /** What to do before reels can be read (no key yet); shown by the map. Never contains a key. */
  problem?: string;
}

export const KEY_HINT = 'Run npm run setup to enter it, then start npm start again.';

interface WebOptions {
  server: McpServer;
  shared: SharedStore;
  provider: Provider | null;
  port: number;
  /** How to enter a missing key, for the map (default KEY_HINT; the test instance has its own command). */
  keyHint?: string;
  /** Default: a fresh random one per start. */
  token?: string;
  /** Default: the map with the standalone runtime. */
  page?: (boot: string) => string;
  log?: (line: string) => void;
  /** Phones (tests): the port (default: the map's + 10), where it listens and the addresses a phone would use. */
  phone?: { port?: number; bind?: string; addresses?: () => Promise<PhoneAddress[]> };
}

/** "Show map on phone" as Settings shows it. */
interface PhoneState {
  on: boolean;
  links: PhoneLink[];
  /** Why phones can't connect although it is on. */
  error?: string;
}

/** The open listener for phones. */
interface Door {
  http: Server;
  port: number;
  key: string;
  cookie: string;
}

export interface WebServer {
  url: string;
  token: string;
  ai: AiInfo | null;
  http: Server;
  phone(): Promise<PhoneState>;
  close(): Promise<void>;
}

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

/** The map as a page of its own: the skeleton claude.ai wraps an artifact in, then the runtime, then the map. */
export function standalonePage(boot: string, map = buildPage()): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(read('../../docs/brand/icon-small.svg'))}">
<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}
body{margin:0;font:14px system-ui,sans-serif;background:#fafaf8}img{max-width:100%}[hidden]{display:none!important}</style>
</head><body>
<script>${boot}</script>
<script>${read('../../artifact/runtime/standalone.js')}</script>
${map}
</body></html>
`;
}

const basics = (p: Provider, keyHint: string) => ({
  provider: p.id,
  label: p.label,
  name: p.name,
  models: p.models,
  ...(p.keyMissing ? { problem: p.problem ?? `${p.name} needs an API key and none is set yet. ${keyHint}` } : {}),
});

export async function aiInfo(provider: Provider | null, keyHint = KEY_HINT): Promise<AiInfo | null> {
  if (!provider) return null;
  return { ...basics(provider, keyHint), caps: await provider.capabilities(), singleModel: provider.models.quick === provider.models.default };
}

export async function startWebServer(o: WebOptions): Promise<WebServer> {
  const use: UseStore = (fn, opts) => o.shared.use(fn, opts);
  const docs = docStore(use, () => o.shared.stamp());
  const log = o.log ?? ((l: string) => console.error(l));
  const token = o.token ?? randomBytes(24).toString('base64url');
  let ai: AiInfo | null = null;
  try {
    ai = await aiInfo(o.provider, o.keyHint);
  } catch (e) {
    // Ollama not running yet, say: the map still opens; reading reels fails with a clear message until it is.
    log(`[ai] ${o.provider?.label}: ${redact(errText(e))}`);
    ai = o.provider ? { ...basics(o.provider, o.keyHint ?? KEY_HINT), caps: { vision: false, maxImages: 0, maxImageBytes: 0, tools: false }, singleModel: true } : null;
  }

  // The tools, through a real MCP client on an in-memory link: same validation, same answers as the desktop app.
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await o.server.connect(serverSide);
  const client = new Client({ name: 'clip2trip-standalone', version: '1.0.0' });
  await client.connect(clientSide);

  const pageWith = (boot: object) => (o.page ?? standalonePage)('window.__CLIP2TRIP__ = ' + JSON.stringify(boot).replace(/</g, '\\u003c') + ';');
  const page = pageWith({ token, ai });
  let allowedHosts = new Set<string>();

  // Phones: open while `door` is there.
  const addresses = o.phone?.addresses ?? (() => phoneAddresses());
  let door: Door | null = null;
  let doorError = '';
  let switching: Promise<unknown> = Promise.resolve();

  // Over Wi-Fi the size counts: phones get longer answers compressed. On this computer that would only cost time.
  const toPhone = new WeakSet<ServerResponse>();
  const finish = (res: ServerResponse, status: number, headers: Record<string, string>, body: string) => {
    if (!toPhone.has(res) || body.length < 1500 || !/\bgzip\b/.test(String(res.req.headers['accept-encoding'] ?? ''))) {
      res.writeHead(status, headers).end(body);
      return;
    }
    gzip(body, (e, small) => (e ? res.writeHead(status, headers).end(body) : res.writeHead(status, { ...headers, 'content-encoding': 'gzip' }).end(small)));
  };
  const send = (res: ServerResponse, status: number, body: unknown) =>
    finish(res, status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, JSON.stringify(body));
  const refuse = (res: ServerResponse, status: number, message: string) => send(res, status, { code: 'refused', message });

  async function body(req: IncomingMessage, max = MAX_BODY): Promise<unknown> {
    const chunks: Buffer[] = [];
    let n = 0;
    for await (const c of req) {
      n += (c as Buffer).length;
      if (n > max) throw Object.assign(new Error('request too large'), { status: 413 });
      chunks.push(c as Buffer);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      throw Object.assign(new Error('not JSON'), { status: 400 });
    }
  }

  const sendPage = (res: ServerResponse, html: string) =>
    finish(res, 200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'content-security-policy': "frame-ancestors 'none'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    }, html);

  /** `by`: the door this request came in through (a phone), or null for this computer's own listener. */
  async function handle(req: IncomingMessage, res: ServerResponse, by: Door | null): Promise<void> {
    const host = req.headers.host ?? '';
    if (by) {
      if (!(await addresses()).some((a) => host === `${a.address}:${by.port}`)) return refuse(res, 421, 'Open the map with the code in Settings on the computer.');
    } else if (!allowedHosts.has(host)) return refuse(res, 421, 'This server only answers on 127.0.0.1 / localhost.');
    const url = new URL(req.url ?? '/', `http://${host}`);
    const origin = req.headers.origin;
    if (url.pathname === '/favicon.ico') return void res.writeHead(204).end();

    if (by && req.method === 'POST' && url.pathname === '/pair') {
      if (origin && origin !== `http://${host}`) return refuse(res, 403, 'other websites may not use this server');
      const { key } = z.object({ key: z.string().max(100) }).parse(await body(req, 1000));
      if (!sameSecret(key, by.key)) return refuse(res, 403, 'this code no longer works');
      res.setHeader('set-cookie', `${by.cookie}=${by.key}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${400 * 86400}`);
      log('[phone] a phone connected');
      return send(res, 200, { ok: true });
    }
    const paired = !by || sameSecret(cookieOf(req.headers.cookie, by.cookie), by.key);
    const home = req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html');
    if (!paired) return home ? sendPage(res, PAIR_PAGE) : refuse(res, 403, 'This phone is no longer connected: scan the code in Settings on the computer.');
    if (by && url.pathname === '/paired') return send(res, 200, { ok: true });
    if (home) return sendPage(res, by ? pageWith({ token: phoneToken(by.key), ai, phone: true }) : page);
    if (!url.pathname.startsWith('/api/')) return refuse(res, 404, 'not found');

    if (origin && origin !== `http://${host}`) return refuse(res, 403, 'other websites may not use this server');
    if (!sameSecret(req.headers['x-clip2trip-token'], by ? phoneToken(by.key) : token)) return refuse(res, 403, 'missing or wrong token: reload the map from the address `npm start` printed');
    if (req.method === 'POST' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) return refuse(res, 415, 'JSON only');

    if (req.method === 'GET' && url.pathname === '/api/info') return send(res, 200, { ai });

    if (req.method === 'POST' && url.pathname === '/api/tool') {
      const { tool, args } = TOOL_ARGS.parse(await body(req));
      if (by && !PHONE_TOOLS.has(tool)) return refuse(res, 403, `${tool} only works on the computer`);
      const r = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: 10 * 60_000 });
      return send(res, 200, r);
    }

    if (req.method === 'POST' && url.pathname === '/api/llm') {
      if (!o.provider || !ai) return send(res, 409, { code: 'sampling_disabled', message: 'No AI model is set up (LLM_PROVIDER in .env; npm run setup).' });
      const a = LLM_ARGS.parse(await body(req));
      const images = a.messages.flatMap((m) => m.content.filter((p) => p.type === 'image'));
      if (images.length && !ai.caps.vision) return send(res, 400, { code: 'images_unavailable', message: `${ai.label} does not take images.` });
      if (images.length > Math.max(ai.caps.maxImages, 1)) return send(res, 400, { code: 'too_many_images', message: `at most ${ai.caps.maxImages} images per call`, maxImages: ai.caps.maxImages });
      const ctl = new AbortController();
      res.on('close', () => !res.writableFinished && ctl.abort()); // the page stopped: stop the model too
      const t0 = Date.now();
      try {
        const r = await o.provider.chat({ messages: a.messages, tier: a.tier, json: a.json, schema: a.schema, maxTokens: a.maxTokens, signal: ctl.signal });
        log(`[ai] ${r.model} ${a.tier}: ${((Date.now() - t0) / 1000).toFixed(1)} s, ${images.length} image(s)${r.usage ? `, ${r.usage.input} + ${r.usage.output} tokens` : ''}${r.truncated ? ', cut off' : ''}`);
        return send(res, 200, r);
      } catch (e) {
        const le = e instanceof LlmError ? e : new LlmError('upstream_error', errText(e));
        const message = redact(le.message);
        if (le.maxImages) ai.caps.maxImages = Math.min(ai.caps.maxImages, le.maxImages); // next time refused here, without spending a call
        log(`[ai] ${a.tier} failed after ${((Date.now() - t0) / 1000).toFixed(1)} s: ${le.code}: ${message}`);
        return send(res, 502, { code: le.code, message, retryable: le.code === 'upstream_error', retryAfterMs: le.retryAfterMs, maxImages: le.maxImages });
      }
    }

    if (url.pathname === '/api/db') {
      if (req.method === 'GET') {
        const since = url.searchParams.get('since');
        return send(res, 200, await docs.read(since === null ? undefined : Number(since)));
      }
      if (req.method === 'POST') return send(res, 200, await docs.write(await body(req)));
    }
    if (url.pathname === '/api/phone' && !by) {
      if (req.method === 'POST') await switchPhone(z.object({ on: z.boolean() }).parse(await body(req)).on);
      return send(res, 200, await phoneState());
    }
    return refuse(res, 404, 'not found');
  }

  const listener = (by: () => Door | null) => (req: IncomingMessage, res: ServerResponse) => {
    const phone = by();
    if (phone) toPhone.add(res);
    handle(req, res, phone).catch((e) => {
      const status = e instanceof z.ZodError ? 400 : typeof e?.status === 'number' ? e.status : 500;
      const message = redact(e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') : errText(e));
      if (status >= 500) log(`[web] ${req.method} ${req.url?.split('?')[0]}: ${message}`);
      if (!res.headersSent) send(res, status, { code: status === 400 ? 'invalid_argument' : 'server_error', message });
      else res.end();
    });
  };

  const openDoor = async (key: string) => {
    if (door) return;
    const at = o.phone?.port ?? port + PHONE_PORT_STEP;
    let mine: Door | null = null;
    const srv = createServer(listener(() => mine));
    srv.on('connection', (s) => { if (!nearby(s.remoteAddress)) s.destroy(); });
    srv.requestTimeout = 0;
    try {
      await new Promise<void>((ok, bad) => {
        srv.once('error', bad);
        srv.listen(at, o.phone?.bind ?? '0.0.0.0', () => ok());
      });
    } catch (e) {
      doorError = (e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${at} is in use by another program.` : redact(errText(e));
      log(`[phone] ${doorError}`);
      return;
    }
    doorError = '';
    const p = (srv.address() as { port: number }).port;
    door = mine = { http: srv, port: p, key, cookie: `clip2trip_phone_${p}` };
  };
  const closeDoor = async () => {
    const d = door;
    door = null;
    doorError = '';
    if (!d) return;
    const closed = new Promise<void>((r) => d.http.close(() => r()));
    d.http.closeAllConnections();
    await closed;
  };
  const switchPhone = (on: boolean) => {
    const run = switching.catch(() => {}).then(async () => {
      if (!on) await closeDoor(); // first: shut even when the database is busy
      const key = await savePhone(use, on);
      if (key) await openDoor(key);
      log(`[phone] show map on phone: ${on ? 'on' : 'off'}`);
    });
    switching = run;
    return run;
  };
  const phoneState = async (): Promise<PhoneState> => {
    const { on } = await readPhone(use);
    if (!on || !door) return { on, links: [], ...(on && doorError ? { error: doorError } : {}) };
    const d = door;
    const links = await Promise.all((await addresses()).map(async (a) => {
      const url = `http://${a.address}:${d.port}/#k=${d.key}`;
      return { ...a, url, qr: await qrPath(url) };
    }));
    return { on, links, ...(links.length ? {} : { error: 'This computer is not on a network a phone could reach.' }) };
  };

  const http = createServer(listener(() => null));
  http.requestTimeout = 0; // a slow local model can take minutes; the provider has its own timeout
  const port = await listenHere(http, o.port);
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  try {
    const was = await readPhone(use);
    if (was.on && was.key) await openDoor(was.key);
  } catch (e) {
    log(`[phone] ${redact(errText(e))}`); // the map on this computer still works
  }
  return {
    url: `http://127.0.0.1:${port}/`,
    token,
    ai,
    http,
    phone: phoneState,
    async close() {
      await switching.catch(() => {});
      await closeDoor();
      const closed = new Promise<void>((r) => http.close(() => r()));
      http.closeAllConnections();
      await closed;
      await client.close();
    },
  };
}
