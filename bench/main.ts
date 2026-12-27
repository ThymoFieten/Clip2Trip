/**
 * npm run test-model: does this model work for the map's two jobs, reading reels and planning trips? It asks the model setup chose
 * the map's own questions (the page's code, bench/reels.ts and bench/plan.ts), and says in plain words what to change.
 * Of the real setup it only reads which model that is. Sample reels, lookups and results go to the test copy's folder
 * (Clip2Trip-test in your home folder), so it can't touch the real map, its database or the bot.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createProvider, isLocalUrl, patient, probe, readLlmConfig, type LlmConfig, type Provider } from '../lib/llm/index.js';
import { dbDir, homeDir, ROOT } from '../lib/local/app.js';
import { claudeCode, claudeCodeHelp } from '../lib/local/claude-code.js';
import { geocode } from '../lib/local/geocode.js';
import { fetchMedia } from '../lib/local/media.js';
import { travelTime } from '../lib/local/plan.js';
import { createPrompter } from '../lib/local/prompt.js';
import { loadSeeds, SEED_REELS, type SavedReel } from '../lib/local/sample-reels.js';
import { SharedStore } from '../lib/local/shared-store.js';
import { tryHome, useTryHome } from '../lib/local/try-home.js';
import { errText } from '../lib/local/util.js';
import { ensureYtdlp } from '../lib/local/ytdlp-setup.js';
import * as cli from './claude-cli.js';
import { calibrate, calibrationText, JUDGE_QUESTIONS, judgeWith, type Judge } from './judge.js';
import { benchmark, benchReport, DEFAULT_STAGES, newCalls, stageFits, overall, promptStamp, providerSample, replaySample, STAGES, type Backend, type BenchRow, type StageName } from './plan.js';
import { add, questionsText, reelQuestions, tripQuestions } from './questions.js';
import { withKeys } from './reel-keys.js';
import { REEL_TASKS } from './reel-tasks.js';
import { compare, compareTable, type CompareRow, type KeyedReel } from './reels.js';
import { TRIPS } from './trips.js';
import { ofReel, ofStage, shootAll, sourceAt, versusReport, type Task } from './versus.js';
import { reelsVerdict, tripsVerdict, verdictText, type SetupFacts, type Verdict } from './verdict.js';
import { Watch } from './watch.js';

export const HELP = `npm run test-model            a quick test: 3 sample reels and one short trip
npm run test-model full       a longer one: all 10 sample reels, ${REEL_TASKS.filter((t) => !t.held).length} written ones and 5 trips

It asks before it starts. The rest is for people who change Clip2Trip; words can be combined:
  reels | trips               only one of the two jobs
  only nz,par                 these trips (npm run test-model list shows them)
  all                         every trip and every reel
  held                        only what is held back: never improve a prompt by looking at those. The report gives just the scores
  against <commit>            the map's code of that commit (main, HEAD~3, ...) and of this folder on the same tasks, in turns:
                              the 5 trips, the written reels and what is held back ("full": the sample reels too)
  runs 5                      with "against": so many times each (3)
  judge                       a model reads whether a note says what it has to; first it is tested itself, on notes with a known answer
  stage days,rework           only these parts of planning: ${Object.keys(STAGES).join(', ')}
  offline                     no OpenStreetMap and no routing (faster, less real)
  parallel 4                  so many parts of the planning test at once
  model <name>                another model of the same provider
  try                         the model of the sample map (npm run try) instead of the one from npm run setup
  claude                      your Claude plan, through Claude Code (with "model <name>" if you like)
  replay <…-calls.jsonl>      score the plans of an earlier test again, without asking anything ("save <path>" keeps that)
  yes                         start without asking`;

/** One where the places are in the caption, one with names only on screen, one named once, near the end, where a better-known place is the trap. */
export const QUICK_REELS = ['https://www.tiktok.com/@roadynz/video/7538214292923911442', 'https://www.tiktok.com/@takashiifromjapan/video/7364038640172895496', 'https://www.tiktok.com/@travel.japan_together/video/7318328025093770497'];
export const QUICK_TRIP = 'par';

