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

/** `botName`: the bot's username, a second way to know its own messages (ids differ per kind of login). */
export function toDm(m: ApiMessage, botIds: ReadonlySet<string>, botName: string | null = null): Dm {
  const senderId = String(m.from?.id ?? '');
  const base = { mid: String(m.id), senderId, username: m.from?.username ?? null, at: parseTime(m.created_time) };
  if (botIds.has(senderId) || (botName && base.username === botName)) return { ...base, kind: 'echo', links: [], note: null };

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

/** Row mid for the i-th link of a message (`<mid>`, `<mid>#1`, ...), so each is stored once. */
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

/** The line for people who want a bot of their own. Off while the repo is private: strangers would get a 404. */
const REPO_PUBLIC = false;
const REPO_LINE = 'Want your own? https://github.com/ThymoFieten/Clip2Trip';

/**
 * Sent once to someone not in users who writes to the bot (inside the reply window). `what`: what they can send.
 * The owner's name is only said when they chose that (CLIP2TRIP_OWNER_NAME): every stranger reads this.
 */
export function joinAsk(what: string, owner = process.env.CLIP2TRIP_OWNER_NAME?.trim().slice(0, 40), repo = REPO_PUBLIC): string {
  return [
    `Hi! 👋 I'm ${owner ? `${owner}'s` : 'a'} travel bot. Send me ${what} and I put its places on a map, ready for you to plan your next trip.`,
    `Know ${owner || 'the owner'}? Reply with your first name to join. Everyone who can open the map sees your name, reels and notes.`,
    ...(repo ? [REPO_LINE] : []),
  ].join('\n\n');
}

/** Sent once when that name comes in. No promise to tell them later: Instagram may not allow an answer by then. */
export const joinNamed = (name: string) => `Thanks ${name}! The owner still has to let you in. You can already send reels and TikToks.`;

/** Sent once after the owner's Accept (while the bot may still answer them). */
export const JOIN_WELCOME = "You're in! 🎉 Send me reels and TikToks, and add a note if you like. For posts, paste the link (Share → Copy link).";

/** Answers to the bot that are no names. */
const NOT_A_NAME =
  /^(ok|okay|oke|yes|yeah|yep|yup|no|nope|ja|nee|sure|cool|nice|great|wow|lol|haha\w*|thanks|thank you|thx|bedankt|please|stop|help|test)\b|^(who|what|why|how|where|when|wie|wat|waarom|hoe) /i;

/**
 * Pure: the name in a reply to joinAsk ("Finn", "I'm Finn!", "my name is Finn de Vries"), or null when
 * it doesn't look like a name (a question, "ok", a long sentence, a link). The owner can still change it in the map.
 */
export function nameFrom(text: string | null | undefined): string | null {
  let t = String(text ?? '').split('\n')[0]!.trim();
  t = t.replace(/^(hi|hey|hello|hoi|hallo)\b[,!.\s]*/i, '');
  t = t.replace(/^(i am|i'm|im|my name is|it's|its|this is|ik ben|ik heet)\s+/i, '');
  if (t.includes('?')) return null;
  t = t.replace(/[\s.!,;:)\-–—😀-🙏👋]+$/u, '').replace(/^[@\s]+/, '').trim();
  if (!t || /https?:|www\.|\d{3}/i.test(t) || NOT_A_NAME.test(t) || t.length > 40 || t.split(/\s+/).length > 4) return null;
  return t.charAt(0).toUpperCase() + t.slice(1);
}
