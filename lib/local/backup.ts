/**
 * Backups of the local store: every row except video frames as one gzipped JSON file (export.ts), in
 * data/backups (CLIP2TRIP_BACKUPS overrides): people, reels, pins, and the copy of the trip plans. Around 0.1 MB,
 * and it syncs safely through OneDrive/Dropbox, unlike the live database folder. Backups from before 2026-12-20 are
 * a dump of the whole folder (.tar.gz, ~16-39 MB); they can still be put back. The MCP server makes one a day on its own; `npm run reels backup` makes one
 * now and `npm run reels restore <file>` puts one back (the current folder is kept next to it).
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { restoreStore } from './restore.js';
import type { UseStore } from './shared-store.js';
import { Store } from './store.js';
import { setting } from './util.js';

export const backupsDir = () => setting('BACKUPS') || 'data/backups';

/** Backups kept (newest first); older ones are deleted after each new one. */
export const KEEP = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const NAME = /^clip2trip-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z\.(?:json|tar)\.gz$/;

/** 2026-12-09T14:30:05Z → clip2trip-2026-12-09T14-30-05Z.json.gz (sorts by time). */
export function backupName(at: Date): string {
  return `clip2trip-${at.toISOString().slice(0, 19).replace(/:/g, '-')}Z.json.gz`;
}

interface BackupInfo {
  file: string;
  path: string;
  at: Date;
  bytes: number;
}

/** Backups in `dir`, newest first (only files named by backupName). */
export function listBackups(dir = backupsDir()): BackupInfo[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .map((file) => {
      const m = NAME.exec(file);
      if (!m) return null;
      const path = join(dir, file);
      return { file, path, at: new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`), bytes: statSync(path).size };
    })
    .filter((b): b is BackupInfo => b !== null)
    .sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** Delete all but the newest `keep` backups, and half-written temp files. Returns the deleted names. */
export function pruneBackups(dir = backupsDir(), keep = KEEP): string[] {
  const gone = listBackups(dir).slice(keep).map((b) => b.path);
  try {
    for (const f of readdirSync(dir)) if (f.startsWith('clip2trip-') && f.endsWith('.tmp')) gone.push(join(dir, f));
  } catch {
    /* no folder */
  }
  for (const p of gone) rmSync(p, { force: true });
  return gone.map((p) => basename(p));
}

/** Write a backup of the open store now (temp file, then renamed, so a half-written file never looks like a backup). */
export async function writeBackup(s: Store, dir = backupsDir(), now = new Date(), keep = KEEP): Promise<BackupInfo> {
  const data = gzipSync(JSON.stringify(await s.export()));
  mkdirSync(dir, { recursive: true });
  const file = backupName(now);
  const path = join(dir, file);
  writeFileSync(`${path}.tmp`, data);
  renameSync(`${path}.tmp`, path);
  pruneBackups(dir, keep);
  return { file, path, at: now, bytes: data.length };
}

/**
 * A backup when the newest one is older than `maxAgeMs` (default a day). Checked and written while the
 * database is held, so two server processes starting together make only one.
 */
export async function backupIfDue(
  use: UseStore,
  opts: { dir?: string; now?: () => Date; maxAgeMs?: number; keep?: number } = {},
): Promise<BackupInfo | null> {
  const dir = opts.dir ?? backupsDir();
  return use(async (s) => {
    const now = opts.now?.() ?? new Date();
    const newest = listBackups(dir)[0];
    if (newest && now.getTime() - newest.at.getTime() < (opts.maxAgeMs ?? DAY_MS)) return null;
    return writeBackup(s, dir, now, opts.keep);
  }, { read: true });
}

/** Put a backup back in place of the database folder `dbDir` (needs the database free: quit the Claude app). */
export async function restoreBackup(file: string, dbDir: string, now = new Date()): Promise<{ previous: string | null }> {
  const stamp = now.toISOString().slice(0, 19).replace(/:/g, '-');
  const bytes = readFileSync(file);
  return restoreStore(dbDir, /\.json(\.gz)?$/.test(file) ? JSON.parse((file.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8')) : new Uint8Array(bytes), stamp);
}

export const sizeText = (bytes: number) => (bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`);
