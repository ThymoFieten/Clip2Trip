import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { Store } from '../../lib/local/store.js';

// Temp folders for tests, removed when the test file is done, also after a failed test. A database left open in one is
// closed first: Windows can't delete open files, and a test that fails halfway never gets to its own close().
// Not for a file whose own `after` stops a server that uses the folder: this one may run before it.
const dirs: string[] = [];
const opened: Store[] = [];

const open = Store.open;
Store.open = async (dir) => {
  const s = await open.call(Store, dir);
  if (dirs.some((d) => dir.startsWith(d))) opened.push(s);
  return s;
};

export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

after(async () => {
  if (dirs.some((d) => process.cwd().startsWith(d))) process.chdir(tmpdir()); // nor can it delete the folder we are in
  for (const s of opened) {
    // Store.close() leaves the database open when its lock was lost (on purpose), so then close that itself.
    if (!s.db.closed) await (s.lostLock() ? s.db.close() : s.close()).catch(() => {});
  }
  const gone = await Promise.allSettled(dirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));
  const failed = gone.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []));
  if (failed.length) throw new AggregateError(failed, `temp folders left behind: ${failed.map(String).join('; ')}`);
});