const FLAGS = ['full', 'reels', 'trips', 'all', 'held', 'judge', 'offline', 'try', 'claude', 'yes', 'list', 'help'], VALUES = ['only', 'stage', 'parallel', 'model', 'replay', 'save', 'against', 'runs'];
export function readWords(args: string[]) {
  const flags = new Set<string>(), values: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!.replace(/^--/, '');
    if (FLAGS.includes(w)) flags.add(w);
    else if (VALUES.includes(w)) {
      const v = args[++i];
      if (!v) throw new Error(`"${w}" needs something after it.`);
      values[w] = v;
    } else throw new Error(`"${args[i]}" is not a word this command knows.`);
  }
  const list = (k: string) => values[k]?.split(',').map((x) => x.trim()).filter(Boolean);
  const only = list('only'), stages = (list('stage') ?? DEFAULT_STAGES) as StageName[];
  const noTrip = only?.find((id) => !TRIPS.some((t) => t.id === id)), noStage = stages.find((s) => !(s in STAGES));
  if (noTrip) throw new Error(`There is no trip "${noTrip}". Trips: ${TRIPS.map((t) => t.id).join(', ')}`);
  if (noStage) throw new Error(`There is no part "${noStage}". Parts: ${Object.keys(STAGES).join(', ')}`);
  if (values.parallel && !(Number(values.parallel) >= 1)) throw new Error('"parallel" needs a number.');
  if (values.runs && !(Number.isInteger(Number(values.runs)) && Number(values.runs) >= 1)) throw new Error('"runs" needs a number.');
  if (values.runs && !values.against) throw new Error('"runs" goes with "against".');
  const big = flags.has('full') || flags.has('all'), planning = !!only || !!values.stage, against = !!values.against, held = flags.has('held');
  const readsReels = flags.has('reels') || (!flags.has('trips') && !planning), plansTrips = flags.has('trips') || planning || !flags.has('reels');
  return {
    flags, values, stages,
    // Naming trips or parts of planning means: only that, unless "reels" is there too.
    /** So many sample reels, and which written ones. */
    reels: !readsReels || held ? 0 : big ? SEED_REELS.length : against ? 0 : QUICK_REELS.length,
    tasks: !readsReels ? [] : REEL_TASKS.filter((t) => (held ? t.held : flags.has('all') || against || (big && !t.held))),
    trips: only ? TRIPS.filter((t) => only.includes(t.id)) : !plansTrips ? [] : held ? TRIPS.filter((t) => t.held) : flags.has('all') ? TRIPS : against ? TRIPS.filter((t) => t.core || t.held) : big ? TRIPS.filter((t) => t.core) : TRIPS.filter((t) => t.id === QUICK_TRIP),
  };
}
type Words = ReturnType<typeof readWords>;

// ---------- The model ----------
interface Chosen {
  provider: Provider;
  from: string;
  facts: SetupFacts;
  cost: string;
  /** Only when nobody knows whether this model takes images (its name doesn't tell): shows it one, and corrects `provider` and `facts`. */
  tryImage?: () => Promise<void>;
}
const envOf = (file: string): NodeJS.ProcessEnv => (existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}) as NodeJS.ProcessEnv;
/** Of a .env only what says which model: never the bot, the database or another folder. */
const modelOnly = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([k, v]) => v !== undefined && /^(LLM_\w+|CLIP2TRIP_CHATGPT_FILE|YTDLP_PATH)$/.test(k)));

/** Reads the settings of the real setup and the sample map, before the environment is emptied (useTryHome). */
function readSettings(tryDir: string) {
  const real = homeDir(), mine = modelOnly({ ...envOf(join(real, '.env')), ...process.env });
  if (mine.CLIP2TRIP_CHATGPT_FILE) mine.CLIP2TRIP_CHATGPT_FILE = resolve(real, mine.CLIP2TRIP_CHATGPT_FILE);
  return { setup: mine, sample: modelOnly(envOf(join(tryDir, '.env'))) };
}

