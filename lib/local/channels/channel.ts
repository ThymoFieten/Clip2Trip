/**
 * A channel = one way people talk to the bot (Instagram, Telegram). A channel module only knows its own API: fetch
 * new messages, say who sent them, send a text. What a message means for the map is the same for all and lives here:
 *   - only people in `users` are stored; anyone else becomes a join request: the bot asks their name once, the map
 *     lets them in
 *   - the bot's own messages are skipped; dedupe on the message id (`mid`)
 *   - a text note joins the same person's reel within 3 min (either order), else stays a note
 *   - a message with nothing readable is stored as `unsupported`, and the bot asks for the link
 * Sender ids and mids are unique over all channels: Instagram's are plain (as they always were), every other
 * channel's start with its id ("telegram:123"), so people are never matched across channels by accident.
 *   - someone new hears back three times at most: who the bot is (and "what's your name?"), "got your name", "you're in"
 * To add a channel: one module that exports a ChannelDef, and its line in index.ts.
 */
import { joinNotes, NOTE_WINDOW_MS, pickNotesForReel, pickReelForNote } from '../../notes.js';
import { canReply, linkMid, nameFrom, type Dm } from '../inbox.js';
import type { SetupIo } from '../prompt.js';
import { useOf, type LocalReel, type LocalUser, type Store, type UseStore } from '../store.js';
import { errMsg } from '../util.js';

export type Log = (line: string) => void;

/** One fetched message; `dm()` reads it (a message that cannot be read fails on its own, not the whole batch). */
export interface Incoming {
  id: string;
  raw: unknown;
  dm(): Dm;
}

/**
 * What happened to a message: stored now, already stored, nothing to store (an echo, a command, an ignored person),
 * from someone not in users (`named`: it was their answer to the name question), or failed.
 */
type Outcome = 'stored' | 'known' | 'skipped' | 'ignored' | 'unknown' | 'named' | 'failed';

export interface Batch {
  items: Incoming[];
  /** Chats read for it (Instagram). */
  chats?: number;
  /** In the same database burst as the storing: remember how far this channel was read. Outcomes match `items`. */
  settle(store: Store, outcomes: Outcome[]): Promise<{ gaps?: string[]; notices?: string[] } | void>;
}

export interface Channel {
  id: string;
  /** The bot may answer a message this old. */
  replyWindowMs: number;
  texts: {
    /** Asks an unknown sender for their name. */
    join: string;
    /** Their name came in; now they wait for the owner. */
    named(name: string): string;
    /** The owner let them in: how to send things. */
    welcome: string;
    /** Asks for the link of something the bot cannot read. */
    needLink: string;
    /** Why such a message is in the map's inbox. */
    unreadable: string;
  };
  /**
   * New messages, batch by batch, oldest first. A batch is stored before the next one is asked for, so a channel can
   * tell its server "received" then. The database is only used through `use`, never held during a web call.
   */
  fetch(ctx: { use: UseStore; now: () => number; log: Log }): AsyncIterable<Batch>;
  send(senderId: string, text: string): Promise<void>;
  /** Only one Clip2Trip process may read this channel at a time. */
  exclusive?: boolean;
}

export interface ChannelDef {
  id: string;
  label: string;
  /** One line for the choice in setup. */
  about: string;
  owns(senderId: string): boolean;
  /** A link that opens a chat with the bot, for the map's invite. */
  chatLink(username: string): string;
  /** Its login is in the environment. */
  ready(env: NodeJS.ProcessEnv): boolean;
  /** "Pinned N places" goes out for messages at most this old. */
  pinnedWindowMs: number;
  open(log: Log): Promise<Channel>;
  /** A clearer error for the owner. */
  explain?(e: unknown): unknown;
  /** Read it every so often while the app is open, not only on Update (messages or the right to answer them run out). */
  background?: boolean;
  setup?(io: SetupIo): Promise<boolean>;
  /** Setup: connect the owner's own account on this channel to their list. */
  linkOwner?(io: SetupIo, store: Store): Promise<void>;
}

