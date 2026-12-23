/**
 * The two halves of an Update: `pollOnce` fetches and stores the Instagram bot's new DMs (other channels:
 * lib/local/channels), `processPending` downloads the media of what came in, whatever channel it came from.
 */
import { runChannel, type Log, type PollResult } from './channels/channel.js';
import { instagramChannel, type InboxApi } from './channels/instagram.js';
import type { Media } from './media.js';
import { useOf, type UseStore } from './shared-store.js';
import type { LocalReel, LocalReelPatch, Store } from './store.js';
import { errMsg } from './util.js';

/** A download near the end of a round still gets this long. */
export const MIN_FETCH_MS = 60_000;

/** A download may take this long before another process thinks it was given up (a holder that died is noticed at once). */
const FETCH_LEASE_MS = 10 * 60_000;

/** One poll of the Instagram bot. `db`: a Store, or a SharedStore's `use`. */
export function pollOnce(
  api: InboxApi,
  db: Store | UseStore,
  opts: { now?: () => number; log?: Log; /** false: never send, only count (dry run) */ replies?: boolean } = {},
): Promise<PollResult> {
  return runChannel(instagramChannel(api), db, opts);
}

interface Counts {
  done: number;
  failed: number;
  remaining: number;
}

/**
 * Media for every reel/post still `processing`, oldest first, `parallel` at a time, until `deadline` (ms since
 * epoch) passes; the rest stays `processing` for the next call. A reel with neither frames nor caption becomes
 * `error`; otherwise `new` (ready for the map). Each reel is reserved first, so two processes never download the
 * same one, and the result is kept only while the reel is still `processing`: one skipped meanwhile stays skipped.
 * The database is used only around each download, never during it, so other processes can read while yt-dlp runs.
 * Each download gets the time left before the deadline (at least MIN_FETCH_MS) as its own deadline.
 */
export async function processPending(
  db: Store | UseStore,
  fetchMediaImpl: (url: string, opts?: { deadline?: number }) => Promise<Media>,
  opts: { log?: Log; deadline?: number; now?: () => number; parallel?: number; onProgress?: (p: Counts) => void; /** tests */ pollMs?: number } = {},
): Promise<Counts> {
  const log = opts.log ?? ((l) => console.error(l));
  const now = opts.now ?? Date.now;
  const use = useOf(db);
  const todo = await use((s) => s.listReels('processing'));
  const n: Counts = { done: 0, failed: 0, remaining: todo.length };
  const progress = () => opts.onProgress?.({ ...n });
  progress();

  // The reel's download is reserved by someone else (the desktop app runs a second copy of this server, and the map's
  // next pull may reach that one): wait for it and report its outcome, so `remaining` never says 0 while a reel is
  // still downloading. True when the reel is settled (ready, failed or skipped), false when it is still going.
  const pollMs = opts.pollMs ?? 1000;
  async function reserve(r: LocalReel, key: string): Promise<{ lease: string } | { status: 'new' | 'error' | 'gone' } | null> {
    let until = 0;
    for (;;) {
      const got = await use(async (s) => {
        const status = (await s.getReel(r.id))?.status;
        if (status !== 'processing') return { status: status === 'new' || status === 'error' ? status : ('gone' as const) };
        const lease = await s.takeLease(key, FETCH_LEASE_MS);
        return lease ? { lease } : null;
      });
      if (got !== null) return got;
      until ||= Math.max(opts.deadline ?? 0, now() + MIN_FETCH_MS);
      if (now() >= until) return null;
      await new Promise((ok) => setTimeout(ok, pollMs));
    }
  }

  async function one(r: LocalReel): Promise<boolean> {
    const key = `fetch:${r.id}`;
    const got = await reserve(r, key);
    if (got === null) return false; // still downloading elsewhere: stays in `remaining`
    if ('status' in got) { // skipped meanwhile, or downloaded by the other holder
      if (got.status !== 'gone') n[got.status === 'new' ? 'done' : 'failed']++;
      return true;
    }
    const lease = got.lease;
    let patch: LocalReelPatch;
    let frames: string[] | null = null;
    let said: string;
    try {
      if (!r.permalink) throw new Error('no link');
      const m = await fetchMediaImpl(r.permalink, opts.deadline ? { deadline: Math.max(opts.deadline, now() + MIN_FETCH_MS) } : {});
      const caption = m.caption ?? r.caption;
      if (m.frames.length === 0 && !caption) throw new Error(`no frames or caption (${m.warnings.join('; ') || 'nothing found'})`);
      frames = m.frames;
      patch = { caption, transcript: m.transcript ?? r.transcript, media_via: m.via, status: 'new', error: null };
      said = `${r.sender_name ?? '?'}: ${m.frames.length} frame(s) via ${m.via}${m.warnings.length ? ` (${m.warnings.join('; ')})` : ''}`;
    } catch (e) {
      patch = { status: 'error', error: errMsg(e) };
      said = `${r.permalink} failed: ${errMsg(e)}`;
    }
    const kept = await use(async (s) => {
      const ok = await s.finishDownload(r.id, patch, frames);
      await s.freeLease(key, lease);
      return ok;
    });
    log(`[media] ${kept ? said : `${r.permalink}: skipped while it was downloading`}`);
    if (kept && patch.status === 'new') n.done++;
    if (kept && patch.status === 'error') n.failed++;
    return true;
  }

  const worker = async () => {
    while (todo.length && !(opts.deadline && now() >= opts.deadline)) {
      if (!(await one(todo.shift()!))) continue;
      n.remaining--;
      if (n.remaining) progress(); // after the last one the answer itself says it
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.parallel ?? 1) }, worker));
  return n;
}