async function chooseModel(w: Words, s: ReturnType<typeof readSettings>, onWait: (ms: number, why: string) => void): Promise<Chosen | string> {
  const set = (e: NodeJS.ProcessEnv) => !!e.LLM_PROVIDER?.trim();
  const sample = w.flags.has('try') || (!set(s.setup) && set(s.sample) && !w.flags.has('claude')), env = { ...(sample ? s.sample : s.setup) };
  const change = sample ? 'npm run try provider' : 'npm run setup ai', file = sample ? 'the .env in Clip2Trip-test' : '.env';
  for (const k of ['YTDLP_PATH', 'CLIP2TRIP_CHATGPT_FILE']) { const v = env[k] || s.setup[k] || s.sample[k]; if (v) process.env[k] = v; }
  if (!w.flags.has('claude') && !set(env)) return sample ? 'The sample map has no AI model yet. Choose one with npm run try provider.' : 'No AI model chosen yet. Choose one with npm run setup, or for the sample map with npm run try provider.';
  let c: LlmConfig;
  try { c = readLlmConfig(w.flags.has('claude') ? { ...env, LLM_PROVIDER: 'claude' } : w.values.model ? { ...env, LLM_MODEL: w.values.model, LLM_MODEL_QUICK: '', LLM_VISION: 'auto' } : env); }
  catch (e) { return `${errText(e)} (${file})`; }

  if (c.provider === 'claude') {
    const state = await claudeCode();
    if (state !== 'ready') return `To test a Claude plan here, ${claudeCodeHelp(state)}.`;
    const timeoutMs = env.LLM_TIMEOUT_S ? c.timeoutMs : cli.CLI_TIMEOUT_MS, model = w.values.model;
    const provider = cli.claudeCliProvider(model ?? 'sonnet', { quick: model ?? 'haiku', timeoutMs, onWait });
    return { provider, from: `${w.flags.has('claude') ? 'you asked for it' : 'from npm run setup'}, asked through Claude Code: close to the map on claude.ai, not the same`, cost: 'They count towards the limit of your Claude plan.',
      facts: { kind: 'claude', sees: true, maxTokens: 0, timeoutS: timeoutMs / 1000, maxImages: 4, change, file } };
  }
  const p = createProvider(c)!;
  if (p.keyMissing) return p.problem ?? `There is no API key yet for ${p.label}. Enter it with ${change}.`;
  const local = c.provider === 'ollama' || isLocalUrl(c.baseUrl), kind = c.provider === 'chatgpt' ? 'chatgpt' : local ? 'local' : 'key';
  const provider = patient(p, { onWait: (ms, e) => onWait(ms, e.message.slice(0, 200)) });
  const facts: SetupFacts = { kind, sees: (await p.capabilities().catch(() => ({ vision: true }))).vision, maxTokens: c.maxTokens, timeoutS: c.timeoutMs / 1000, maxImages: c.maxImages, change, file };
  const tryImage = async () => {
    if (!(await probe(p, { tier: 'quick' })).vision) return; // it can't, or it doesn't answer at all: the test itself then says why
    if (!w.values.model) return void (facts.unsent = true); // the map sends it none either: that is what has to change
    const seeing = createProvider({ ...c, vision: 'yes' })!;
    provider.capabilities = () => seeing.capabilities();
    facts.sees = true;
  };
  return { provider, facts, ...(c.vision === 'auto' && !facts.sees ? { tryImage } : {}), from: `from ${sample ? 'npm run try' : 'npm run setup'}`, cost: kind === 'local' ? 'It runs on your own computer, so they cost nothing.' : kind === 'chatgpt' ? 'They count towards the limit of your ChatGPT plan.' : 'With a paid key this costs money.' };
}

