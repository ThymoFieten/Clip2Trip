/**
 * npm run try: a separate Clip2Trip to test another AI model with, filled with ten public travel reels.
 * It lives in its own folder (Clip2Trip-test in your home folder): own database, own .env, no Instagram login, so it
 * cannot read or change your real map and cannot send a message to anyone.
 *   npm run try             start it; the first time it asks which AI model you want and downloads the reels
 *   npm run try provider    choose again: another model, or a new key ("key" does the same)
 *   npm run try compare     read all reels once with the chosen model and print a table (saves nothing on the map);
 *                           "compare <model>" uses another model of the same provider
 *   npm run try plan        plan sample trips with the chosen model and check the plans (bench/run-plan.ts)
 *   npm run try reset       put all reels back to "new" (deletes the test pins)
 *   npm run try nokey       start without asking for a model
 * Words, not --flags: some versions of npm in PowerShell drop the "--" that flags need.
 */
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AiSetupIo } from '../lib/llm/setup.js';
import { setting } from '../lib/local/util.js';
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
for (const k of Object.keys(process.env)) if (/^(IG_|LLM_|CLIP2TRIP_|GROQ_|TELEGRAM_)/.test(k)) delete process.env[k];
process.env.CLIP2TRIP_HOME = home;
process.env.CLIP2TRIP_PORT = port;
process.env.CLIP2TRIP_KEY_HINT = 'Stop the test window (Ctrl+C) and run: npm run try provider.';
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
const { SharedStore } = await import('../lib/local/shared-store.js');
const { saveEnv } = await import('../lib/local/token.js');
const { fillStore, loadSeeds } = await import('../lib/local/sample-reels.js');

console.log(`\nClip2Trip test copy in ${home} (your real map is not touched)\n`);

if (has('plan')) {
  // The planner test: needs no reels and no Instagram, only a model (and the internet for OSM and routing).
  const { runPlanBench } = await import('../bench/run-plan.js');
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
/**
 * Setup's own AI step, without its first choice: Claude on a Claude plan works only in a published map, and this copy
 * has none. The others move up one number, Enter picks nothing, and nothing points at the real setup.
 */
function withoutClaudePlan(io: AiSetupIo): AiSetupIo {
  const here = (t: string) => t.replace('Setup goes on. ', '').replaceAll('npm run setup', 'npm run try provider');
  return {
    ...io,
    todo: (t) => io.todo(here(t)),
    say(t) {
      const choice = /^ {2}(\d)\. (.*)$/.exec(t);
      if (choice?.[1] === '1') io.say('(A Claude plan is not in this list: it only works in a map of your own that you publish, see npm run setup.)');
      else if (choice) io.say(`  ${Number(choice[1]) - 1}. ${choice[2]}`);
      else if (/^Type a number from 1 to \d/.test(t)) io.say(`Type a number from 1 to ${Number(/(\d)\.$/.exec(t)![1]) - 1}.`);
      else if (!/the map opens in your browser/.test(t)) io.say(here(t));
    },
    async ask(q) {
      const pick = /^(\s*)Choose 1-(\d)/.exec(q);
      if (!pick) return io.ask(q);
      const a = await io.ask(`${pick[1]}Choose 1-${Number(pick[2]) - 1}: `);
      return /^[1-9]$/.test(a) ? String(Number(a) + 1) : '0'; // 0 = no choice: asked again, three times at most
    },
  };
}
if (has('provider') || has('key') || (noKey() && !has('nokey') && !has('compare') && process.stdin.isTTY)) {
  const ask = createPrompter();
  console.log('AI model');
  const io = { ask: ask.ask, askSecret: ask.askSecret, yes: ask.yes, ok: out('ok    '), todo: out('TODO  '), say: out('      '), save: (v: Record<string, string>) => saveEnv(v, join(home, '.env')), env: process.env, check: false };
  const r = await aiStep(withoutClaudePlan(io), undefined, true);
  ask.close();
  // Chosen, but no key yet: the map opens and says what that model still needs.
  if (!process.env.LLM_PROVIDER && r.provider !== 'claude') process.env.LLM_PROVIDER = r.provider;
  console.log('');
}
// Nothing chosen: the map opens and says so where it would name the model (for this start only, not saved).
if (!has('compare') && [undefined, '', 'claude'].includes(process.env.LLM_PROVIDER)) {
  console.log('No AI model chosen yet: you can look around, but no reels are read.\n');
  Object.assign(process.env, { LLM_PROVIDER: 'openai', LLM_BASE_URL: '', LLM_API_KEY: '', LLM_MODEL: 'The AI model', LLM_MODEL_QUICK: '' });
}

console.log('Test reels (downloaded once)');
const seeds = await loadSeeds(join(home, 'seed'), (url) => fetchMedia(url));
console.log(`  ${seeds.length} ready\n`);
if (!seeds.length) {
  console.error('No reel could be downloaded. Is the internet on?');
  process.exit(1);
}

const shared = new SharedStore(dbDir());
if (has('compare')) {
  const { compare, compareTable } = await import('../bench/reels.js');
  const { withKeys } = await import('../bench/reel-keys.js');
  const { geocode } = await import('../lib/local/geocode.js');
  const model = words[words.indexOf('compare') + 1];
  if (model) Object.assign(process.env, { LLM_MODEL: model, LLM_MODEL_QUICK: '', LLM_VISION: 'auto' });
  const provider = createProvider(readLlmConfig());
  if (!provider || provider.keyMissing) {
    console.error('This needs a model: run npm run try provider first.');
    process.exit(1);
  }
  const p = patient(provider, { onWait: (ms, e) => console.log(`  (limit reached, waiting ${Math.round(ms / 1000)} s: ${e.message.slice(0, 260)})`) });
  const label = `${provider.label}: ${provider.models.quick}${provider.models.quick === provider.models.default ? '' : `, then ${provider.models.default} when it finds nothing it can prove`}`;
  console.log(`${label}\n`);
  const { rows, stopped } = await compare(withKeys(seeds), p, {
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
