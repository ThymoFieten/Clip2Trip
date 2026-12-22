/**
 * yt-dlp (required dependency of the local app): reads a reel/post page from the user's own
 * home connection, anonymously. Gives the video file(s), the caption and, for carousels, the
 * image of every slide. Install: `winget install yt-dlp` / `brew install yt-dlp` / `pip install yt-dlp`.
 * YTDLP_PATH overrides the binary.
 */
import { spawn } from 'node:child_process';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { appHome } from './install.js';
import { ffmpegBin } from '../media.js';

/** YTDLP_PATH, else winget's link folder on Windows (a process started before the install has a stale PATH), else PATH. */
export function ytdlpBin(): string {
  const set = process.env.YTDLP_PATH?.trim();
  if (set) return set;
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const winget = join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe');
    if (existsSync(winget)) return winget;
  }
  return 'yt-dlp';
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], timeoutMs: number): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(ytdlpBin(), args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    child.stderr.setEncoding('utf8').on('data', (c: string) => {
      if (stderr.length < 32_000) stderr += c;
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error(`yt-dlp timed out after ${timeoutMs / 1000}s`));
      else resolve({ code, stdout, stderr });
    });
  });
}

/** The last meaningful stderr line, for error messages. */
function lastError(stderr: string): string {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return (lines.reverse().find((l) => /error/i.test(l)) ?? lines[0] ?? 'no output').slice(0, 300);
}

/** Installed version, or null when yt-dlp cannot be started. */
export async function ytdlpVersion(): Promise<string | null> {
  try {
    const r = await run(['--version'], 20_000);
    return r.code === 0 ? r.stdout.trim() : null;
  } catch {
    return null;
  }
}

const WEEK = 7 * 86_400_000;
/**
 * The copy `npm run setup` downloaded (in appHome()/bin) updates itself once a week; Instagram changes break old
 * versions. Package-manager installs (winget, brew, pip) are left to their manager. Never throws.
 */
export async function maybeUpdateYtdlp(now = Date.now()): Promise<'updated' | 'skipped' | 'failed'> {
  const bin = process.env.YTDLP_PATH?.trim();
  if (!bin || resolve(dirname(bin)) !== resolve(appHome(), 'bin') || !existsSync(bin)) return 'skipped';
  const stamp = join(dirname(bin), '.updated');
  try {
    if (existsSync(stamp) && now - statSync(stamp).mtimeMs < WEEK) return 'skipped';
    writeFileSync(stamp, new Date(now).toISOString()); // first, so two servers starting together run it once
    const r = await run(['-U'], 120_000);
    return r.code === 0 ? 'updated' : 'failed';
  } catch {
    return 'failed';
  }
}

interface YtItem {
  /** 1-based position (carousel slide), matches the downloaded file name. */
  index: number;
  video: boolean;
  /** Best still image of this item (a photo slide, or a video's cover). */
  imageUrl: string | null;
}

interface YtInfo {
  caption: string | null;
  items: YtItem[];
}

type Obj = Record<string, any>;

/** Pure: yt-dlp's -J output → caption + items. */
export function parseInfo(json: Obj): YtInfo {
  const entries: Obj[] = Array.isArray(json.entries) ? json.entries.filter(Boolean) : [json];
  const items = entries.map((e, i) => {
    const formats: Obj[] = Array.isArray(e.formats) ? e.formats : [];
    const video = formats.some((f) => f.vcodec && f.vcodec !== 'none') || (!!e.url && /\.mp4(\?|$)/.test(String(e.url)));
    const thumbs: Obj[] = Array.isArray(e.thumbnails) ? e.thumbnails : [];
    const best = [...thumbs].sort((a, b) => (Number(b.width) || 0) * (Number(b.height) || 0) - (Number(a.width) || 0) * (Number(a.height) || 0))[0];
    const imageUrl = (e.thumbnail ?? best?.url ?? null) as string | null;
    return { index: i + 1, video, imageUrl: imageUrl && /^https:\/\//.test(imageUrl) ? imageUrl : null };
  });
  const desc = [json.description, entries[0]?.description].find((d) => typeof d === 'string' && d.trim());
  return { caption: desc ? String(desc).trim() : null, items };
}

/** Metadata of a reel/post page (no download). Throws with yt-dlp's error line. */
export async function ytdlpInfo(pageUrl: string, timeoutMs = 90_000): Promise<YtInfo> {
  const r = await run(['-J', '--no-warnings', '--ignore-no-formats-error', pageUrl], Math.min(timeoutMs, 90_000));
  if (r.code !== 0 || !r.stdout.trim()) throw new Error(lastError(r.stderr));
  return parseInfo(JSON.parse(r.stdout));
}

const VIDEO_EXT = /\.(mp4|webm|mkv|mov|m4v)$/i;

/**
 * Download the video(s) of a page into `dir` as `<slide>.<ext>` (720p at most, 100 MB cap per
 * file). Photo slides are skipped. Returns slide index → file path.
 */
export async function ytdlpDownload(pageUrl: string, dir: string, timeoutMs = 240_000): Promise<Map<number, string>> {
  const r = await run(
    [
      '--no-warnings', '--no-progress', '--ignore-errors', '--ignore-no-formats-error',
      '-f', 'b[height<=720]/bv*[height<=720]+ba/b/bv*+ba',
      '--max-filesize', '100M',
      '--ffmpeg-location', ffmpegBin(),
      '-o', join(dir, '%(playlist_index|1)s.%(ext)s'),
      pageUrl,
    ],
    Math.min(timeoutMs, 240_000),
  );
  const files = new Map<number, string>();
  for (const name of await readdir(dir)) {
    const m = /^(\d+)\./.exec(name);
    if (m && VIDEO_EXT.test(name)) files.set(Number(m[1]), join(dir, name));
  }
  if (files.size === 0 && r.code !== 0) throw new Error(lastError(r.stderr));
  return files;
}