// ---------- The sample reels ----------
const whole = (r: SavedReel) => r.via === 'yt-dlp' || r.frames.length > 1;
/** `want` reels, the quick ones first; one that can't be had whole (only its cover picture) is replaced by another of the ten. */
export async function gatherReels(dir: string, want: number, fetch: typeof fetchMedia, say: (t: string) => void): Promise<SavedReel[]> {
  const order = [...QUICK_REELS.map((u) => SEED_REELS.find((r) => r.url === u)!), ...SEED_REELS.filter((r) => !QUICK_REELS.includes(r.url))], out: SavedReel[] = [];
  for (const s of order) {
    if (out.length >= want) break;
    let why = 'only its cover picture came in';
    const [r] = await loadSeeds(dir, (url) => (say(`  downloading a sample reel (${out.length + 1} of ${want})`), fetch(url)), (l) => void (why = /skipped, (.*)/.exec(l)?.[1] ?? why), [s]);
    if (r && whole(r)) out.push(r);
    else say(`  could not be downloaded: ${s.url} (${why})`);
  }
  return out;
}

// ---------- The test ----------
const say = (t = '') => console.log(t);

export async function testModel(args: string[]): Promise<number> {
  let w: Words;
  try { w = readWords(args); } catch (e) { console.error(`${errText(e)}\n\n${HELP}`); return 1; }
  if (w.flags.has('help')) return (say(HELP), 0);
  if (w.flags.has('list')) {
    for (const t of TRIPS) say(`${t.core ? '*' : t.held ? '-' : ' '} ${t.id.padEnd(5)}${t.title}\n        who: ${t.who}; by: ${t.moves}\n        tests: ${t.tests}`);
    say(`\n* = the trips of "full"; - = held back; the quick test plans ${QUICK_TRIP}; "all" plans every trip.`);
    return 0;
  }
  // Paths as typed: from where npm was started.
  const path = (p?: string) => (p ? resolve(process.env.INIT_CWD || '.', p) : undefined), replay = path(w.values.replay), save = path(w.values.save);
  const settings = readSettings(tryHome()), home = useTryHome();
  process.chdir(home);
  if (replay) return replayRun(w, replay, save);
  let old: ReturnType<typeof sourceAt> | null = null;
  try { if (w.values.against) old = sourceAt(w.values.against, ROOT); } catch (e) { return (console.error(errText(e)), 1); }
  const runs = old ? Number(w.values.runs) || 3 : 1;

  const model = await chooseModel(w, settings, (ms, why) => say(`  (limit reached, waiting ${ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`}: ${why})`));
  if (typeof model === 'string') return (console.error(model), 1);
  const { provider: p, facts } = model, watch = new Watch();
  const label = `${p.label}${p.models.quick === p.models.default ? '' : `, with ${p.models.quick} for the first read of a reel`}`;
  say(`Testing: ${label} (${model.from})`);
  const once = add(reelQuestions(w.reels + w.tasks.length), await tripQuestions(w.trips, w.stages)), times = old ? 2 * runs : 1, judging = w.flags.has('judge') ? JUDGE_QUESTIONS : 0;
  const range = { min: once.min * times + judging, max: once.max * times + judging };
  say(`About ${questionsText(range)} questions. ${model.cost}`);
  if (!w.flags.has('yes')) {
    const ask = createPrompter(), go = await ask.yes('Start?', false);
    ask.close();
    if (!go) return (say('Not started.'), 0);
  }
  say();
  if (w.reels) await model.tryImage?.();
  const provider = watch.wrap(p);
  // The judge asks past the watch: a mistake of the judge is none of the model that plans.
  let judge: Judge | undefined;
  if (w.flags.has('judge')) {
    try { const c = await calibrate(judgeWith(p)); say(`${calibrationText(c)}\n`); if (c.usable) judge = judgeWith(p); }
    catch (e) { say(`The judge could not be tested (${errText(e).slice(0, 160)}), so the words count.\n`); }
  }

  const shared = new SharedStore(dbDir()), use: SharedStore['use'] = (fn, o) => shared.use(fn, o), online = !w.flags.has('offline'), t0 = Date.now();
  const lookups = { asked: 0, failed: 0 };
  const lookup = async (q: string, cc: string, hours?: boolean) => {
    if (!online) return [];
    lookups.asked++;
    try { return await geocode(use, q, cc, undefined, hours); } catch (e) { lookups.failed++; throw e; }
  };
  const backend: Backend | null = online ? { geocode: lookup, travelTime: (pts, mode, time) => travelTime(use, pts, mode as Parameters<typeof travelTime>[2], time) } : null;
  const jobs: { name: string; v: Verdict }[] = [], calls = newCalls();
  const same = (): Verdict => ({ kind: 'untested', line: 'Not tested, for the same reason.', more: [], todo: [] });
  let reels: CompareRow[] = [], rows: BenchRow[] = [];
  const names: Record<StageName, string> = { wish: 'the wishlist', route: 'the route', days: 'the days', rework: 'changing a day', e2e: 'route and days in one go' };
  const viaClaude = facts.kind === 'claude'; // like claude.ai's sample: no JSON schema, the page's prompt alone
  const parallel = Number(w.values.parallel) || (viaClaude ? 4 : 1);
  try {
    let got: KeyedReel[] = [];
    if (w.reels) {
      let ready: boolean | null = null;
      const io = { ok: () => {}, todo: (t: string) => say(`  ${t}`), say: (t: string) => say(`  ${t}`), save: (v: Record<string, string>) => void Object.assign(process.env, v) /* for this run; no .env is changed */, check: false };
      got = withKeys(await gatherReels(join(home, 'seed'), w.reels, async (url) => {
        if (!(ready ??= await ensureYtdlp(io))) throw new Error('yt-dlp is missing');
        return fetchMedia(url);
      }, say));
    }
    const all = [...got, ...w.tasks];
    if (old) {
      const src = { old: old.dir, new: undefined }, asked: object[] = [], tasks: Task[] = [
        ...all.map((r): Task => ({ name: r.held ? r.url.split('/').at(-2)! : r.tests, kind: 'reels', held: !!r.held, shoot: async (v) => ofReel((await compare([r], provider, { geocode: lookup, online, src: src[v] })).rows[0]!) })),
        ...w.trips.flatMap((sc) => w.stages.filter((s) => stageFits(sc, s)).map((s): Task => ({ name: `${sc.id} ${s}`, kind: 'trips', held: !!sc.held,
          shoot: async (v) => {
            const own = newCalls(), r = await STAGES[s](sc, { sample: providerSample(provider, !viaClaude), backend, calls: own, src: src[v], ...(judge ? { judge } : {}) });
            if (!sc.held) asked.push(...own.log.map((c) => ({ trip: sc.id, version: v, ...c })));
            return ofStage(r);
          } })))];
      let dry = 0; // a service that is down for good: no use in trying every task
      watch.start('trips');
      const shots = await shootAll(tasks, runs, { parallel, stop: () => !!watch.stopped || dry >= 8, onShot: (s, done, n) => { dry = s.score == null ? dry + 1 : 0; watch.start('trips'); say(`  ${done} of ${n}: ${s.version}, ${s.task}: ${s.score == null ? 'no result' : `${Math.round(s.score * 100)}%`}${s.critical.length ? ', critical' : ''}`); } });
      const { text } = versusReport(shots, { old: `${w.values.against} (${old.commit.slice(0, 7)})`, new: 'this folder' }, runs);
      const dir = join(home, 'results'), file = join(dir, `against-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${p.models.default.replace(/[^\w.-]+/g, '_')}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(file + '.md', `${text}\nModel: ${label}.\n`);
      writeFileSync(file + '.json', JSON.stringify({ label, old: old.commit, runs, shots: shots.map((s) => (s.held ? { ...s, critical: s.critical.map(() => 'held back'), lost: undefined, pins: undefined, error: s.error && 'held back' } : s)) }, null, 1));
      writeFileSync(file + '-calls.jsonl', asked.map((c) => JSON.stringify(c)).join('\n') + '\n');
      say(`\n${text}\nDetails: ${file}.md`);
      return 0;
    }
    if (w.reels || all.length) {
      say('Reading reels');
      watch.start('reels');
      ({ rows: reels } = await compare(all, provider, { geocode: lookup, online, onRow: (r, i) => say(`  ${i + 1} of ${all.length}: ${r.key?.ok ? 'right' : r.status === 'failed' ? 'no answer' : 'not right'} (${r.held ? 'held back' : r.tests}; ${r.seconds.toFixed(0)} s)`) }));
      jobs.push({ name: 'Reads reels', v: reelsVerdict({ rows: reels, missing: w.reels - got.length }, watch.of('reels'), facts) });
      say();
    }
    if (w.trips.length && watch.stopped) jobs.push({ name: 'Plans trips', v: same() });
    else if (w.trips.length) {
      say('Planning trips');
      watch.start('trips');
      rows = await benchmark(w.trips, w.stages, { sample: providerSample(provider, !viaClaude), backend, calls, parallel, ...(judge ? { judge } : {}),
        onStage: (sc, r) => say(`  ${sc.title}, ${names[r.stage as StageName]}: ${r.score == null ? 'no result' : `${Math.round(r.score * 100)}%`}${r.error ? ` (${r.error.slice(0, 160)})` : ''} (${r.calls === 1 ? '1 question' : `${r.calls} questions`}, ${r.seconds} s)`) });
      const routed = rows.some((r) => r.stages.some((s) => s.stage === 'route' || s.stage === 'e2e'));
      jobs.push({ name: 'Plans trips', v: tripsVerdict(rows, watch.of('trips'), facts, { route: routed || !w.stages.includes('route'), lookupsFailed: lookups.failed > 0 }) });
      say();
    }
  } finally { await shared.release(); }

  const verdict = [verdictText(jobs), ...(lookups.failed ? [`OpenStreetMap could not be reached ${lookups.failed} of ${lookups.asked} times. That is not the model's fault.`] : [])].join('\n\n');
  const file = saveRun(home, { label, model: p.models.default, verdict, reels, rows, watch, calls, minutes: (Date.now() - t0) / 60_000, week: facts.kind === 'claude' ? cli.weekUsed : null });
  say(`${verdict}\n\nThese results are about your setup only, and stay on this computer.\nDetails: ${file}`);
  return 0;
}