export interface PollResult {
  conversationsRead: number;
  reels: number;
  notes: number;
  posts: number;
  /** Shared posts the bot asked for the link (the others were too old, or the send failed: the map's inbox lists them). */
  postReplies: number;
  replies: number;
  /** Replies that were due but not sent because replies were off. */
  wouldReply: number;
  /** Senders not in `users` who want to join (not the ignored ones): id, username, the name they gave. */
  unknown: { id: string; username: string | null; name: string | null }[];
  /** Join requests seen for the first time in this pull. */
  newRequests: number;
  /**
   * Chats with more new messages than could be read: older ones may be lost. Sender names (or ids), for a warning.
   */
  gaps: string[];
  /** Things to tell the owner in plain words (e.g. Telegram messages that may be lost). */
  notices: string[];
}

export const COUNTS = ['conversationsRead', 'reels', 'notes', 'posts', 'postReplies', 'replies', 'wouldReply', 'newRequests'] as const;

export const emptyPoll = (): PollResult => ({
  conversationsRead: 0, reels: 0, notes: 0, posts: 0, postReplies: 0, replies: 0, wouldReply: 0, unknown: [], newRequests: 0, gaps: [], notices: [],
});

export function mergePolls(a: PollResult, b: PollResult): PollResult {
  const out = emptyPoll();
  for (const k of COUNTS) out[k] = a[k] + b[k];
  out.unknown = [...a.unknown.filter((u) => !b.unknown.some((x) => x.id === u.id)), ...b.unknown];
  out.gaps = [...new Set([...a.gaps, ...b.gaps])];
  out.notices = [...new Set([...a.notices, ...b.notices])];
  return out;
}

/** kv: the bot's username on a channel. */
export const botNameKey = (channelId: string) => `bot_name:${channelId}`;
/** kv: when someone who isn't in yet last wrote; `accept_join` (map-api.ts) turns it into WELCOME. */
export const JOIN_LAST = 'join_last:';
/** kv: let in, not greeted yet; the value is when they last wrote. */
export const WELCOME = 'welcome:';
/** kv: the message that gave someone's name. Instagram chats are read again after Accept, and it is no note. */
const NAME_MID = 'name_mid:';
const channelOf = (senderId: string) => (senderId.includes(':') ? senderId.split(':')[0] : 'instagram');

const iso = (ms: number) => new Date(ms).toISOString();
const msOf = (r: LocalReel) => Date.parse(r.received_at);

/** A process that stopped halfway frees its turn after this long. */
const LEASE_MS = 2 * 60_000;

/**
 * One poll of one channel. The database is used in short bursts, never during a web call (another clip2trip process
 * may need it): per batch fetch → store it all; then send the replies → record what was sent.
 */
