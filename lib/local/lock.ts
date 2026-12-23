/**
 * The lock file next to the database folder: only one process may have the database open at a time.
 */
import { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function lockPath(dir: string): string {
  return `${resolve(dir)}.lock`;
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === 'EPERM';
  }
}

/** A holder touches its lock file this often, ... */
const LOCK_BEAT_MS = 15_000;
/** ... so a lock file untouched for this long is suspect: its holder crashed, or the computer slept. */
export const LOCK_STALE_MS = 120_000;
/** A suspect lock whose process is alive is taken only after watching it this long without a touch (three heartbeats). */
export const LOCK_WATCH_MS = 3 * LOCK_BEAT_MS;

export class StoreBusyError extends Error {}

/** A lock this process holds. The file stays a bare PID (servers before 2026-12-20 read it as a number); it is known by its file id. */
export interface Lock {
  /** The lock file is still the one this process made. */
  mine(): boolean;
  /** Stop the heartbeat and delete the file, if it is still ours. */
  free(): void;
}

/** Locks this process holds: the PID in the file can't tell two opens in one process apart. */
const held = new Set<string>();
/** Suspect locks of living processes: what they looked like, and since when. */
const watched = new Map<string, { look: string; since: number }>();

const fileId = (path: string): string => {
  const st = statSync(path, { bigint: true });
  return `${st.ino}:${st.birthtimeNs}`;
};
const busy = () => new StoreBusyError('The database is busy in another Clip2Trip process (usually the Claude desktop app). Try again in a moment.');

/**
 * Create the lock file atomically ('wx'), so two processes starting together cannot both get it. A lock left by a
 * dead process is removed. One whose process is alive is never taken at first sight, however old its heartbeat:
 * after the computer slept, its holder is still writing. Only when it stays untouched for LOCK_WATCH_MS while this
 * process watches (a PID given to another program) is it removed.
 */
export function takeLock(lock: string, now = Date.now()): Lock {
  if (held.has(lock)) throw busy();
  for (let tries = 0; tries < 5; tries++) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      return ownLock(lock);
    } catch (e: any) {
      if (e?.code !== 'EEXIST') throw e;
    }
    let content = '', touched = 0, id = '';
    try {
      content = readFileSync(lock, 'utf8');
      touched = statSync(lock).mtimeMs;
      id = fileId(lock);
    } catch {
      continue; // removed in between: try again
    }
    const pid = Number(content);
    if (pid && pid !== process.pid && pidAlive(pid)) {
      if (now - touched <= LOCK_STALE_MS) {
        watched.delete(lock);
        throw busy();
      }
      const look = `${id} ${touched}`;
      const w = watched.get(lock);
      if (w?.look !== look) watched.set(lock, { look, since: now });
      if (w?.look !== look || now - w.since < LOCK_WATCH_MS) throw busy();
    }
    watched.delete(lock);
    try {
      if (fileId(lock) === id) rmSync(lock, { force: true }); // looked at again, so a fresh lock is not deleted
    } catch {
      /* already gone */
    }
  }
  throw new StoreBusyError('Could not take the database lock. Try again in a moment.');
}

function ownLock(lock: string): Lock {
  held.add(lock);
  const id = fileId(lock);
  const mine = () => {
    try {
      return fileId(lock) === id;
    } catch {
      return false;
    }
  };
  const beat = setInterval(() => {
    const now = new Date();
    try {
      if (mine()) utimesSync(lock, now, now);
    } catch {
      /* removed: nothing to keep alive */
    }
  }, LOCK_BEAT_MS);
  beat.unref();
  return {
    mine,
    free() {
      clearInterval(beat);
      if (mine()) rmSync(lock, { force: true });
      held.delete(lock);
    },
  };
}
