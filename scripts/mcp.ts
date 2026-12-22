/**
 * Local MCP server the map artifact talks to (Claude desktop app, `host:clip2trip`).
 * Started by the desktop app (registered by `npm run setup`, or installed as the clip2trip extension); never run by hand.
 * The tools themselves are in lib/local/tools.ts (the standalone web server, scripts/web.ts, serves the same ones).
 * stdout is the MCP channel: every log goes to stderr.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { dbDir, useRepoRoot } from '../lib/local/app.js';
import { captureStderr, LogRing } from '../lib/local/diag.js';
import { createClip2Trip } from '../lib/local/tools.js';
import { setting } from '../lib/local/legacy.js';

console.log = console.error; // nothing may write to stdout except the MCP transport
const logRing = new LogRing(); // the newest log lines, for server_info (the map's problem report)
captureStderr(logRing);
/** The extension build sets this (scripts/build-mcpb.ts); a run from the repo says "dev". */
declare const __CLIP2TRIP_VERSION__: string | undefined;
const SERVER_VERSION = typeof __CLIP2TRIP_VERSION__ === 'string' ? __CLIP2TRIP_VERSION__ : 'dev';
useRepoRoot();
console.error(`[clip2trip] ${SERVER_VERSION}, node ${process.version}, folder ${process.cwd()}${setting('EXTENSION') ? ', as desktop extension' : ''}`);

// The desktop app runs several copies of this server (seen: two); they share the database by
// holding it only during a burst of calls (see SharedStore).
const bot = createClip2Trip({ version: SERVER_VERSION, logRing, runtime: setting('EXTENSION') ? 'desktop extension' : 'desktop app' });

async function shutdown(): Promise<void> {
  await bot.shutdown();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.stdin.on('close', shutdown);

await bot.server.connect(new StdioServerTransport());
console.error(`[clip2trip] MCP server ready (database ${dbDir()})`);
bot.startBackground();
