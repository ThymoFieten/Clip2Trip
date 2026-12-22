/**
 * Media for one reel/post link, on the user's own computer:
 *   1. yt-dlp: every video's frames (1/s, max 90 in total), photo slides as one frame each,
 *      the caption, optional voiceover transcript (Groq).
 *   2. A TikTok in which yt-dlp finds no video: the slides of a photo post (tiktok.ts).
 *   3. If yt-dlp fails for this link: the public embed page's video (reels only).
 *   4. Then the cover image + caption from the page's preview tags.
 * Never stores the video; temp files are removed.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transcribe } from '../groq.js';
import {
  downloadVideo,
  extractAudio,
  extractFrames,
  fetchEmbedVideoUrl,
  fetchImageFrame,
  fetchPagePreview,
  MAX_FRAMES,
  removeFile,
  writeTempFile,
} from '../media.js';
import { fetchPhotoPost, isTiktok, slideFrame } from './tiktok.js';
import { ytdlpDownload, ytdlpInfo } from './ytdlp.js';
import { errMsg } from './util.js';

export interface Media {
  frames: string[];
  caption: string | null;
  transcript: string | null;
  via: 'yt-dlp' | 'photos' | 'embed' | 'cover' | 'none';
  /** Why earlier steps were skipped (logged, not an error). */
  warnings: string[];
}

const MAX_SLIDES = 20;

/** Pure: keep `n` items spread evenly over the list (first and last kept). */
export function spread<T>(list: readonly T[], n: number): T[] {
  if (list.length <= n) return [...list];
  if (n <= 1) return list.slice(0, n);
  return Array.from({ length: n }, (_, i) => list[Math.round((i * (list.length - 1)) / (n - 1))]!);
}

async function transcriptOf(videoPath: string, warnings: string[]): Promise<string | null> {
  if (!process.env.GROQ_API_KEY) return null;
  try {
    const audio = await extractAudio(videoPath);
    return audio ? await transcribe(audio, 'audio.mp3') : null;
  } catch (e) {
    warnings.push(`transcript: ${errMsg(e)}`);
    return null;
  }
}

/** ms left before `deadline` (at least 5 s), or the tools' own limits when there is none. */
const leftUntil = (deadline?: number) => (deadline ? Math.max(5_000, deadline - Date.now()) : Infinity);

async function viaYtdlp(pageUrl: string, warnings: string[], deadline?: number): Promise<(Media & { videos: number }) | null> {
  const info = await ytdlpInfo(pageUrl, leftUntil(deadline));
  const items = info.items.slice(0, MAX_SLIDES);
  const dir = await mkdtemp(join(tmpdir(), 'reel-'));
  try {
    const files = items.some((i) => i.video) ? await ytdlpDownload(pageUrl, dir, leftUntil(deadline)) : new Map<number, string>();
    const videoCount = items.filter((i) => files.has(i.index)).length;
    const photoCount = items.length - videoCount;
    // Each video gets an equal share of what is left after one frame per photo slide.
    const perVideo = videoCount ? Math.max(1, Math.floor((MAX_FRAMES - photoCount) / videoCount)) : 0;
    const frames: string[] = [];
    let transcript: string | null = null;
    for (const item of items) {
      const file = files.get(item.index);
      try {
        if (file) {
          frames.push(...spread(await extractFrames(file), perVideo));
          transcript ??= await transcriptOf(file, warnings);
        } else if (item.imageUrl) {
          const f = await fetchImageFrame(item.imageUrl);
          if (f) frames.push(f);
        }
      } catch (e) {
        warnings.push(`slide ${item.index}: ${errMsg(e)}`);
      }
    }
    return frames.length ? { frames: frames.slice(0, MAX_FRAMES), caption: info.caption, transcript, via: 'yt-dlp', warnings, videos: videoCount } : null;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** The slides of a TikTok photo post, or null when the link is something else. */
async function viaPhotos(pageUrl: string, warnings: string[], deadline?: number): Promise<Media | null> {
  const post = await fetchPhotoPost(pageUrl, leftUntil(deadline));
  if (!post) return null;
  const frames: string[] = [];
  for (const [i, urls] of post.slides.slice(0, MAX_SLIDES).entries()) {
    if (deadline && frames.length && Date.now() >= deadline) {
      warnings.push(`slides ${i + 1}-${post.slides.length}: out of time`);
      break;
    }
    try {
      const f = await slideFrame(urls);
      if (f) frames.push(f);
    } catch (e) {
      warnings.push(`slide ${i + 1}: ${errMsg(e)}`);
    }
  }
  return frames.length ? { frames, caption: post.caption, transcript: null, via: 'photos', warnings } : null;
}

/** `deadline` (ms since epoch): yt-dlp is stopped by then, so one slow page cannot hold up a whole pull. */
export async function fetchMedia(pageUrl: string, opts: { deadline?: number } = {}): Promise<Media> {
  const warnings: string[] = [];
  let still: Media | null = null; // only the cover of a TikTok without a video: perhaps a photo post
  try {
    const m = await viaYtdlp(pageUrl, warnings, opts.deadline);
    if (m) {
      const { videos, ...media } = m;
      if (videos || !isTiktok(pageUrl)) return media;
      still = media;
    } else warnings.push('yt-dlp: no frames');
  } catch (e) {
    warnings.push(`yt-dlp: ${errMsg(e)}`);
  }

  if (isTiktok(pageUrl)) {
    try {
      const m = await viaPhotos(pageUrl, [], opts.deadline);
      if (m) return m; // without yt-dlp's "Unsupported URL", which is normal here
    } catch (e) {
      warnings.push(`photo post: ${errMsg(e)}`);
    }
    if (still) return { ...still, via: 'cover' };
  }

  let caption: string | null = null;
  let cover: string | null = null;
  try {
    ({ frame: cover, caption } = await fetchPagePreview(pageUrl));
  } catch (e) {
    warnings.push(`preview: ${errMsg(e)}`);
  }

  try {
    const videoUrl = await fetchEmbedVideoUrl(pageUrl);
    if (videoUrl) {
      const path = await writeTempFile(await downloadVideo(videoUrl));
      try {
        const frames = await extractFrames(path);
        if (frames.length) return { frames, caption, transcript: await transcriptOf(path, warnings), via: 'embed', warnings };
      } finally {
        await removeFile(path);
      }
    }
  } catch (e) {
    warnings.push(`embed: ${errMsg(e)}`);
  }

  return { frames: cover ? [cover] : [], caption, transcript: null, via: cover ? 'cover' : 'none', warnings };
}
