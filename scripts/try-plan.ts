/**
 * npm run try plan: the planning benchmark (lib/llm/plan-bench.ts) on the trips of scripts/try-trips.ts.
 *   npm run try plan                       the small set (five varied trips), stages wish, route, days, rework, with the test copy's model
 *   npm run try plan all                   every trip (about three times the questions)
 *   npm run try plan claude [model]        Claude through the claude CLI, on your Claude plan (default model: sonnet)
 *   npm run try plan only nz,par           some trips (ids: npm run try plan list)
 *   npm run try plan stage days,rework     some stages (wish, route, days, rework, e2e = the model's own route + days)
 *   npm run try plan offline               no OpenStreetMap lookups and no routing (estimates only; faster, less real)
 *   npm run try plan parallel 4             so many stages at once (default 1; with claude 4)
 *   npm run try plan replay <calls.jsonl>  score an earlier run's answers again (after changing a check; costs nothing)
 *                                          `save <path/model>` writes that as <path/model>.md, .json and -calls.jsonl.gz
 *   npm run try plan list                  the trips and what each tests
 * Results go to the test folder's results/: plan-<time>-<model>.md (the report, with the change since the last run
 * of the same model, and whether the prompts changed since), .json (the scores) and -calls.jsonl (every prompt and answer).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { benchmark, benchReport, DEFAULT_STAGES, newCalls, overall, promptStamp, providerSample, replaySample, STAGES, type Backend, type BenchRow, type Sample, type StageName } from '../lib/llm/plan-bench.js';
import type { Provider } from '../lib/llm/index.js';
import type { UseStore } from '../lib/local/store.js';
import { TRIPS } from './try-trips.js';

/** The saved results in the repo (docs/planning-benchmark, when there), for a first run in a new test folder. */
const baseline = (model: string) => { try { return JSON.parse(readFileSync(new URL(`../docs/planning-benchmark/${model}.json`, import.meta.url), 'utf8')); } catch { return null; } };