// ---------- Saved results ----------
interface Saved { rows: BenchRow[]; reels?: { url: string; ok: boolean }[]; prompts: string; at: string }
function saveRun(home: string, r: { label: string; model: string; verdict: string; reels: CompareRow[]; rows: BenchRow[]; watch: Watch; calls: ReturnType<typeof newCalls>; minutes: number; week: number | null }): string {
  const dir = join(home, 'results'), name = r.model.replace(/[^\w.-]+/g, '_'), at = new Date().toISOString();
  mkdirSync(dir, { recursive: true });
  // The last test of the same model, to show what changed (the report says when the prompts were different then).
  const before = readdirSync(dir).filter((f) => /^(plan|test)-/.test(f) && f.endsWith(`-${name}.json`)).sort((a, b) => a.slice(5).localeCompare(b.slice(5)))
    .map((f): Saved | null => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { return null; } }).filter((j): j is Saved => !!j && Array.isArray(j.rows));
  const parts = [`# ${r.label}, ${at.slice(0, 16).replace('T', ' ')}`, '', '```', r.verdict, '```', ''];
  if (r.reels.length) {
    parts.push(compareTable(r.reels, 'Reading reels'));
    const old = before.filter((j) => j.reels?.length).pop()?.reels, both = r.reels.filter((x) => old?.some((o) => o.url === x.url));
    if (old && both.length) parts.push(`The last test of this model had ${old.filter((o) => o.ok && both.some((x) => x.url === o.url)).length} of the same ${both.length} reels right, this one ${both.filter((x) => x.key?.ok).length}.`, '');
  }
  if (r.rows.length) parts.push(benchReport(r.rows, 'Planning trips', before.filter((j) => j.rows.length).pop() ?? null));
  parts.push(`${r.watch.notes.length} questions, ${Math.round(r.watch.notes.reduce((n, x) => n + x.seconds, 0))} s of model time, ${Math.round(r.minutes)} min in all.`, ...(r.week == null ? [] : [`Weekly limit of the Claude plan: ${Math.round(r.week * 100)}% used after this test.`]), '');
  const base = join(dir, `test-${at.slice(0, 19).replace(/[:T]/g, '-')}-${name}`);
  writeFileSync(base + '.md', parts.join('\n'));
  writeFileSync(base + '.json', JSON.stringify({ label: r.label, model: r.model, prompts: promptStamp(), at, overall: overall(r.rows), rows: r.rows, reels: r.reels.map((x) => ({ url: x.url, ok: !!x.key?.ok })) }, null, 1));
  // Every question and answer; the planning ones can be scored again (replay).
  const reelCalls = r.watch.notes.filter((n) => n.job === 'reels').map((n) => ({ stage: 'reels', prompt: n.prompt, answer: n.answer, images: n.images, seconds: n.seconds, ...(n.code ? { error: `${n.code}: ${n.message}` } : {}) }));
  writeFileSync(base + '-calls.jsonl', [...reelCalls, ...r.calls.log].map((c) => JSON.stringify(c)).join('\n') + '\n');
  return base + '.md';
}

