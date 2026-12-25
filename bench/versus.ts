/**
 * npm run test-model against <commit>: the map's code of that commit (old) and of this folder (new) on the same tasks, a few times
 * each, in turns. One run says little, because a model answers differently every time. This says whether the difference is bigger than that, what it does to the tokens, and
 * apart from the average whether anything that spoils a trip or a map got more common (the gate) and whether it also holds on the
 * tasks held back. Only artifact/src differs between the two; the server's part, the tasks and the checks are this folder's.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { StageResult } from './plan.js';
import type { CompareRow } from './reels.js';

/** artifact/src of a commit, in a folder of its own (gone when the process ends). */
export function sourceAt(ref: string, root: string): { dir: string; commit: string } {
  const git = (...a: string[]) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] });
  let commit: string;
  try { commit = git('rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`).trim(); } catch { throw new Error(`git knows no commit "${ref}" here.`); }
  const files = git('-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', commit, 'artifact/src').split('\n').filter(Boolean);
  if (!files.includes('artifact/src/page.html')) throw new Error(`"${ref}" is from before artifact/src: it can't be compared.`);
  const dir = mkdtempSync(join(tmpdir(), 'clip2trip-old-'));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  for (const f of files) {
    const to = join(dir, f);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, git('show', `${commit}:${f}`));
  }
  return { dir: join(dir, 'artifact', 'src'), commit };
}

export type Version = 'old' | 'new';
/** One task, done once by one version. */
export interface Shot {
  task: string;
  kind: 'reels' | 'trips';
  held: boolean;
  version: Version;
  run: number;
  /** 0..1; null: no result, and not because of the version (a limit, a timeout). */
  score: number | null;
  critical: string[];
  input: number;
  output: number;
  est: boolean;
  calls: number;
  error?: string;
  /** What it lost points on, in words. */
  lost?: string[];
  /** A reel: the pins that came out. */
  pins?: CompareRow['places'];
}
export interface Task { name: string; kind: Shot['kind']; held: boolean; shoot: (v: Version) => Promise<Pick<Shot, 'score' | 'critical' | 'input' | 'output' | 'est' | 'calls' | 'error' | 'lost' | 'pins'>> }

/** Codes that are about the provider or the network. Anything else that leaves no plan (no JSON, no usable day) is the version's own doing. */
const OUTSIDE = /^(provider_auth|provider_config|no_key|quota_exhausted|plan_unavailable|rate_limited|limit|timeout|upstream_error|request_too_large|too_many_images|images_unavailable|cancelled)\b/;
export const outside = (error: string | undefined) => !!error && OUTSIDE.test(error);
export const ofStage = (r: StageResult) => ({ score: outside(r.error) ? null : r.score ?? (r.error ? 0 : null), critical: r.results.filter((x) => x.critical).map((x) => `${x.text}${x.detail ? `: ${x.detail}` : ''}`),
  input: r.input ?? 0, output: r.output ?? 0, est: !!r.est, calls: r.calls, ...(r.error ? { error: r.error } : {}),
  lost: r.results.filter((x) => x.score != null && x.score < 1).map((x) => `${x.text} (${Math.round(x.score! * 100)}%, weight ${x.weight})${x.detail ? `: ${x.detail}` : ''}`) });
export const ofReel = (r: CompareRow) => ({ score: r.status === 'failed' && outside(r.note.replace(/^the bigger[^.]*\. /, '')) ? null : r.key?.ok ? 1 : 0, critical: r.key?.critical ?? [], input: r.input ?? 0, output: r.output ?? 0, est: !!r.est, calls: r.calls,
  ...(r.status === 'failed' ? { error: r.note } : {}), pins: r.places,
  lost: !r.key || r.key.ok ? [] : [[...r.key.missed.map((x) => `missed ${x}`), ...r.key.misplaced.map((x) => `in the wrong spot: ${x}`), ...r.key.invented.map((x) => `invented ${x}`), ...(r.key.waits ? ['left waiting'] : [])].join(', ') || `not right (${r.status})`] });

/** Every task `runs` times by both versions, `parallel` at a time. Old and new take turns, so an hour in which the model is slow or odd hits both. */
export async function shootAll(tasks: Task[], runs: number, o: { parallel?: number; stop?: () => boolean; onShot?: (s: Shot, done: number, all: number) => void }): Promise<Shot[]> {
  const jobs = Array.from({ length: runs }, (_, run) => tasks.flatMap((t, i) => ((run + i) % 2 ? ['new', 'old'] as const : ['old', 'new'] as const).map((version) => ({ t, run, version })))).flat();
  const out: Shot[] = [];
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !o.stop?.()) {
      const { t, run, version } = jobs[next++]!;
      const s: Shot = { task: t.name, kind: t.kind, held: t.held, version, run, ...await t.shoot(version) };
      out.push(s);
      o.onShot?.(s, out.length, jobs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.parallel ?? 1) }, worker));
  return out;
}

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
/** The same "random" numbers every time, so the same results give the same report. */
const dice = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