export async function runPlanBench(words: string[], home: string): Promise<number> {
  const after = (w: string) => { const i = words.indexOf(w); return i >= 0 ? words[i + 1] : undefined; };
  if (words.includes('list')) {
    for (const t of TRIPS) console.log(`${t.core ? '*' : ' '} ${t.id.padEnd(5)}${t.title}\n        who: ${t.who}; by: ${t.moves}\n        tests: ${t.tests}`);
    console.log('\n* = the small set of a normal run; `all` runs every trip.');
    return 0;
  }
  const only = after('only')?.split(',').filter(Boolean);
  let trips = only ? TRIPS.filter((t) => only.includes(t.id)) : words.includes('all') ? TRIPS : TRIPS.filter((t) => t.core);
  if (!trips.length) { console.error(`No such trip. Trips: ${TRIPS.map((t) => t.id).join(', ')}`); return 1; }
  const stages = (after('stage')?.split(',') ?? DEFAULT_STAGES) as StageName[];
  const badStage = stages.find((s) => !(s in STAGES));
  if (badStage) { console.error(`No stage "${badStage}". Stages: ${Object.keys(STAGES).join(', ')}`); return 1; }

  // The model: the claude CLI (your Claude plan), else the test copy's own provider (npm run try key / provider).
  const { createProvider, patient, readLlmConfig } = await import('../lib/llm/index.js');
  let again: Sample | null = null, provider: Provider | null = null, schemas = true, weekUsed: () => number | null = () => null;
  // Paths as typed: from where npm was started (the test copy runs in its own folder).
  const path = (p?: string) => (p ? resolve(process.env.INIT_CWD || '.', p) : undefined), replay = path(after('replay'));
  if (words.includes('replay')) {
    if (!replay) { console.error('Which run? npm run try plan replay <path of its -calls.jsonl>'); return 1; }
    const log = (replay.endsWith('.gz') ? gunzipSync(readFileSync(replay)).toString('utf8') : readFileSync(replay, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
    if (!only) trips = TRIPS.filter((t) => log.some((c) => c.trip === t.id)); // the trips of that run
    again = replaySample(log);
  } else if (words.includes('claude')) {
    const cli = await import('../lib/llm/claude-cli.js'), { claudeCliProvider } = cli;
    weekUsed = () => cli.weekUsed;
    const m = after('claude');
    provider = claudeCliProvider(m && !['all', 'only', 'stage', 'offline', 'parallel'].includes(m) ? m : 'sonnet', { onWait: (ms, why) => console.log(`  (${why}: waiting ${Math.round(ms / 60000)} min)`) });
    schemas = false; // like claude.ai's sample: no JSON schema, the page's prompt alone
  } else {
    provider = createProvider(readLlmConfig());
    if (!provider || provider.keyMissing) { console.error('The benchmark needs a model: run npm run try key (Gemini, free), or npm run try plan claude.'); return 1; }
    provider = patient(provider, { onWait: (ms, e) => console.log(`  (limit reached, waiting ${Math.round(ms / 1000)} s: ${e.message.slice(0, 200)})`) });
  }

  let backend: Backend | null = null, release = async () => {};
  if (!words.includes('offline')) {
    const { dbDir } = await import('../lib/local/app.js');
    const { SharedStore } = await import('../lib/local/store.js');
    const { geocode } = await import('../lib/local/geocode.js');
    const { travelTime } = await import('../lib/local/plan.js');
    const shared = new SharedStore(dbDir());
    const use: UseStore = (fn, o) => shared.use(fn, o);
    backend = { geocode: (q, cc) => geocode(use, q, cc), travelTime: (pts, mode) => travelTime(use, pts, mode as any) };
    release = () => shared.release();
  }

  const label = `Planning benchmark: ${again ? 'replay of ' + basename(replay!) : provider!.label}${backend ? '' : ', offline'}`;
  console.log(`${label}\n${trips.length} trip${trips.length === 1 ? '' : 's'}, stages ${stages.join(', ')}; prompts ${promptStamp()}\n`);
  const calls = newCalls(), t0 = Date.now();
  let rows: BenchRow[] = [];
  try {
    rows = await benchmark(trips, stages, {
      sample: again ?? providerSample(provider!, schemas), backend, calls, parallel: Number(after('parallel')) || (again || !schemas ? 4 : 1),
      onStep: (t) => console.log(`  … ${t}`),
      onStage: (sc, r) => console.log(`  ${sc.id} ${r.stage}: ${r.score == null ? '–' : Math.round(r.score * 100) + '%'}${r.error ? ` (stopped: ${r.error})` : ''} (${r.calls} calls, ${r.seconds} s)`),
    });
  } finally { await release(); }

  if (again) { // a rescoring is not a run: saved only where asked
    const report = benchReport(rows, label, null), to = path(after('save'));
    if (to) {
      writeFileSync(to + '.md', report);
      writeFileSync(to + '.json', JSON.stringify({ label, prompts: promptStamp(), model: basename(to), at: new Date().toISOString(), overall: overall(rows), rows }, null, 1));
      writeFileSync(to + '-calls.jsonl.gz', gzipSync(calls.log.map((c) => JSON.stringify(c)).join('\n') + '\n'));
    }
    console.log('\n' + report);
    return 0;
  }
  const dir = join(home, 'results');
  mkdirSync(dir, { recursive: true });
  const model = provider!.models.default.replace(/[^\w.-]+/g, '_');
  // The last run of the same model, to show what changed (the report says when the prompts were different then).
  const prev = readdirSync(dir).filter((f) => f.startsWith('plan-') && f.endsWith(`-${model}.json`)).sort().map((f) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { return null; } })
    .filter((j) => j && Array.isArray(j.rows)).pop() ?? baseline(model);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const report = benchReport(rows, `${label}, ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, prev ?? null) +
    `\n${calls.n} calls, ${Math.round(calls.seconds)} s of model time, ${Math.round((Date.now() - t0) / 60000)} min in all.\n` +
    (weekUsed() == null ? '' : `Weekly limit of the Claude plan: ${Math.round(weekUsed()! * 100)}% used after this run.\n`);
  const base = join(dir, `plan-${stamp}-${model}`);
  writeFileSync(base + '.md', report);
  writeFileSync(base + '.json', JSON.stringify({ label, prompts: promptStamp(), model: provider!.models.default, at: new Date().toISOString(), overall: overall(rows), rows }, null, 1));
  writeFileSync(base + '-calls.jsonl', calls.log.map((c) => JSON.stringify(c)).join('\n') + '\n');
  console.log(`\n${report}\nSaved in ${base}.md (every prompt and answer: ${base}-calls.jsonl)`);
  return rows.some((r) => r.stages.some((s) => s.error && /provider_auth|provider_config|no_key/.test(s.error))) ? 1 : 0;
}
