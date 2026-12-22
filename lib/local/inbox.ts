/**
 * Pure (no I/O): what one fetched DM means. Shape the Conversations API returns:
 * a shared reel is `message: ""` + `shares.data[].link` (instagram.com/reel/<code>/), a text
 * note is `message`, and a shared photo/carousel POST comes back with nothing at all.
 */
import { parseReelLink, splitMessage, type ReelLink } from './links.js';

export interface ApiMessage {
  id: string;
  created_time?: string;
  from?: { id?: string; username?: string };
  message?: string;
  shares?: { data?: { link?: string }[] };
  is_unsupported?: boolean;
  [k: string]: unknown;
}

type DmKind =
  | 'echo' // sent by the bot itself
  | 'share' // one or more reel/post links (shared, or pasted as text)
  | 'note' // plain text
  | 'empty' // nothing readable: a shared post (or another unsupported share)
  | 'command'; // a bot command like Telegram's /start: a hello, never a note or a name

export interface Dm {
  mid: string;
  senderId: string;
  username: string | null;
  /** ms since epoch */
  at: number;
  kind: DmKind;
  links: ReelLink[];
  note: string | null;
}

/** "2026-12-07T07:39:17+0000" → ms (the API omits the colon in the offset). */
export function parseTime(t: string | undefined): number {
  if (!t) return NaN;
  return Date.parse(t.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
}

export function toDm(m: ApiMessage, botIds: ReadonlySet<string>): Dm {
  const senderId = String(m.from?.id ?? '');
  const base = { mid: String(m.id), senderId, username: m.from?.username ?? null, at: parseTime(m.created_time) };
  if (botIds.has(senderId)) return { ...base, kind: 'echo', links: [], note: null };

  const links: ReelLink[] = [];
  const seen = new Set<string>();
  const add = (l: ReelLink | null) => {
    if (l && !seen.has(l.key)) {
      seen.add(l.key);
      links.push(l);
    }
  };
  for (const s of m.shares?.data ?? []) if (s?.link) add(parseReelLink(s.link));
  const split = splitMessage(String(m.message ?? ''));
  split.links.forEach(add);

  if (links.length) return { ...base, kind: 'share', links, note: split.note };
  if (split.note) return { ...base, kind: 'note', links: [], note: split.note };
  return { ...base, kind: 'empty', links: [], note: null };
}

/** Row mid for the i-th link of a message (the webhook's convention: `<mid>`, `<mid>#1`, ...). */
export function linkMid(mid: string, i: number): string {
  return i === 0 ? mid : `${mid}#${i}`;
}

/** Instagram lets a business reply only within 24 h of the person's message; keep a margin. */
export const REPLY_WINDOW_MS = 23 * 3600 * 1000;

export function canReply(at: number, now: number, windowMs = REPLY_WINDOW_MS): boolean {
  const age = now - at; // a few minutes negative is clock skew
  return Number.isFinite(age) && age > -5 * 60 * 1000 && age < windowMs;
}

export const POST_REPLY =
  "I can't open shared posts 🙈 On the post, tap Share → Copy link, then paste the link here and I'll add it.";

/** Sent once to someone not in users who DMs the bot (inside the reply window). */
export const JOIN_ASK =
  "Hi! 👋 This account puts the reels you share on a trip map that a group of friends can see, with your first name. Reply with that name to join; the map's owner then lets you in.";

/**
 * Pure: the name in a reply to JOIN_ASK ("Finn", "I'm Finn!", "my name is Finn de Vries"), or null when
 * it doesn't look like a name (a long sentence, a link). The owner can still change it in the map.
 */
export function nameFrom(text: string | null | undefined): string | null {
  let t = String(text ?? '').split('\n')[0]!.trim();
  t = t.replace(/^(hi|hey|hello|hoi|hallo)\b[,!.\s]*/i, '');
  t = t.replace(/^(i am|i'm|im|my name is|it's|its|this is|ik ben|ik heet)\s+/i, '');
  t = t.replace(/[\s.!,;:)\-–—😀-🙏👋]+$/u, '').replace(/^[@\s]+/, '').trim();
  if (!t || /https?:|www\.|\d{3}/i.test(t) || t.length > 40 || t.split(/\s+/).length > 4) return null;
  return t.charAt(0).toUpperCase() + t.slice(1);
}
