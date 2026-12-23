/** Putting a backup back in place of the database folder. */
import { PGlite } from '@electric-sql/pglite';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { importRows, type Export } from './export.js';
import { lockPath, takeLock } from './lock.js';
import { bumpRev } from './rev.js';
import { ensureSchema } from './schema.js';

/**
 * Replace the database folder with a backup: rows (Export), or a whole folder as the backups before 2026-12-20
 * were (PGlite's own dump, tar.gz). Takes the lock (fails while another process has the database), moves the
 * current folder aside to `<dir>.before-restore-<stamp>` (kept, never deleted), then fills a fresh folder. If that
 * fails, the old folder is put back.
 */
export async function restoreStore(dir: string, from: Export | Uint8Array<ArrayBuffer>, stamp: string): Promise<{ previous: string | null }> {
  const lock = takeLock(lockPath(dir));
  let previous: string | null = null;
  try {
    if (existsSync(dir)) {
      const aside = `${dir}.before-restore-${stamp}`;
      try {
        renameSync(dir, aside);
      } catch (e: any) {
        throw new Error(`Could not move ${dir} aside (${e?.code ?? e}). Quit the Claude app (tray icon) and anything else using that folder (OneDrive can hold it while syncing), then try again.`);
      }
      previous = aside;
    }
    try {
      const db = from instanceof Uint8Array ? new PGlite(dir, { loadDataDir: new Blob([from]) }) : new PGlite(dir);
      if (from instanceof Uint8Array) await db.query('select 1');
      else {
        await ensureSchema(db);
        await importRows(db, from);
      }
      await db.close();
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      if (previous) renameSync(previous, dir), (previous = null);
      throw e;
    }
    return { previous };
  } finally {
    bumpRev(dir);
    lock.free();
  }
}
