/**
 * npm run try: a separate Clip2Trip to test another AI model with, filled with ten public travel reels.
 * It lives in its own folder (Clip2Trip-test in your home folder): own database, own .env, no Instagram login, so it
 * cannot read or change your real map and cannot send a message to anyone.
 *   npm run try             start it; the first time it downloads the reels and asks for a free Gemini key (hidden)
 *   npm run try key         enter the Gemini key again
 *   npm run try provider    choose another provider or model
 *   npm run try compare     read all reels once with the chosen model and print a table (saves nothing on the map);
 *                           "compare <model>" uses another model of the same provider
 *   npm run try plan        the planning benchmark: varied trips planned with the chosen model, scored (scripts/try-plan.ts)
 *   npm run try reset       put all reels back to "new" (deletes the test pins)
 *   npm run try nokey       start without asking for a key
 * Words, not --flags: some versions of npm in PowerShell drop the "--" that flags need.
 */
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setting } from '../lib/local/legacy.js';
import { tryHome } from '../lib/local/try-home.js';

const home = tryHome();
const port = setting('TRY_PORT') || '8791';
const repo = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
mkdirSync(home, { recursive: true });
if ((realpathSync(home) + sep).startsWith(repo.endsWith(sep) ? repo : repo + sep)) {
  console.error('The test folder must be outside the Clip2Trip folder (CLIP2TRIP_TRY_HOME).');
  process.exit(1);
}
// Nothing of the real setup may leak in: every setting comes from the test folder's own .env.
for (const k of Object.keys(process.env)) if (/^(IG_|LLM_|REELS_|REELSBOT_|CLIP2TRIP_|GROQ_|TELEGRAM_)/.test(k)) delete process.env[k];
process.env.CLIP2TRIP_HOME = home;
process.env.CLIP2TRIP_PORT = port;
process.env.CLIP2TRIP_KEY_HINT = 'Stop the test window (Ctrl+C) and run: npm run try key.';
process.env.CLIP2TRIP_NO_LOGIN = 'This test copy has no Instagram account, on purpose. It only has its own test reels.';

const words = process.argv.slice(2).map((w) => w.replace(/^--/, ''));
const has = (w: string) => words.includes(w);

const { dbDir, useRepoRoot } = await import('../lib/local/app.js');
useRepoRoot(); // chdir to the test folder, load its .env
// Even a token somebody pastes into the test .env is not used (an empty value already set wins over the file).
if (process.env.IG_ACCESS_TOKEN) {
  console.error(`Remove IG_ACCESS_TOKEN from ${join(home, '.env')}: the test copy must not be logged in to Instagram.`);
  process.exit(1);
}
const { createProvider, patient, readLlmConfig } = await import('../lib/llm/index.js');
const { aiStep } = await import('../lib/llm/setup.js');
const { fetchMedia } = await import('../lib/local/media.js');
const { createPrompter } = await import('../lib/local/prompt.js');
const { SharedStore } = await import('../lib/local/store.js');
const { saveEnv } = await import('../lib/local/token.js');
const { fillStore, loadSeeds } = await import('./try-reels.js');

console.log(`\nClip2Trip test copy in ${home} (your real map is not touched)\n`);

if (has('plan')) {
  // The planning benchmark: needs no reels and no Instagram, only a model (and the internet for OSM and routing).
  const { runPlanBench } = await import('./try-plan.js');
  process.exit(await runPlanBench(words, home));
}

// yt-dlp is required here too: without it most reels are only a cover picture, and any model looks bad on those.
const out = (mark: string) => (t: string) => console.log(`  ${mark}${t}`);
const { ensureYtdlp } = await import('../lib/local/ytdlp-setup.js');
if (!(await ensureYtdlp({ ok: out('ok    '), todo: out('TODO  '), say: out('      '), save: (v) => saveEnv(v, join(home, '.env')), check: false }))) process.exit(1);
console.log('');

const noKey = () => {
  try {
    const p = createProvider(readLlmConfig());
    return !p || !!p.keyMissing;
  } catch {
    return true;
  }
};
if (has('key') || has('provider') || (noKey() && !has('nokey') && !has('compare') && process.stdin.isTTY)) {
  const ask = createPrompter();
  console.log('AI model');
  // A key question left empty is fine: the map then opens and says what is missing.
  await aiStep(
    { ask: ask.ask, askSecret: ask.askSecret, yes: ask.yes, ok: out('ok    '), todo: out('TODO  '), say: out('      '), save: (v) => saveEnv(v, join(home, '.env')), env: process.env, check: false },
    has('provider') ? undefined : 'gemini',
    has('provider'),
  );
  ask.close();
  console.log('');
}
// No provider chosen yet: show the map as Gemini without a key instead of "Claude in claude.ai".
if (!process.env.LLM_PROVIDER) process.env.LLM_PROVIDER = 'gemini';

console.log('Test reels (downloaded once)');
const seeds = await loadSeeds(join(home, 'seed'), (url) => fetchMedia(url));
console.log(`  ${seeds.length} ready\n`);
if (!seeds.length) {
  console.error('No reel could be downloaded. Is the internet on?');
  process.exit(1);
}

const shared = new SharedStore(dbDir());
if (has('compare')) {
  const { compare, compareTable } = await import('../lib/llm/compare.js');
  const { geocode } = await import('../lib/local/geocode.js');
  const model = words[words.indexOf('compare') + 1];
  if (model) Object.assign(process.env, { LLM_MODEL: model, LLM_MODEL_QUICK: '', LLM_VISION: 'auto' });
  const provider = createProvider(readLlmConfig());
  if (!provider || provider.keyMissing) {
    console.error('The comparison needs a model: run npm run try key first.');
    process.exit(1);
  }
  const p = patient(provider, { onWait: (ms, e) => console.log(`  (limit reached, waiting ${Math.round(ms / 1000)} s: ${e.message.slice(0, 260)})`) });
  const label = `${provider.label}: ${provider.models.quick}${provider.models.quick === provider.models.default ? '' : `, then ${provider.models.default} when it finds nothing it can prove`}`;
  console.log(`${label}\n`);
  const { rows, stopped } = await compare(seeds, p, {
    geocode: (q, cc) => geocode((fn) => shared.use(fn), q, cc),
    onRow: (r, i) => console.log(`  ${i + 1}/${seeds.length} ${r.status}: ${r.places.map((x) => x.name).join(', ') || r.note} (${r.seconds.toFixed(0)} s)`),
  });
  const table = compareTable(rows, `${label}, ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);
  const dir = join(home, 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${provider.models.quick.replace(/[^\w.-]+/g, '_')}.md`);
  writeFileSync(file, table);
  console.log(`\n${table}\nSaved in ${file}`);
  if (stopped) console.log(`Stopped early: ${stopped}`);
  await shared.release();
  process.exit(stopped ? 1 : 0);
}

const added = await shared.use((s) => fillStore(s, seeds, has('reset')));
await shared.release();
if (added) console.log(`${added} reels are waiting in the inbox: open the map and press "Process".\n`);
// The same server as npm start, on its own port and folder.
process.argv = [...process.argv.slice(0, 2), ...(has('noopen') ? [] : ['--open'])];
await import('./web.js');
console.log('Ready for a map of your own? Stop this one with Ctrl+C, then run: npm run setup\n');
