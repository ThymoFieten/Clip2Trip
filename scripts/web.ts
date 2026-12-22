/**
 * npm start: the map in your own browser, without claude.ai or the Claude desktop app (standalone mode).
 * Serves the map on http://127.0.0.1:8790 (CLIP2TRIP_PORT) with the same tools as the desktop app's server, and reads
 * reels with the model set up in .env (LLM_PROVIDER, docs/ai-providers.md). With LLM_PROVIDER=claude (the default)
 * the map opens but cannot read reels here: that runs inside claude.ai (docs/publish-artifact.md).
 *   npm start                 start, print the address
 *   npm start -- --open       also open it in the browser
 *   npm start -- --port 9000
 * Can run next to the Claude desktop app: they share the database (lib/local/store.ts SharedStore).
 */
import { dbDir, useRepoRoot } from '../lib/local/app.js';
import { captureStderr, LogRing, redact } from '../lib/local/diag.js';
import { openUrl } from '../lib/local/open-url.js';
import { createClip2Trip } from '../lib/local/tools.js';
import { createProvider, readLlmConfig } from '../lib/llm/index.js';
import { startWebServer } from '../lib/web/server.js';
import { setting } from '../lib/local/legacy.js';
import { errText } from '../lib/local/util.js';

const logRing = new LogRing();
captureStderr(logRing);
useRepoRoot();
const args = process.argv.slice(2);
const flag = (n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const port = Number(flag('--port') ?? setting('PORT') ?? 8790);

let provider;
try {
  provider = createProvider(readLlmConfig());
} catch (e) {
  console.error(`[ai] ${errText(e)} (fix LLM_PROVIDER in .env, or run npm run setup)`);
  process.exit(1);
}

const bot = createClip2Trip({ version: 'dev', logRing, runtime: 'standalone' });
const web = await startWebServer({ server: bot.server, shared: bot.shared, provider, port, keyHint: setting('KEY_HINT') }).catch((e) => {
  console.error(e?.code === 'EADDRINUSE' ? `Port ${port} is in use: is Clip2Trip already running? (or: npm start -- --port 9000)` : redact(String(e?.message ?? e)));
  process.exit(1);
});
bot.startBackground();

const ai = web.ai?.problem
  ? `${web.ai.label}. ${web.ai.problem} The map opens; reading reels waits for that.`
  : web.ai
  ? `${web.ai.label}${web.ai.caps.vision ? `, reads frames (${web.ai.caps.maxImages} sheet${web.ai.caps.maxImages === 1 ? '' : 's'} per reel)` : ', text only (caption, note, voiceover)'}`
  : 'none here (LLM_PROVIDER=claude: reels are read inside claude.ai). Other models: npm run setup';
console.error(`[clip2trip] standalone, node ${process.version}, database ${dbDir()}`);
const phone = await web.phone().catch(() => null);
const phones = !phone?.on ? 'off (turn it on in the map: Settings → Show map on phone)'
  : phone.error ? `on, but: ${phone.error}` : `on (${phone.links.map((l) => l.url.split('#')[0]).join(' or ')}; a new phone scans the code in Settings)`;
console.log(`\nClip2Trip map: ${web.url}\nAI: ${ai}\nPhone: ${phones}\nStop with Ctrl+C.\n`);
if (args.includes('--open')) openUrl(web.url);

async function shutdown(): Promise<void> {
  await web.close().catch(() => {});
  await bot.shutdown();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
