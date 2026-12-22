/**
 * TikTok photo posts (swipe pictures). yt-dlp does not know them: it refuses the `/photo/<id>` page, and on
 * `/video/<id>` it finds only the music. That same `/video/<id>` page does list every slide and the whole caption in
 * its page data, for anyone, without a login. Undocumented, so anything unexpected gives null and the caller goes on
 * with the cover image.
 */
import { fetchImageFrame } from '../media.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const TIMEOUT_MS = 20_000;

interface PhotoPost {
  caption: string | null;
  /** Per slide the addresses of the same picture, best first. */
  slides: string[][];
}

export function isTiktok(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === 'tiktok.com' || h.endsWith('.tiktok.com');
  } catch {
    return false;
  }
}

/** Pure: the `/video/<id>` page of a post (photo or video), or null for short links and other pages. */
export function postPage(url: string): string | null {
  if (!isTiktok(url)) return null;
  const m = /^\/(@[^/]*)\/(?:photo|video)\/(\d+)/.exec(new URL(url).pathname);
  return m ? `https://www.tiktok.com/${m[1]}/video/${m[2]}` : null;
}

const isCdn = (u: unknown): u is string => {
  try {
    const x = new URL(String(u));
    return x.protocol === 'https:' && /(^|\.)tiktokcdn(-[a-z]+)?\.com$/.test(x.hostname);
  } catch {
    return false;
  }
};

/** Pure: the slides and caption in a post's page, or null when it is not a photo post (or the page changed). */
export function parsePhotoPost(html: string): PhotoPost | null {
  const raw = /<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!raw) return null;
  try {
    const item = JSON.parse(raw)?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
    const images: any[] = Array.isArray(item?.imagePost?.images) ? item.imagePost.images : [];
    const slides = images.map((i) => (Array.isArray(i?.imageURL?.urlList) ? i.imageURL.urlList.filter(isCdn) : [])).filter((l) => l.length);
    if (!slides.length) return null;
    // The title ("8 things to do in Sanur") is not part of the caption.
    const parts = [item.imagePost.title, item.desc].map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean);
    return { caption: [...new Set(parts)].join('\n') || null, slides };
  } catch {
    return null;
  }
}

/** The photo post behind a TikTok link (short links are followed), or null when it is a video. */
export async function fetchPhotoPost(url: string, timeoutMs = TIMEOUT_MS): Promise<PhotoPost | null> {
  const get = async (u: string) => {
    const r = await fetch(u, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(Math.min(timeoutMs, TIMEOUT_MS)) });
    if (!r.ok) throw new Error(`TikTok page: HTTP ${r.status}`);
    return r;
  };
  let page = postPage(url);
  if (!page) {
    const r = await get(url);
    await r.body?.cancel().catch(() => {});
    page = postPage(r.url);
  }
  return page ? parsePhotoPost(await (await get(page)).text()) : null;
}

/** One slide as a frame: the first address that works. */
export async function slideFrame(urls: readonly string[]): Promise<string | null> {
  let error: unknown = null;
  for (const u of urls) {
    try {
      const f = await fetchImageFrame(u);
      if (f) return f;
    } catch (e) {
      error = e;
    }
  }
  if (error) throw error;
  return null;
}
