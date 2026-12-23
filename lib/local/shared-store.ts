/** Sharing the database with other processes: wait for it, hold it for a burst of calls, let it go. */
import { StoreBusyError } from './lock.js';
import { readRev } from './rev.js';
import { Store } from './store.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Store.open, retrying while another process has the database (up to `waitMs`). */
export async function openStoreWaiting(dir: string, waitMs = 60_000, retryMs = 200): Promise<Store> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      return await Store.open(dir);
    } catch (e) {
      if (!(e instanceof StoreBusyError) || Date.now() >= until) throw e;
      await sleep(retryMs);
    }
  }
}

/** Run fn with the database open: a Store itself, or a SharedStore's `use` (opened per call, so the lock is free in between). */
export type UseStore = <T>(fn: (s: Store) => Promise<T>, opts?: { /** fn only reads */ read?: boolean }) => Promise<T>;
export const useOf = (s: Store | UseStore): UseStore => (typeof s === 'function' ? s : (fn) => fn(s));

/**
 * One store for a long-running process that shares the database with other processes (the Claude
 * desktop app starts several `clip2trip` MCP servers). Opened on first use, closed again after
 * `idleMs` without calls, so the lock is held only during a burst of calls; a busy database is
 * waited for (up to `waitMs`). Calls in the same process share the open store.
 */
export class SharedStore {
  private storeP: Promise<Store> | null = null;
  private closing: Promise<void> = Promise.resolve();
  private users = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Something other than a read used the store since it was opened: closing it changes the stamp (readRev). */
  private wrote = false;

  constructor(
    private readonly dir: string,
    private readonly opts: { idleMs?: number; waitMs?: number; retryMs?: number } = {},
  ) {}

  /** The database's change stamp (readRev). */
  stamp(): string {
    return readRev(this.dir);
  }

  /** `read`: fn only reads (Store.query), so closing afterwards leaves the change stamp alone. */
  async use<T>(fn: (s: Store) => Promise<T>, opts: { read?: boolean } = {}): Promise<T> {
    if (this.timer) clearTimeout(this.timer), (this.timer = null);
    if (!opts.read) this.wrote = true;
    this.users++;
    try {
      if (!this.storeP) {
        const p = this.closing.then(() => openStoreWaiting(this.dir, this.opts.waitMs ?? 60_000, this.opts.retryMs ?? 200));
        this.storeP = p;
        p.catch(() => {
          if (this.storeP === p) this.storeP = null;
        });
      }
      const s = await this.storeP;
      if (s.lostLock()) {
        this.storeP = null; // opened again by the next call, once the database is free
        this.closing = s.close();
        throw new Error('This process lost its hold on the database while it was open. Nothing was saved by this call: try again.');
      }
      return await fn(s);
    } finally {
      if (--this.users === 0 && this.storeP) this.timer = setTimeout(() => void this.release(), this.opts.idleMs ?? 1_000);
    }
  }

  /** Close now if nothing is running (also used on shutdown). */
  async release(): Promise<void> {
    if (this.timer) clearTimeout(this.timer), (this.timer = null);
    if (this.users > 0 || !this.storeP) return this.closing;
    const p = this.storeP;
    const wrote = this.wrote;
    this.storeP = null;
    this.wrote = false;
    this.closing = p.then((s) => s.close({ wrote })).catch(() => {});
    return this.closing;
  }
}
