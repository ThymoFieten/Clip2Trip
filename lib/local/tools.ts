/**
 * The Clip2Trip tools, one table for both ways the map reaches them:
 *   - scripts/mcp.ts: the MCP server the Claude desktop app starts (`host:clip2trip`, stdio)
 *   - scripts/web.ts: the standalone web server (`npm start`), which calls the same server in-process
 * Tools:
 *   load_map {}           everything the map shows, in one read (read-only, so the app runs it without asking)
 *   reel_frames {reel_id, idx}  a reel's frame count + up to 12 frames (read-only)
 *   save_changes {changes}      the map's edits as fixed operations, one transaction (lib/local/map-api.ts); no SQL
 *   query / execute_sql   raw SQL, only with CLIP2TRIP_SQL_TOOLS=1 (developers; the map never uses them)
 *   pull {}               new DMs + media; answers within ~40 s (downloads go on in the background), call again while `remaining` > 0
 *   geocode {q, cc}       OpenStreetMap candidates (cached), same shape as the old SQL geocode()
 *   suggest_places {q, cc, near}  place suggestions while typing (Photon, read-only)
 *   travel_time {points, mode, time}  routed times for the map's planner (lib/local/plan.ts; read-only)
 *   route_line {points}             road shapes for drawing the route (read-only)
 *   map_files {paths}               street map pieces (OpenFreeMap tiles/fonts/sprites), many per call since the app rate-limits
 *                                   tool calls; ~1.5 MB per answer, the rest `later`; cached in data/map-cache, max 2 GB (read-only)
 *   server_info                     version, folder, yt-dlp, token days left, the AI provider (never its key) and the newest
 *                                   log lines, secrets removed (lib/local/diag.ts; the map's Settings → Map status → Copy report; read-only)
 * Trips and their plans live in the map artifact's own storage, not here (standalone: lib/web/docs.ts).
 * Pinned replies: once the map has written nothing for 3 min, the bot tells each sender which
 *   of their reels were pinned (lib/local/pinned.ts; inside the 24 h window, off via kv pin_replies = 'off').
 * Channels: Instagram, Telegram or both (lib/local/channels). Telegram is also read in the background (no downloads).
 * Backups: one a day (lib/local/backup.ts), checked when the server starts and after each pull.
 * Token: refreshed when due at start, every 6 h while running, and on each pull (lib/local/app.ts botToken).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { describeLlm } from '../llm/config.js';
import { dbDir, pull, PullRounds } from './app.js';
import { botToken, reloadToken } from './bot-token.js';
import { backupIfDue, sizeText } from './backup.js';
import { botLinks, botReady, enabledChannels, startCollecting, tellPinned } from './channels/index.js';
import { type LogRing, redact, tokenDaysLeft } from './diag.js';
import { geocode, suggestPlaces } from './geocode.js';
import { API, CHANGES, FRAMES_ARGS, LOAD_ARGS, loadMap, loadPlanCopy, PLAN, reelFrames, saveChanges } from './map-api.js';
import { mapFiles, pruneMapCache } from './mapfiles.js';
import { PIN_REPLY_QUIET_MS, startPinnedReplies } from './pinned.js';
import { routeLine, TRAVEL_MODES, travelTime } from './plan.js';
import { SharedStore, type UseStore } from './store.js';
import { maybeUpdateYtdlp, ytdlpVersion } from './ytdlp.js';
import { setting } from './legacy.js';
import { errText } from './util.js';

// Each pull call answers within this (under the 60 s MCP request timeout); the pull itself goes on in between.
const PULL_WAIT_MS = 40_000;

interface Clip2TripOptions {
  version: string;
  logRing: LogRing;
  /** How this process runs, for server_info: 'desktop app', 'desktop extension' or 'standalone'. */
  runtime: string;
}

export interface Clip2Trip {
  server: McpServer;
  /** The database, shared with other copies of this server (the desktop app runs two; `npm start` may run too). */
  shared: SharedStore;
  /** Backup, token refresh, pinned-reply baseline: once, after the server is connected. */
  startBackground(): void;
  shutdown(): Promise<void>;
}

