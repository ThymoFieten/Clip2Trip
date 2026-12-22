/**
 * Find reel/post links in free text (a DM, a pasted line, a data export).
 * Pure: no I/O. Instagram is the main source; TikTok and YouTube Shorts work too because
 * yt-dlp can fetch them (without yt-dlp only Instagram gets a cover image).
 */

type LinkSource = 'instagram' | 'tiktok' | 'youtube';

export interface ReelLink {
  source: LinkSource;
  /** Canonical page URL, e.g. https://www.instagram.com/reel/ABC123/ */
  url: string;
  /** Stable id for dedupe, e.g. "instagram:ABC123" */
  key: string;
  /** 'reel' | 'post' (Instagram /p/, TikTok photo carousel), 'video' (TikTok), 'short' (YouTube) */
  kind: 'reel' | 'post' | 'video' | 'short';
}

const URL_RE = /https?:\/\/[^\s<>"'()\[\]{}]+/gi;

/** One link → canonical form, or null when it is not a supported reel/post page. */
export function parseReelLink(raw: string): ReelLink | null {
  let u: URL;
  try {
    u = new URL(raw.replace(/[.,;:!?]+$/, ''));
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
  const parts = u.pathname.split('/').filter(Boolean);

  if (host === 'instagram.com' || host === 'instagr.am') {
    // /reel/CODE, /reels/CODE, /p/CODE, /tv/CODE, also /<username>/reel/CODE (newer share links)
    const i = parts.findIndex((p) => /^(reels?|p|tv)$/.test(p));
    const code = i >= 0 ? parts[i + 1] : undefined;
    if (!code || !/^[A-Za-z0-9_-]{5,}$/.test(code)) return null;
    const post = parts[i] === 'p';
    return {
      source: 'instagram',
      url: `https://www.instagram.com/${post ? 'p' : 'reel'}/${code}/`,
      key: `instagram:${code}`,
      kind: post ? 'post' : 'reel',
    };
  }

  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    // https://www.tiktok.com/@user/video/123 (photo carousels: /@user/photo/123). Short links
    // (vm./vt.tiktok.com/XYZ, www.tiktok.com/t/XYZ: what "Copy link" gives) are kept as-is; yt-dlp follows them.
    const vi = parts.findIndex((p) => p === 'video' || p === 'photo');
    const id = vi >= 0 ? parts[vi + 1] : undefined;
    if (id && /^\d+$/.test(id)) {
      const user = parts[0]?.startsWith('@') ? parts[0] : '@_';
      const kind = parts[vi] === 'photo' ? 'photo' : 'video';
      return { source: 'tiktok', url: `https://www.tiktok.com/${user}/${kind}/${id}`, key: `tiktok:${id}`, kind: kind === 'photo' ? 'post' : 'video' };
    }
    if ((host === 'vm.tiktok.com' || host === 'vt.tiktok.com') && parts[0] && /^[A-Za-z0-9]+$/.test(parts[0])) {
      return { source: 'tiktok', url: `https://${host}/${parts[0]}/`, key: `tiktok:short:${parts[0]}`, kind: 'video' };
    }
    if (host === 'tiktok.com' && parts[0] === 't' && parts[1] && /^[A-Za-z0-9_-]+$/.test(parts[1])) {
      return { source: 'tiktok', url: `https://www.tiktok.com/t/${parts[1]}/`, key: `tiktok:short:${parts[1]}`, kind: 'video' };
    }
    return null;
  }

  if (host === 'youtube.com' || host === 'youtu.be') {
    const id = host === 'youtu.be' ? parts[0] : parts[0] === 'shorts' ? parts[1] : u.searchParams.get('v');
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    return { source: 'youtube', url: `https://www.youtube.com/shorts/${id}`, key: `youtube:${id}`, kind: 'short' };
  }

  return null;
}

interface SplitMessage {
  /** Supported links in order of appearance, without duplicates. */
  links: ReelLink[];
  /** The rest of the text with every URL removed (a note), or null when nothing is left. */
  note: string | null;
}

/**
 * Split a message into reel links and the note around them.
 * Instagram's share sheet sends just the link; people often type a note before or after it.
 * Unsupported URLs stay in the note (they may say something useful, like a Google Maps link).
 */
export function splitMessage(text: string): SplitMessage {
  const links: ReelLink[] = [];
  const seen = new Set<string>();
  const rest = text.replace(URL_RE, (m) => {
    const link = parseReelLink(m);
    if (!link) return m;
    if (!seen.has(link.key)) {
      seen.add(link.key);
      links.push(link);
    }
    return ' ';
  });
  const note = rest.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  return { links, note: note || null };
}
