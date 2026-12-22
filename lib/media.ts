import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';

const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const FFMPEG_TIMEOUT_MS = 30_000;
const FRAME_WIDTH = 480;
/** mjpeg -q:v scale is 2 (best) .. 31 (worst); ~5 is roughly JPEG quality 70. */
const JPEG_QV = '5';
/** One frame per second catches short on-screen text; longer videos are spread over MAX_FRAMES. */
const FRAMES_PER_SEC = 1;
export const MAX_FRAMES = 90;
const EXTRACT_TIMEOUT_MS = 120_000;
// ffmpeg-static is CJS (`module.exports = path`); its .d.ts uses `export default`, which
// NodeNext types as the namespace. At runtime the ESM default import is the path string.
const ffmpegPath = ffmpegStatic as unknown as string | null;

export function ffmpegBin(): string {
  const bin = process.env.FFMPEG_PATH || ffmpegPath;
  if (!bin) throw new Error('ffmpeg binary not available for this platform');
  return bin;
}

/** Download the (temporary) CDN video into memory, with timeout and size cap. */
export async function downloadVideo(url: string): Promise<Buffer> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length'));
  if (Number.isFinite(len) && len > MAX_VIDEO_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`video too large: ${len} bytes`);
  }
  if (!res.body) throw new Error('download failed: empty body');
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_VIDEO_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error(`video too large: >${MAX_VIDEO_BYTES} bytes`);
    }
    chunks.push(value);
  }
  if (total === 0) throw new Error('download failed: 0 bytes');
  return Buffer.concat(chunks, total);
}

const PAGE_TIMEOUT_MS = 20_000;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
// Instagram only serves og:image to anonymous requests that look like a link-preview crawler.
const PREVIEW_UA = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';

/** True for an instagram.com post/reel page (what DMs actually carry), not a video file. */
export function isInstagramPage(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)instagram\.com$/.test(u.hostname) && /^\/(reels?|p|tv)\//.test(u.pathname);
  } catch {
    return false;
  }
}

/** The og:image URL from a page's HTML, entity-decoded, or null. */
export function parseOgImage(html: string): string | null {
  const tag = html.match(/<meta[^>]+property=["']og:image["'][^>]*>/i)?.[0];
  const content = tag?.match(/content=["']([^"']+)["']/i)?.[1];
  if (!content) return null;
  const url = content.replace(/&amp;/g, '&').replace(/&#x2F;/gi, '/');
  return /^https:\/\//.test(url) ? url : null;
}

// The embed page is what websites load to show a reel. A bare "Mozilla/5.0" gets the light page
// that carries video_url; a full desktop-Chrome UA gets a script app without it (tested 2026-10-08).
const EMBED_UA = 'Mozilla/5.0';

/** The public embed page for an instagram.com post/reel page, or null for other URLs. */
export function embedUrl(pageUrl: string): string | null {
  if (!isInstagramPage(pageUrl)) return null;
  const m = /^\/(reels?|p|tv)\/([A-Za-z0-9_-]+)/.exec(new URL(pageUrl).pathname);
  if (!m) return null;
  return `https://www.instagram.com/${m[1] === 'reels' ? 'reel' : m[1]}/${m[2]}/embed/captioned/`;
}

/**
 * The reel's video file from its embed page, or null. The page carries `video_url` inside a
 * JSON string that is itself escaped in a script (`\"video_url\":\"https:\\\/\\\/…\"`).
 * Undocumented and only there for some reels (not for others, reason unknown), so null is normal.
 */
export function parseEmbedVideoUrl(html: string): string | null {
  const m = /video_url\\*"\s*:\s*\\*"(https:[^"]*?)\\*"/.exec(html);
  if (!m) return null;
  const url = m[1]!.replace(/\\+\//g, '/').replace(/\\+u([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/&amp;/g, '&');
  try {
    const u = new URL(url);
    const cdn = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(u.hostname);
    return u.protocol === 'https:' && cdn && !/[\s\\"'<>]/.test(url) ? url : null;
  } catch {
    return null;
  }
}

/** The reel's video URL via its public embed page (no login), or null when the page has none. */
export async function fetchEmbedVideoUrl(pageUrl: string): Promise<string | null> {
  const url = embedUrl(pageUrl);
  if (!url) return null;
  const page = await fetch(url, {
    headers: { 'user-agent': EMBED_UA },
    signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    redirect: 'follow',
  });
  if (!page.ok) throw new Error(`embed page fetch failed: HTTP ${page.status}`);
  return parseEmbedVideoUrl(await page.text());
}

/**
 * The caption from a page's og:description / og:title, which Instagram writes as
 * `12 likes, 3 comments - user on May 1, 2026: "caption".` (entities decoded), or null.
 */
export function parseOgCaption(html: string): string | null {
  for (const prop of ['og:description', 'og:title']) {
    const tag = html.match(new RegExp(`<meta[^>]+property=["']${prop}["'][^>]*>`, 'i'))?.[0];
    const raw = tag?.match(/content="([^"]*)"/i)?.[1] ?? tag?.match(/content='([^']*)'/i)?.[1];
    if (!raw) continue;
    const text = raw
      .replace(/&quot;/g, '"').replace(/&#039;|&#x27;/gi, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
      .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&amp;/g, '&');
    const quoted = /:\s*["“]([\s\S]*)["”]\.?\s*$/.exec(text)?.[1];
    const caption = (quoted ?? text).trim();
    if (caption) return caption;
  }
  return null;
}

/** The page's preview image (as a frame) and caption, via the link-preview crawler UA. */
export async function fetchPagePreview(pageUrl: string): Promise<{ frame: string | null; caption: string | null }> {
  const page = await fetch(pageUrl, {
    headers: { 'user-agent': PREVIEW_UA },
    signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    redirect: 'follow',
  });
  if (!page.ok) throw new Error(`page fetch failed: HTTP ${page.status}`);
  const html = await page.text();
  const imageUrl = parseOgImage(html);
  return { frame: imageUrl ? await fetchImageFrame(imageUrl) : null, caption: parseOgCaption(html) };
}

/** Download an image and turn it into one 480px-wide base64 JPEG frame. */
export async function fetchImageFrame(imageUrl: string): Promise<string | null> {
  const img = await fetch(imageUrl, { signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
  if (!img.ok) throw new Error(`image fetch failed: HTTP ${img.status}`);
  const buf = Buffer.from(await img.arrayBuffer());
  if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) throw new Error(`image size ${buf.length} bytes`);
  return imageToFrame(buf);
}

/** Any image (jpg/webp/png/heic that ffmpeg reads) → one 480px-wide base64 JPEG, or null. */
async function imageToFrame(buf: Buffer): Promise<string | null> {
  const path = await writeTempFile(buf, '.jpg');
  try {
    const { stdout } = await runFfmpeg([
      '-i', path, '-frames:v', '1', '-vf', `scale=${FRAME_WIDTH}:-2`, '-q:v', JPEG_QV, '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1',
    ]);
    return stdout.length > 3 && stdout[0] === 0xff && stdout[1] === 0xd8 ? stdout.toString('base64') : null;
  } finally {
    await removeFile(path);
  }
}

/** Write a buffer to a unique file in os.tmpdir(); returns its path. Caller removes it. */
export async function writeTempFile(data: Buffer, ext = '.mp4'): Promise<string> {
  const path = join(tmpdir(), `reel-${randomUUID()}${ext}`);
  await writeFile(path, data);
  return path;
}

export async function removeFile(path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => {});
}

interface RunResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
}

/** Spawn ffmpeg, collect stdout (binary) and stderr (text), kill on timeout. */
export function runFfmpeg(args: string[], timeoutMs = FFMPEG_TIMEOUT_MS): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBin(), ['-hide_banner', '-nostdin', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => {
      if (err.length < 64_000) err += c.toString();
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`ffmpeg timed out after ${timeoutMs}ms`));
      resolve({ code, stdout: Buffer.concat(out), stderr: err });
    });
  });
}