export function createClip2Trip(o: Clip2TripOptions): Clip2Trip {
  const startedAt = new Date();
  const shared = new SharedStore(dbDir());
  /** For tools that call the web (geocode, travel_time): they open the database only for their own cache reads and writes. */
  const use: UseStore = (fn, opts) => shared.use(fn, opts);
  const mapCache = setting('MAP_CACHE') || 'data/map-cache';
  const rounds = new PullRounds((onProgress) => pull((fn) => shared.use(fn), { onProgress }), PULL_WAIT_MS);
  let ytdlpOk = false; // checked once per process (installing it needs an app restart anyway)

  let backingUp: Promise<unknown> | null = null;
  /** A backup when the newest is over a day old; never fails a tool call (errors only go to the log). */
  function dailyBackup(): void {
    backingUp ??= backupIfDue((fn) => shared.use(fn))
      .then((b) => b && console.error(`[clip2trip] backup ${b.path} (${sizeText(b.bytes)})`))
      .catch((e) => console.error(`[clip2trip] backup failed: ${errText(e)}`))
      .finally(() => (backingUp = null));
  }

  let pinTimer: ReturnType<typeof setTimeout> | null = null;
  let pinRunning = false;
  /** (Re)start the quiet timer: the senders are told once the map has written nothing and pulled nothing for a while. */
  function pinRepliesLater(): void {
    if (pinTimer) clearTimeout(pinTimer);
    pinTimer = setTimeout(() => void pinReplies(), PIN_REPLY_QUIET_MS);
  }
  async function pinReplies(): Promise<void> {
    pinTimer = null;
    if (pinRunning) return;
    pinRunning = true;
    try {
      const r = await tellPinned(use);
      if (r.sent || r.failed) console.error(`[pinned] told ${r.sent} sender(s) about ${r.reels} reel(s)${r.failed ? `, ${r.failed} failed` : ''}`);
    } catch (e) {
      console.error(`[pinned] ${errText(e)}`);
    } finally {
      pinRunning = false;
    }
  }

  const text = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v) }] });
  const fail = (e: unknown) => {
    const msg = redact(errText(e));
    console.error(`[clip2trip] tool error: ${msg}`);
    return { isError: true, content: [{ type: 'text' as const, text: msg }] };
  };

  /** A tool's answer: what `fn` gives, as JSON text, or its error. */
  const answer = <A>(fn: (args: A) => Promise<unknown>) => async (args: A) => { try { return text(await fn(args)); } catch (e) { return fail(e); } };

  const server = new McpServer({ name: 'clip2trip', version: o.version === 'dev' ? '0.0.0' : o.version });

  // ---- the map's data: fixed operations, no SQL (lib/local/map-api.ts) ----------------------------------

  server.registerTool(
    'load_map',
    {
      description: 'Everything the map shows: reels, pins, people, join requests, where to find the bot and the bot-reply setting; with `plan`: one kept copy of a trip plan. Read-only.',
      inputSchema: LOAD_ARGS.shape,
      annotations: { readOnlyHint: true },
    },
    answer(({ plan }) => {
      reloadToken(); // setup may have connected a bot since this server started
      return shared.use<unknown>((s) => (plan ? loadPlanCopy(s, plan) : Promise.all([loadMap(s), botLinks(s)]).then(([m, bots]) => ({ ...m, bots, bot_ready: botReady() }))), { read: true });
    }),
  );

  server.registerTool(
    'reel_frames',
    {
      description: "A reel's video frame count, and the frames at `idx` (JPEG base64, at most 12 per call). Read-only.",
      inputSchema: FRAMES_ARGS.shape,
      annotations: { readOnlyHint: true },
    },
    answer((args) => shared.use((s) => reelFrames(s, args), { read: true })),
  );

  server.registerTool(
    'save_changes',
    {
      description:
        'Save the map\'s edits to your places, all at once or not at all: placed reels, moved/edited/deleted pins, ' +
        'reel status, join requests, copies of trip plans, the bot-reply setting. Only these fixed kinds of change.',
      inputSchema: { changes: CHANGES },
      annotations: { readOnlyHint: false },
    },
    answer(async ({ changes }) => {
      const r = await shared.use((s) => saveChanges(s, changes));
      pinRepliesLater();
      return r;
    }),
  );

  // Raw SQL, for developers only (Claude Code sessions on this repo): CLIP2TRIP_SQL_TOOLS=1. The map never needs it.
  if (setting('SQL_TOOLS') === '1') {
    server.registerTool(
      'query',
      {
        description: 'Developer tool: read from the local Clip2Trip database (Postgres, read-only transaction). Rows of the statement as a JSON array.',
        inputSchema: { query: z.string() },
        annotations: { readOnlyHint: true },
      },
      answer(({ query }) => shared.use((s) => s.query(query), { read: true })),
    );
    server.registerTool(
      'execute_sql',
      {
        description: 'Developer tool: run SQL (Postgres) against the local Clip2Trip database. Rows of the last statement as a JSON array.',
        inputSchema: { query: z.string() },
        annotations: { readOnlyHint: false },
      },
      answer(({ query }) => shared.use((s) => s.execute(query))),
    );
  }

  server.registerTool(
    'pull',
    {
      description:
        'Fetch new DMs sent to the bot (Instagram, Telegram) and download their media (yt-dlp). Answers within ~40 seconds with ' +
        'the counts since the previous call; downloads continue in the background: when `remaining` > 0, call again. ' +
        '`plans`: trip plans the map wants a copy of on this computer. `results`: reels the map read earlier and could not ' +
        'save yet (place_reel / reel_status changes, saved in one transaction first; `resultsSaved` says whether they were).',
      inputSchema: { plans: z.array(PLAN).max(100).optional(), results: z.array(z.unknown()).max(2000).optional() },
      annotations: { readOnlyHint: false },
    },
    answer(async ({ plans, results }) => {
      if (plans?.length) await shared.use((s) => saveChanges(s, [{ type: 'keep_plans', plans }]));
      // The desktop app runs a tool that changes data only right after a click; reading takes minutes, so the map keeps
      // what it read in its own storage and sends it with the next Update (artifact/map.html, outbox).
      let resultsSaved: boolean | undefined;
      if (results?.length) {
        const ok = results.every((c) => !!c && typeof c === 'object' && ['place_reel', 'reel_status'].includes(String((c as { type?: unknown }).type)));
        try {
          if (!ok) throw new Error('only place_reel and reel_status changes');
          await shared.use((s) => saveChanges(s, results));
          resultsSaved = true;
        } catch (e) {
          console.error(`[clip2trip] pull: results not saved: ${errText(e)}`);
          resultsSaved = false;
        }
      }
      if (!ytdlpOk && !(ytdlpOk = !!(await ytdlpVersion()))) throw new Error('yt-dlp is not installed or not found. Run `npm run setup` in the Clip2Trip folder (it can download it), then restart the Clip2Trip server (quit and reopen the Claude app, or stop and rerun `npm start`).');
      pinRepliesLater(); // never in the middle of an Update run
      const r = await rounds.next();
      pinRepliesLater();
      if (!r.running) dailyBackup();
      pruneMapCache(mapCache).then((r) => r.deleted && console.error(`[clip2trip] map cache: deleted ${r.deleted} old files`)).catch(() => {});
      maybeUpdateYtdlp().then((r) => r === 'updated' && console.error('[clip2trip] yt-dlp updated')).catch(() => {});
      return resultsSaved === undefined ? r : { ...r, resultsSaved };
    }),
  );

  server.registerTool(
    'geocode',
    {
      description: 'Look a place up on OpenStreetMap (Nominatim, Photon fallback). Returns up to 6 candidates.',
      inputSchema: { q: z.string(), cc: z.string().optional() },
      annotations: { readOnlyHint: true },
    },
    answer(({ q, cc }) => geocode(use, q, cc)),
  );

  // ---- travel times (the map's planner) -------------------------------------------------------------

  server.registerTool(
    'travel_time',
    {
      description:
        'Travel time between consecutive points. mode: drive (default) / taxi = car routing; walk / bike = OpenStreetMap ' +
        'routing; transit = real public-transport timetables (Transitous open data; needs `time`; empty where no data, e.g. ' +
        'many long-distance coaches and ferries); flight = estimate from distance. Ferries and missing data: estimate yourself ' +
        'and say so. Max 26 points (transit 6).',
      inputSchema: {
        points: z.array(z.object({ lat: z.number(), lng: z.number(), name: z.string().optional(), country: z.string().optional() })).min(2),
        mode: z.enum(TRAVEL_MODES).optional(),
        time: z.string().optional().describe('transit: departure, ISO 8601 with the local offset, e.g. 2026-11-02T08:00+13:00'),
      },
      annotations: { readOnlyHint: true },
    },
    answer(({ points, mode, time }) => travelTime(use, points, mode, time)),
  );

  server.registerTool(
    'suggest_places',
    {
      description: 'Place suggestions while typing a place name (OpenStreetMap via Photon). Places in country cc first; near biases the search. Up to 8.',
      inputSchema: { q: z.string(), cc: z.string().optional(), near: z.object({ lat: z.number(), lng: z.number() }).optional(), limit: z.number().optional() },
      annotations: { readOnlyHint: true },
    },
    answer(({ q, cc, near, limit }) => suggestPlaces(q, { cc, near, limit })),
  );

  server.registerTool(
    'route_line',
    {
      description: 'The road shape between consecutive points (OpenStreetMap car routing, simplified), for drawing a route on the map. Max 30 points.',
      inputSchema: { points: z.array(z.object({ lat: z.number(), lng: z.number() })).min(2).max(30) },
      annotations: { readOnlyHint: true },
    },
    answer(({ points }) => routeLine(points)),
  );

  server.registerTool(
    'map_files',
    {
      description: 'Several files of the detailed base map in one call. Each path answers {b64, cached}, {error} or {later: true} when the answer is full (~1.5 MB); ask for those again.',
      inputSchema: { paths: z.array(z.string().max(200)).min(1).max(60) },
      annotations: { readOnlyHint: true },
    },
    answer(async ({ paths }) => {
      const files = await mapFiles(paths, mapCache);
      const bad = Object.entries(files).filter(([, f]) => f && 'error' in f);
      if (bad.length) console.error(`[map] ${bad.length} of ${paths.length} pieces failed, e.g. ${bad[0][0]}: ${(bad[0][1] as { error: string }).error}`);
      return { files };
    }),
  );

  server.registerTool(
    'server_info',
    {
      description: "This server's version, folder, database, yt-dlp, days left on the bot login, the AI model it is set up for (never its key), and its newest log lines (tokens and secrets removed), for a problem report.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () =>
      text({
        version: o.version,
        api: API,
        node: process.version,
        runtime: o.runtime,
        extension: !!setting('EXTENSION'),
        folder: process.cwd(),
        database: dbDir(),
        started_at: startedAt.toISOString(),
        ytdlp: await ytdlpVersion(),
        channels: enabledChannels().map((c) => c.label + (c.ready(process.env) ? '' : ' (not set up)')),
        bot_login: !!process.env.IG_ACCESS_TOKEN?.trim(),
        token_days_left: tokenDaysLeft(process.env.IG_TOKEN_EXPIRES),
        transcripts: !!process.env.GROQ_API_KEY?.trim(),
        ai: describeLlm(),
        log: o.logRing.recent(100),
      }),
  );

  /**
   * Keep the 60-day bot token alive even when nobody presses Update for a while: whenever the server runs
   * (start, then every 6 h). botToken re-reads .env first, so a refresh by another server copy is seen.
   */
  function refreshTokenIfDue(): void {
    if (!process.env.IG_ACCESS_TOKEN?.trim()) return;
    botToken().catch((e) => console.error(`[token] ${errText(e)}`));
  }

  return {
    server,
    shared,
    startBackground() {
      dailyBackup();
      refreshTokenIfDue();
      // Only the first-run baseline here, no send: another server copy gets no map calls, and a send from it
      // could split one run's message in two. Reels pinned just before a quit go out after the next map activity.
      startPinnedReplies(use).catch((e) => console.error(`[pinned] ${errText(e)}`));
      setInterval(refreshTokenIfDue, 6 * 3600 * 1000).unref();
      startCollecting(use); // now and every 15 min: Telegram keeps messages, and Instagram allows answers, for 24 h only
    },
    async shutdown() {
      if (pinTimer) clearTimeout(pinTimer);
      await backingUp;
      await shared.release();
    },
  };
}