export interface Side { score: number; critical: number; shots: number; input: number; output: number; calls: number }
export interface Part {
  tasks: number;
  old: Side;
  new: Side;
  /** new minus old, and where that difference lies in 90 of 100 repeats (tasks and runs drawn again). */
  diff: number;
  low: number;
  high: number;
  /** Tasks on which the new version scored higher, and lower. */
  up: string[];
  down: string[];
}
/** Fewer tasks than this say nothing about others. */
export const MIN_TASKS = 5;
/** Only runs both versions finished count: a run one of them lost to a limit would make it look cheap. */
export function weigh(shots: Shot[]): Part | null {
  const by = new Map<string, Map<number, Partial<Record<Version, Shot>>>>();
  for (const s of shots) { const t = by.get(s.task) ?? new Map(); by.set(s.task, t); t.set(s.run, { ...t.get(s.run), [s.version]: s }); }
  const tasks = [...by].map(([name, runs]) => ({ name, pairs: [...runs.values()].filter((p): p is Record<Version, Shot> => p.old?.score != null && p.new?.score != null) })).filter((t) => t.pairs.length);
  if (!tasks.length) return null;
  // Every task counts as much, however many of its runs were finished.
  const side = (v: Version): Side => { const all = tasks.flatMap((t) => t.pairs.map((p) => p[v])), sum = (f: (s: Shot) => number) => all.reduce((n, s) => n + f(s), 0);
    return { score: mean(tasks.map((t) => mean(t.pairs.map((p) => p[v].score!)))), critical: all.filter((s) => s.critical.length).length, shots: all.length, input: sum((s) => s.input), output: sum((s) => s.output), calls: sum((s) => s.calls) }; };
  const deltas = tasks.map((t) => ({ name: t.name, d: t.pairs.map((p) => p.new.score! - p.old.score!) }));
  const roll = dice(1), pick = <T>(x: T[]) => x[Math.floor(roll() * x.length)]!;
  const again = Array.from({ length: 2000 }, () => mean(deltas.map(() => { const t = pick(deltas); return mean(t.d.map(() => pick(t.d))); }))).sort((a, b) => a - b);
  return { tasks: tasks.length, old: side('old'), new: side('new'), diff: mean(deltas.map((t) => mean(t.d))), low: again[100]!, high: again[1899]!,
    up: deltas.filter((t) => mean(t.d) > 0.02).map((t) => t.name), down: deltas.filter((t) => mean(t.d) < -0.02).map((t) => t.name) };
}

export interface Outcome { kind: 'take' | 'keep' | 'unclear'; line: string; why: string[] }
/** So much worse is still "as good" when the tokens go down. */
export const SLACK = 0.03;
const pct = (x: number) => `${Math.round(x * 100)}%`, pts = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`;
const tokens = (s: Side) => s.input + s.output;
export function decide(tuned: Part | null, held: Part | null): Outcome {
  const parts = [['the open tasks', tuned], ['the tasks held back', held]].filter((x): x is [string, Part] => !!x[1]);
  if (!parts.length) return { kind: 'unclear', line: 'No result: no task was finished by both versions.', why: [] };
  const crit = (v: Version) => parts.reduce((n, [, p]) => n + p[v].critical, 0), use = (v: Version) => parts.reduce((n, [, p]) => n + tokens(p[v]), 0);
  const why: string[] = [];
  // The gate first: no average and no saving makes up for it.
  if (crit('new') > crit('old')) why.push(`critical failures went up, from ${crit('old')} to ${crit('new')} runs`);
  for (const [name, p] of parts) if (p.tasks >= MIN_TASKS ? p.high < 0 : p.diff < -0.1) why.push(`it scores worse on ${name} (${pts(p.diff)} points)`);
  if (why.length) return { kind: 'keep', line: 'Keep the old version.', why };
  if (!tuned || tuned.tasks < MIN_TASKS) return { kind: 'unclear', line: `Can't tell: that takes at least ${MIN_TASKS} open tasks.`, why };
  if (!held) return { kind: 'unclear', line: 'Can\'t tell: no task held back was finished, so nobody knows if it only helps the tasks it was made for.', why };
  const saved = 1 - use('new') / Math.max(1, use('old')), clean = crit('new') ? [`it is not clean: ${crit('new')} runs still have a critical failure (old: ${crit('old')})`] : [];
  if (tuned.low > 0) return { kind: 'take', line: 'Take the new version: it scores better.', why: clean };
  if (saved >= 0.03 && tuned.low >= -SLACK) return { kind: 'take', line: `Take the new version: it scores about the same with ${pct(saved)} fewer tokens.`, why: clean };
  return { kind: 'unclear', line: 'No clear difference.', why: [...(saved >= 0.03 ? [`it uses ${pct(saved)} fewer tokens, but could be more than ${SLACK * 100} points worse: more runs can tell`] : []), ...clean] };
}