export async function runChannel(
  channel: Channel,
  db: Store | UseStore,
  opts: {
    now?: () => number;
    log?: Log;
    /** false: never send, only count (dry run) */
    replies?: boolean;
    /** Exclusive channel busy in another process: wait this long for it, then leave it to that process. */
    waitMs?: number;
  } = {},
): Promise<PollResult> {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? ((l) => console.error(l));
  const use = useOf(db);
  const res = emptyPoll();

  let lease: string | null = null;
  if (channel.exclusive) {
    lease = await takeLease(opts.waitMs ?? 15_000);
    if (!lease) return res; // the other process is storing the same messages right now
  }
  const outbox: { to: string; text: string; who: string; done: (s: Store) => Promise<unknown> }[] = [];
  const asking = new Set<string>(); // senders already asked for their name in this poll
  try {
    await greet();
    try {
      for await (const b of channel.fetch({ use, now, log })) {
        res.conversationsRead += b.chats ?? 0;
        await use(async (store) => {
          const outcomes: Outcome[] = [];
          for (const m of b.items) {
            try {
              outcomes.push(await handle(store, m.dm(), m.raw));
            } catch (e) {
              outcomes.push('failed');
              log(`[dm] message ${m.id.slice(-8)} failed: ${errMsg(e)}`);
            }
          }
          const r = await b.settle(store, outcomes);
          res.gaps.push(...(r?.gaps ?? []));
          res.notices.push(...(r?.notices ?? []));
        });
      }
    } finally {
      // Also when a later batch failed: what was stored before it is answered now or never.
      const sent: typeof outbox = [];
      for (const o of outbox) {
        try {
          await channel.send(o.to, o.text);
          sent.push(o);
          res.replies++;
          if (o.text === channel.texts.needLink) res.postReplies++;
        } catch (e) {
          log(`[dm] reply to ${o.who} failed: ${errMsg(e)}`);
        }
      }
      if (sent.length) await use(async (s) => { for (const o of sent) await o.done(s); });
    }
  } finally {
    if (lease) await use((s) => s.freeLease(`lease:${channel.id}`, lease!)).catch(() => {});
  }
  return res;

  async function takeLease(waitMs: number): Promise<string | null> {
    const until = Date.now() + waitMs;
    for (;;) {
      const got = await use((s) => s.takeLease(`lease:${channel.id}`, LEASE_MS));
      if (got || Date.now() >= until) return got;
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  /** "You're in" for everyone the owner accepted since the last poll. Too late to answer: not sent at all. */
  async function greet(): Promise<void> {
    const due = (await use((s) => s.listKv(WELCOME))).map((r) => ({ k: r.k, to: r.k.slice(WELCOME.length), at: Date.parse(r.v) })).filter((r) => channelOf(r.to) === channel.id);
    for (const { k, to, at } of due) {
      if (!canReply(at, now(), channel.replyWindowMs)) await use((s) => s.deleteKv(k));
      else if (opts.replies === false) res.wouldReply++;
      else outbox.push({ to, text: channel.texts.welcome, who: `${to.slice(-6)} (let in)`, done: (s) => s.deleteKv(k) });
    }
  }

  /** Store one message (see Outcome). */
  async function handle(store: Store, dm: Dm, raw: unknown): Promise<Outcome> {
    if (dm.kind === 'echo') return 'skipped';
    if (await store.getReelByMid(dm.kind === 'share' ? linkMid(dm.mid, 0) : dm.mid)) return 'known';
    const user = await store.userForSender(dm.senderId, dm.username);
    const at = Number.isFinite(dm.at) ? dm.at : now();
    if (!user) return joinRequest(store, dm, at);
    if (dm.kind === 'command') return 'skipped';
    // Only when they are on the map under that name: "Wanaka!" can look like a name too, and then it stays a note.
    const first = (n: string | null) => n?.trim().toLowerCase().split(/\s+/)[0];
    if (dm.kind === 'note' && first(nameFrom(dm.note)) === first(user.name) && (await store.getKv(NAME_MID + dm.senderId)) === dm.mid) return 'skipped';
    const base = { user_id: user.id, sender_id: dm.senderId, sender_name: user.name, received_at: iso(at), raw };

    if (dm.kind === 'share') {
      for (const [i, link] of dm.links.entries()) {
        const row = await store.insertReel({
          ...base,
          mid: linkMid(dm.mid, i),
          // kind is about the shape (video or photo post); the platform (instagram/tiktok/youtube) is `source`.
          kind: link.kind === 'post' ? 'ig_post' : 'ig_reel',
          source: link.source,
          permalink: link.url,
          note: i === 0 ? dm.note : null,
          status: 'processing',
        });
        if (!row) continue;
        res.reels++;
        await mergeEarlierNotes(store, row, user, at);
      }
      return 'stored';
    }

    if (dm.kind === 'note') {
      const row = await store.insertReel({ ...base, mid: dm.mid, kind: 'note', status: 'new', note: dm.note });
      if (!row) return 'known';
      res.notes++;
      const reels = (await store.userReelsBetween(user.id, iso(at - NOTE_WINDOW_MS), iso(at + NOTE_WINDOW_MS))).filter(
        (r) => r.status !== 'skipped',
      );
      const target = pickReelForNote({ senderId: user.id, at }, reels.map((r) => ({ ...r, senderId: r.user_id, at: msOf(r) })));
      if (target) {
        const fresh = (await store.getReel(target.id)) ?? target;
        await store.updateReel(target.id, { note: joinNotes(fresh.note, dm.note) });
        await store.updateReel(row.id, { status: 'skipped' });
      }
      return 'stored';
    }

    // empty: nothing readable (on Instagram a shared post: the API gives nothing for those). Keep a row so we reply only once.
    const row = await store.insertReel({
      ...base,
      mid: dm.mid,
      kind: 'unsupported',
      status: 'unsupported',
      error: channel.texts.unreadable,
    });
    if (!row) return 'known';
    res.posts++;
    if (!canReply(at, now(), channel.replyWindowMs)) return 'stored';
    if (opts.replies === false) {
      res.wouldReply++;
      return 'stored';
    }
    outbox.push({ to: dm.senderId, text: channel.texts.needLink, who: user.name, done: (s) => s.setKv(`replied:${dm.mid}`, iso(now())) });
    return 'stored';
  }

  /**
   * Someone not in users: keep a join request. The bot asks their name once (only inside the reply
   * window); a text they send after that is the name. An ignored person's chat counts as handled.
   */
  async function joinRequest(store: Store, dm: Dm, at: number): Promise<Outcome> {
    let named = false;
    let req = await store.joinRequest(dm.senderId);
    if (!req) {
      req = await store.saveJoinRequest(dm.senderId, { username: dm.username, first_at: iso(at) });
      res.newRequests++;
    }
    if (req.status === 'ignored') return 'ignored';
    const last = Date.parse((await store.getKv(JOIN_LAST + dm.senderId)) ?? '');
    if (!(last >= at)) await store.setKv(JOIN_LAST + dm.senderId, iso(at));
    if (dm.username && dm.username !== req.username) req = await store.saveJoinRequest(dm.senderId, { username: dm.username });
    if (!req.name && req.asked_at && dm.kind === 'note' && at > Date.parse(req.asked_at)) {
      const name = nameFrom(dm.note);
      if (name) {
        req = await store.saveJoinRequest(dm.senderId, { name });
        await store.setKv(NAME_MID + dm.senderId, dm.mid);
        named = true;
        if (!canReply(at, now(), channel.replyWindowMs)) { /* too late to answer */ }
        else if (opts.replies === false) res.wouldReply++;
        else outbox.push({ to: dm.senderId, text: channel.texts.named(name), who: `@${dm.username ?? dm.senderId} (got their name)`, done: async () => {} });
      }
    }
    if (!req.asked_at && canReply(at, now(), channel.replyWindowMs)) {
      if (opts.replies === false) res.wouldReply++;
      else if (!asking.has(dm.senderId)) {
        asking.add(dm.senderId);
        outbox.push({
          to: dm.senderId, text: channel.texts.join, who: `@${dm.username ?? dm.senderId} (asking their name)`,
          done: (s) => s.saveJoinRequest(dm.senderId, { asked_at: iso(now()) }),
        });
      }
    }
    const u = res.unknown.find((x) => x.id === dm.senderId);
    if (u) u.name = req.name;
    else res.unknown.push({ id: dm.senderId, username: req.username, name: req.name });
    return named ? 'named' : 'unknown';
  }

  /** Standalone notes the same person sent just before this reel join it (earlier notes first). */
  async function mergeEarlierNotes(store: Store, row: LocalReel, user: LocalUser, at: number): Promise<void> {
    const notes = pickNotesForReel(
      { senderId: user.id, at },
      (await store.userNotesBetween(user.id, iso(at - NOTE_WINDOW_MS), iso(at))).map((n) => ({ ...n, senderId: n.user_id, at: msOf(n) })),
    );
    if (notes.length === 0) return;
    await store.updateReel(row.id, { note: joinNotes(...notes.map((n) => n.note), row.note) });
    for (const n of notes) await store.updateReel(n.id, { status: 'skipped' });
  }
}
