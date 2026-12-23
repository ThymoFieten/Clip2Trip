/** The database's change stamp, a small file next to its folder: has anything been written since the last look? */
import { readFileSync, writeFileSync } from 'node:fs';

/** `<dir>.rev`: changes whenever a process that wrote to the database closes it (see readRev). */
function revPath(dir: string): string {
  return `${dir}.rev`;
}

/**
 * The database's change stamp: a new value after every close that followed a write. While it stays
 * the same, a read gives the same answer, so a frequent poll (`npm start`, lib/web/docs.ts) can be
 * answered without opening the database. '' when there is no stamp yet.
 */
export function readRev(dir: string): string {
  try {
    return readFileSync(revPath(dir), 'utf8');
  } catch {
    return '';
  }
}

export function bumpRev(dir: string): void {
  try {
    writeFileSync(revPath(dir), `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  } catch {
    /* a missing stamp only costs a cache miss */
  }
}