export function versusReport(shots: Shot[], names: Record<Version, string>, runs: number): { text: string; outcome: Outcome } {
  const tuned = weigh(shots.filter((s) => !s.held)), held = weigh(shots.filter((s) => s.held)), outcome = decide(tuned, held);
  const change = (a: number, b: number) => (a ? ` (${b >= a ? '+' : ''}${Math.round((b / a - 1) * 100)}%)` : '');
  const L = [`# Old and new on the same tasks, ${runs} time${runs === 1 ? '' : 's'} each`, '', `Old: ${names.old}. New: ${names.new}.`, '', `**${outcome.line}**`, ...outcome.why.map((w) => `- ${w}`), ''];
  const kinds = (['reels', 'trips'] as const).filter((k) => shots.some((s) => s.kind === k));
  const lines: [string, Part | null][] = [['Open tasks', tuned], ...(kinds.length > 1 ? kinds.map((k): [string, Part | null] => [k === 'reels' ? 'of which reels' : 'of which trips', weigh(shots.filter((s) => !s.held && s.kind === k))]) : []), ['Held back', held]];
  L.push('| | Tasks | Score old | Score new | Difference (90% range) | Critical old | Critical new | Tokens old | Tokens new |', '|---|---|---|---|---|---|---|---|---|');
  for (const [name, p] of lines) if (p) L.push(`| ${name} | ${p.tasks} | ${pct(p.old.score)} | ${pct(p.new.score)} | ${pts(p.diff)}${p.tasks >= MIN_TASKS ? ` (${pts(p.low)} to ${pts(p.high)})` : ' (too few tasks for a range)'} | ${p.old.critical} of ${p.old.shots} | ${p.new.critical} of ${p.new.shots} | ${tokens(p.old)} | ${tokens(p.new)}${change(tokens(p.old), tokens(p.new))} |`);
  const both = [tuned, held].filter((p): p is Part => !!p), sum = (v: Version, f: (s: Side) => number) => both.reduce((n, p) => n + f(p[v]), 0);
  L.push('', `Questions ${sum('old', (s) => s.calls)} and ${sum('new', (s) => s.calls)}; tokens in ${sum('old', (s) => s.input)} and ${sum('new', (s) => s.input)}, out ${sum('old', (s) => s.output)} and ${sum('new', (s) => s.output)}${shots.some((s) => s.est) ? ' (partly estimated: the provider gave no count)' : ''}.`, '');
  if (tuned?.up.length) L.push(`Better on: ${tuned.up.join(', ')}.`, '');
  if (tuned?.down.length) L.push(`Worse on: ${tuned.down.join(', ')}.`, '');
  const crit = new Map<string, Record<Version, number>>();
  for (const s of shots) if (!s.held) for (const c of new Set(s.critical)) { const k = `${s.task}: ${c}`; const e = crit.get(k) ?? { old: 0, new: 0 }; e[s.version]++; crit.set(k, e); }
  if (crit.size) L.push('## Critical failures on the open tasks', '', '| What | Runs old | Runs new |', '|---|---|---|', ...[...crit].sort((a, b) => b[1].new - a[1].new || b[1].old - a[1].old).slice(0, 20).map(([k, n]) => `| ${k.replace(/\|/g, '/')} | ${n.old} | ${n.new} |`), '');
  const points = shots.filter((s) => !s.held && s.lost?.length);
  if (points.length) L.push('## Where the open tasks lost points', '', '| Task | Version, run | What |', '|---|---|---|', ...points.sort((a, b) => a.task.localeCompare(b.task) || b.version.localeCompare(a.version) || a.run - b.run)
    .map((s) => `| ${s.task} | ${s.version} ${s.run + 1} | ${s.lost!.join('; ').replace(/\|/g, '/')} |`), '');
  const lost = shots.filter((s) => s.score == null);
  if (lost.length) L.push(`${lost.length} run${lost.length === 1 ? '' : 's'} gave no result because of a limit or the network (${lost[0]!.error?.slice(0, 120) ?? 'nothing to score'}): not counted, nor is the same run of the other version.`, '');
  return { text: L.join('\n'), outcome };
}
