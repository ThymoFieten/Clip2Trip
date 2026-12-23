/**
 * One "pull": fetch new DMs from every channel in use (lib/local/channels), then fetch media until the time budget is
 * used up (the rest waits for the next pull). Used by the map's Update button (via the local MCP
 * server) and by `npm run reels fetch`.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { reloadToken, rememberEnv, tokenWarning } from './bot-token.js';
import { COUNTS as POLL_COUNTS, emptyPoll, mergePolls, runChannel, type PollResult } from './channels/channel.js';
import { enabledChannels, takeCollected } from './channels/index.js';
import { processPending } from './fetcher.js';
import { fetchMedia } from './media.js';
import { useOf, type UseStore } from './shared-store.js';
import type { Store } from './store.js';
import { errMsg, setting } from './util.js';

/** The repo folder (the desktop app starts the server from an unknown working directory). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * The Clip2Trip folder (.env, data/): CLIP2TRIP_HOME when set (the desktop extension passes the folder the
 * owner picked at install, since its own code lives in the app's extension folder), else the repo.
 */
export const homeDir = (env = process.env): string => setting('HOME', env) || ROOT;

/** chdir to the Clip2Trip folder and load its .env (once). */
export function useRepoRoot(): void {
  process.chdir(homeDir());
  if (existsSync('.env')) process.loadEnvFile('.env');
  rememberEnv();
}

export const dbDir = () => setting('DB') || 'data/pglite';

export interface PullResult extends Omit<PollResult, 'unknown' | 'notices'> {
  /** Things to tell the owner in plain words: a channel that was skipped, messages that may be lost. */
  notices?: string[];
  /** People who DMed the bot, are not in users and not ignored: they want to join (the map's inbox lists them). */
  unknown: string[];
  mediaReady: number;
  mediaFailed: number;
  /** Reels still waiting for media: call pull again. */
  remaining: number;
  /** Set when the bot's token runs out soon and could not be refreshed. */
  tokenWarning?: string | null;
}

/**
 * `db`: a Store, or a SharedStore's `use`: then the database is held only in short bursts (reading and
 * storing DMs, around each download), never during an Instagram call or while yt-dlp runs.
 */
export async function pull(
  db: Store | UseStore,
  opts: { budgetMs?: number; replies?: boolean; log?: (l: string) => void; onProgress?: (r: PullResult) => void; /** tests */ fetchMedia?: typeof fetchMedia } = {},
): Promise<PullResult> {
  const start = Date.now();
  const log = opts.log ?? console.error;
  const use = useOf(db);
  reloadToken();
  const defs = enabledChannels();
  // One channel failing (an expired login, Telegram unreachable) does not stop the others: its error becomes a
  // notice. Only when every channel fails does the pull fail.
  let p: PollResult = emptyPoll();
  const errors: { label: string; error: unknown }[] = [];
  for (const def of defs) {
    try {
      p = mergePolls(p, await runChannel(await def.open(log), use, { replies: opts.replies, log }));
    } catch (e) {
      const error = def.explain?.(e) ?? e;
      errors.push({ label: def.label, error });
      if (defs.length > 1) log(`[${def.id}] ${errMsg(error)}`);
    }
  }
  if (errors.length === defs.length) throw errors[0]!.error;
  p = mergePolls(await use((s) => takeCollected(s)), p);
  p.notices.push(...errors.map((x) => `${x.label} was skipped: ${errMsg(x.error)}`));
  const result = (m: { done: number; failed: number; remaining: number }): PullResult => ({
    ...p,
    unknown: p.unknown.map((u) => (u.username ?? `id ${u.id}`) + (u.name ? ` (${u.name})` : '')),
    mediaReady: m.done,
    mediaFailed: m.failed,
    remaining: m.remaining,
    tokenWarning: defs.some((d) => d.id === 'instagram') ? tokenWarning() : null,
  });
  const m = await processPending(use, opts.fetchMedia ?? fetchMedia, {
    log,
    parallel: 2,
    deadline: opts.budgetMs ? start + opts.budgetMs : undefined,
    onProgress: opts.onProgress && ((x) => opts.onProgress!(result(x))),
  });
  return result(m);
}

/** What one `pull` tool call reports: counts since the previous call, `remaining` > 0 while work is left. */
interface PullReport extends PullResult {
  /** The pull is still going on in the server (downloads); call again for the rest. */
  running: boolean;
}

const COUNTS = [...POLL_COUNTS, 'mediaReady', 'mediaFailed'] as const;

const zero = (): PullResult => ({ ...emptyPoll(), unknown: [], mediaReady: 0, mediaFailed: 0, remaining: 0 });

/** `now` minus what was already reported: counts subtracted, names not reported before; `remaining` as it is now. */
function delta(now: PullResult, before: PullResult | null): PullResult {
  const b = before ?? zero();
  const out = { ...now } as PullResult;
  for (const k of COUNTS) out[k] = (now[k] ?? 0) - (b[k] ?? 0);
  out.unknown = now.unknown.filter((u) => !b.unknown.includes(u));
  out.gaps = now.gaps.filter((g) => !b.gaps.includes(g));
  out.notices = (now.notices ?? []).filter((n) => !b.notices?.includes(n));
  return out;
}

function add(a: PullResult, b: PullResult): PullResult {
  const out = { ...b } as PullResult;
  for (const k of COUNTS) out[k] = a[k] + b[k];
  out.unknown = [...new Set([...a.unknown, ...b.unknown])];
  out.gaps = [...new Set([...a.gaps, ...b.gaps])];
  out.notices = [...new Set([...(a.notices ?? []), ...(b.notices ?? [])])];
  return out;
}

interface Job {
  promise: Promise<PullResult>;
  latest: PullResult | null;
  reported: PullResult | null;
  finished: boolean;
  error?: unknown;
}

/**
 * Pulls that outlast a tool call: the first call starts one, and every call waits at most `waitMs`
 * for it, then answers with what happened since the previous answer. Downloads keep going in the
 * server between calls, so no call runs into the app's tool-call timeout however slow Instagram or
 * yt-dlp is. The map calls again while `remaining` > 0 (it adds up the counts).
 */
export class PullRounds {
  private job: Job | null = null;

  constructor(
    private readonly run: (onProgress: (r: PullResult) => void) => Promise<PullResult>,
    private readonly waitMs = 40_000,
  ) {}

  private start(): Job {
    const job: Job = { promise: null as any, latest: null, reported: null, finished: false };
    job.promise = this.run((r) => (job.latest = r)).then(
      (r) => ((job.latest = r), (job.finished = true), r),
      (e) => {
        job.error = e;
        job.finished = true;
        throw e;
      },
    );
    job.promise.catch(() => {}); // reported to the caller that waits for it
    return job;
  }

  private take(job: Job): PullResult {
    if (!job.latest) return zero();
    const d = delta(job.latest, job.reported);
    job.reported = job.latest;
    return d;
  }

  async next(): Promise<PullReport> {
    // A pull that finished while nobody waited (map closed mid-Update): hand over what it found, start afresh.
    let carry = zero();
    if (this.job?.finished) {
      if (!this.job.error) carry = this.take(this.job);
      this.job = null;
    }
    const job = (this.job ??= this.start());
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([job.promise.catch(() => {}), new Promise((r) => (timer = setTimeout(r, this.waitMs)))]);
    clearTimeout(timer);
    if (job.finished && this.job === job) this.job = null;
    if (job.error) throw job.error;
    const out = add(carry, this.take(job));
    return { ...out, remaining: job.finished ? out.remaining : Math.max(1, job.latest?.remaining ?? 1), running: !job.finished };
  }
}
