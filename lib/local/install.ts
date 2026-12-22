/**
 * Setup helpers: where the app keeps its files outside the repo, and getting yt-dlp without a package manager.
 * - appHome(): a per-user folder that cloud sync (OneDrive, Dropbox, iCloud, Google Drive) does not touch. A live
 *   PGlite folder in a synced folder gets half-written files uploaded and can come back corrupt.
 * - downloadYtdlp(): the official single-file build from yt-dlp's GitHub release, checked against that release's
 *   SHA2-256SUMS before it is kept. That build updates itself (`yt-dlp -U`): see ytdlp.ts maybeUpdateYtdlp.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { keepOldFolder } from './legacy.js';

/** The app's own folder: %LOCALAPPDATA%\Clip2Trip, ~/Library/Application Support/Clip2Trip, ~/.local/share/clip2trip
 *  (an install from before the rename keeps its old one). */
export function appHome(env = process.env, platform = process.platform, home = homedir()): string {
  const [base, name, old] =
    platform === 'win32' ? [env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Clip2Trip', 'ReelsBot']
    : platform === 'darwin' ? [join(home, 'Library', 'Application Support'), 'Clip2Trip', 'ReelsBot']
    : [env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'clip2trip', 'reelsbot'];
  return keepOldFolder(join(base!, name!), join(base!, old!));
}

/** True when the path is inside a folder a cloud-sync app keeps in step. */
export function inSyncedFolder(path: string): boolean {
  return /[\\/](onedrive(?: - [^\\/]+)?|dropbox|google drive|googledrive|icloud ?drive|mobile documents)([\\/]|$)/i.test(path);
}

/** The release file for this computer, or null when yt-dlp has no single-file build for it. */
export function ytdlpAsset(platform = process.platform, arch = process.arch): string | null {
  if (platform === 'win32') return arch === 'arm64' ? 'yt-dlp_arm64.exe' : arch === 'ia32' ? 'yt-dlp_x86.exe' : 'yt-dlp.exe';
  if (platform === 'darwin') return 'yt-dlp_macos';
  if (platform === 'linux') return arch === 'arm64' ? 'yt-dlp_linux_aarch64' : arch === 'x64' ? 'yt-dlp_linux' : null;
  return null;
}

/** The sha256 the release lists for one file (lines: `<hash>  <name>`). */
export function sumFor(sums: string, asset: string): string | null {
  for (const line of sums.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m && m[2]!.trim() === asset) return m[1]!.toLowerCase();
  }
  return null;
}

const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

/** Download yt-dlp into `dir`, verify it, return its absolute path. Throws with a plain reason. */
export async function downloadYtdlp(dir: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const asset = ytdlpAsset();
  if (!asset) throw new Error(`no ready-made yt-dlp for ${process.platform}/${process.arch}; install it with pip install yt-dlp`);
  const get = async (name: string) => {
    const r = await fetchImpl(RELEASE + name, { redirect: 'follow' });
    if (!r.ok) throw new Error(`download of ${name} failed: HTTP ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };
  const want = sumFor((await get('SHA2-256SUMS')).toString('utf8'), asset);
  if (!want) throw new Error(`the release lists no checksum for ${asset}`);
  const bin = await get(asset);
  const have = createHash('sha256').update(bin).digest('hex');
  if (have !== want) throw new Error(`checksum of ${asset} does not match the release; not kept`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  writeFileSync(`${path}.part`, bin);
  if (process.platform !== 'win32') chmodSync(`${path}.part`, 0o755);
  renameSync(`${path}.part`, path);
  return path;
}

/** Absolute path of a program on PATH (where / which), or null. */
export function onPath(name: string): string | null {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split(/\r?\n/).map((l) => l.trim()).find((l) => l && existsSync(l));
    return first ?? null;
  } catch {
    return null;
  }
}