async function replayRun(w: Words, file: string, save?: string): Promise<number> {
  if (!existsSync(file)) return (console.error(`There is no file ${file}. It is the …-calls.jsonl of an earlier test.`), 1);
  const log = (file.endsWith('.gz') ? gunzipSync(readFileSync(file)).toString('utf8') : readFileSync(file, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.stage !== 'reels');
  const trips = w.values.only ? w.trips : TRIPS.filter((t) => log.some((c) => c.trip === t.id)), calls = newCalls();
  const stages = w.values.stage ? w.stages : (Object.keys(STAGES) as StageName[]).filter((s) => log.some((c) => c.stage === s));
  if (!trips.length || !stages.length) return (console.error('That test planned no trips, so there is nothing to score again.'), 1);
  const shared = new SharedStore(dbDir()), use: SharedStore['use'] = (fn, o) => shared.use(fn, o);
  const backend: Backend | null = w.flags.has('offline') ? null : { geocode: (q, cc, hours) => geocode(use, q, cc, undefined, hours), travelTime: (pts, mode, time) => travelTime(use, pts, mode as Parameters<typeof travelTime>[2], time) };
  let rows: BenchRow[];
  try { rows = await benchmark(trips, stages, { sample: replaySample(log), backend, calls, parallel: Number(w.values.parallel) || 4 }); } finally { await shared.release(); }
  const label = `Replay of ${basename(file)}${backend ? '' : ', offline'}`, report = benchReport(rows, label, null);
  if (save) { // scoring again is not a test: saved only where asked
    writeFileSync(save + '.md', report);
    writeFileSync(save + '.json', JSON.stringify({ label, prompts: promptStamp(), model: basename(save), at: new Date().toISOString(), overall: overall(rows), rows }, null, 1));
    writeFileSync(save + '-calls.jsonl.gz', gzipSync(calls.log.map((c) => JSON.stringify(c)).join('\n') + '\n'));
  }
  say(report);
  return 0;
}