interface ProbeInfo {
  durationSec: number | null;
  hasAudio: boolean;
  hasVideo: boolean;
}

/** Probe with `ffmpeg -i` (ffprobe is not bundled): parse Duration and stream types from stderr. */
export async function probe(videoPath: string): Promise<ProbeInfo> {
  const { stderr } = await runFfmpeg(['-i', videoPath]);
  const m = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  const durationSec = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
  return {
    durationSec: durationSec && durationSec > 0 ? durationSec : null,
    hasAudio: /Stream #\d+:\d+.*: Audio:/.test(stderr),
    hasVideo: /Stream #\d+:\d+.*: Video:/.test(stderr),
  };
}

/** Split concatenated JPEGs (ffmpeg image2pipe output) at their SOI/EOI markers. */
export function splitJpegs(buf: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let i = 0;
  while (i < buf.length - 1) {
    if (buf[i] !== 0xff || buf[i + 1] !== 0xd8) { i++; continue; }
    // Entropy-coded data byte-stuffs 0xFF, so FFD9 only occurs as the end marker.
    let j = i + 2;
    while (j < buf.length - 1 && !(buf[j] === 0xff && buf[j + 1] === 0xd9)) j++;
    if (j >= buf.length - 1) break;
    out.push(buf.subarray(i, j + 2));
    i = j + 2;
  }
  return out;
}

/** 1 frame per second (at most MAX_FRAMES, evenly spread), 480px wide, as base64 JPEG. One ffmpeg pass. */
export async function extractFrames(videoPath: string): Promise<string[]> {
  const { durationSec } = await probe(videoPath);
  const rate = durationSec && durationSec > MAX_FRAMES / FRAMES_PER_SEC ? MAX_FRAMES / durationSec : FRAMES_PER_SEC;
  const { code, stdout, stderr } = await runFfmpeg(
    [
      '-i', videoPath,
      // mpdecimate (its default limits): a frame much like the one before is left out (a still shot, a talking head), so
      // the frames left show something new; new text over the same shot changes enough blocks to stay.
      '-vf', `fps=${rate.toFixed(4)},mpdecimate=hi=${64 * 12}:lo=${64 * 5}:frac=0.33,scale=${FRAME_WIDTH}:-2`,
      '-fps_mode', 'vfr',
      '-frames:v', String(MAX_FRAMES),
      '-q:v', JPEG_QV,
      '-f', 'image2pipe',
      '-c:v', 'mjpeg',
      'pipe:1',
    ],
    EXTRACT_TIMEOUT_MS,
  );
  const frames = splitJpegs(stdout);
  if (frames.length === 0 && code !== 0) throw new Error(`frame extract failed (code ${code}): ${stderr.slice(-300)}`);
  return frames.map((f) => f.toString('base64'));
}

/** Mono 16 kHz 32 kbps mp3 of the audio track, or null when there is no audio stream. */
export async function extractAudio(videoPath: string): Promise<Buffer | null> {
  const { hasAudio } = await probe(videoPath);
  if (!hasAudio) return null;
  const { code, stdout, stderr } = await runFfmpeg(
    ['-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', '-f', 'mp3', 'pipe:1'],
    60_000,
  );
  if (code !== 0 || stdout.length === 0) {
    throw new Error(`audio extract failed (code ${code}): ${stderr.slice(-300)}`);
  }
  return stdout;
}
