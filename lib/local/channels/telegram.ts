/**
 * Telegram, through the official Bot API (core.telegram.org/bots/api) with getUpdates, so no public address is needed.
 * A bot is free, needs no review and no Meta account: @BotFather gives a token, and that is all.
 *
 * Two ways it differs from Instagram:
 *   - Telegram keeps messages the bot has not fetched for 24 HOURS at most, and a bot cannot read a chat's history. So
 *     this channel is also read in the background while the app is open (index.ts), and after a longer pause the owner
 *     is told that messages may be missing.
 *   - A message is handed out once. What people write before they are let in is therefore held here (held_messages)
 *     until Accept or Ignore.
 *
 * No update offset is saved between polls: after a quiet week Telegram numbers updates from a random point, so a saved
 * offset could skip new messages. Every poll starts at the earliest message not confirmed yet, and a batch is confirmed
 * only after it is stored; a crash in between means the same messages again, which the mid dedupe drops.
 */
import { randomBytes } from 'node:crypto';
import { joinAsk, joinNamed, type Dm } from '../inbox.js';
import { parseReelLink, splitMessage } from '../links.js';
import type { Store } from '../store.js';
import { botNameKey, type Batch, type Channel, type ChannelDef, type Incoming } from './channel.js';
import type { SetupIo } from '../prompt.js';
import { errMsg, type FetchLike } from '../util.js';

const TELEGRAM_API = 'https://api.telegram.org';
/** Telegram drops messages nobody fetched after this long. */
const TELEGRAM_KEEPS_MS = 24 * 3600_000;
const PREFIX = 'telegram:';
/** Telegram has no reply window; a week keeps the bot from answering very old messages. */
const WEEK_MS = 7 * 24 * 3600_000;
/** Batches of 100 per poll at most. */
const MAX_BATCHES = 50;

interface TgEntity {
  type: string;
  offset: number;
  length: number;
  url?: string;
}
export interface TgMessage {
  message_id: number;
  date: number;
  chat: { id: number; type: string };
  from?: { id: number; is_bot?: boolean; username?: string; first_name?: string };
  text?: string;
  caption?: string;
  entities?: TgEntity[];
  caption_entities?: TgEntity[];
  media_group_id?: string;
  [k: string]: unknown;
}
export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
}

/** What @BotFather gives: "<bot id>:<secret>". */
const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;

export class TelegramError extends Error {
  constructor(
    message: string,
    /** Telegram's error_code; 0 when no answer came. */
    readonly code: number,
    /** Trying again cannot work (the person blocked the bot). */
    readonly permanent = false,
  ) {
    super(message);
  }
}

/**
 * Small Bot API client. Telegram puts the token in the address, so nothing from fetch's own errors is passed on
 * (they can quote the address), and the token is taken out of Telegram's own texts too.
 */
export class TelegramClient {
  readonly botId: string;
  private readonly token: string;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<unknown>;

  constructor(token: string, opts: { fetchImpl?: FetchLike; sleep?: (ms: number) => Promise<unknown> } = {}) {
    if (!TOKEN_RE.test(token)) throw new TelegramError('That does not look like a Telegram bot token. Copy it again from @BotFather and run `npm run setup`.', 0);
    this.token = token;
    this.botId = token.split(':')[0]!;
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    for (let tries = 0; ; tries++) {
      let status = 0;
      let body: any = null;
      try {
        const res = await this.fetchImpl(`${TELEGRAM_API}/bot${this.token}/${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(params),
          signal: AbortSignal.timeout(20_000),
        });
        status = res.status;
        body = await res.json().catch(() => null);
      } catch (e: any) {
        const code = String(e?.cause?.code ?? e?.name ?? '');
        throw new TelegramError(`Telegram could not be reached${/^\w{1,40}$/.test(code) ? ` (${code})` : ''}. Is this computer online?`, 0);
      }
      if (body?.ok === true) return body.result as T;

      const code = Number(body?.error_code ?? status) || 0;
      const text = String(body?.description ?? `HTTP ${status}`).split(this.token).join('[token]').slice(0, 300);
      const wait = Number(body?.parameters?.retry_after);
      if (code === 429 && tries < 2 && wait > 0 && wait <= 30) {
        await this.sleep(wait * 1000);
        continue;
      }
      if (code === 409 && /webhook/i.test(text))
        throw new TelegramError('This Telegram bot is connected to another service (a webhook), so Clip2Trip cannot read it. Run `npm run setup` to disconnect that, or make a new bot for Clip2Trip.', code);
      if (code === 409 && tries < 2) {
        await this.sleep(2000); // another reader: usually gone in a moment
        continue;
      }
      if (code === 409) throw new TelegramError('Another program is reading this Telegram bot. Give Clip2Trip a bot of its own.', code);
      if (code === 401 || code === 404)
        throw new TelegramError('Telegram does not accept the bot token (was it replaced in @BotFather?). Run `npm run setup` in the Clip2Trip folder with the new one.', code);
      throw new TelegramError(`Telegram: ${text}`, code, code === 403 || (code === 400 && /chat not found/i.test(text)));
    }
  }

  me(): Promise<{ id: number; username?: string; first_name?: string }> {
    return this.call('getMe');
  }

  /** Without an offset: from the earliest unconfirmed one. An offset confirms everything before it. */
  updates(offset?: number): Promise<TgUpdate[]> {
    return this.call('getUpdates', { limit: 100, timeout: 0, allowed_updates: ['message'], ...(offset === undefined ? {} : { offset }) });
  }

  async send(chatId: string, text: string): Promise<void> {
    await this.call('sendMessage', { chat_id: Number(chatId), text: text.slice(0, 4096), link_preview_options: { is_disabled: true } });
  }
}

/**
 * Pure: the words of a message with every link written out in full: Telegram also links text without https://
 * ("vm.tiktok.com/x") and words with an address behind them (text_link, kept when it is a reel).
 */
function fullText(m: TgMessage): string {
  const text = m.text ?? m.caption ?? '';
  let out = text;
  const entities = (m.text !== undefined ? m.entities : m.caption_entities) ?? [];
  for (const e of [...entities].sort((a, b) => b.offset - a.offset)) {
    const end = e.offset + e.length; // UTF-16 units, like JavaScript's own string positions
    if (e.type === 'url' && !/^https?:\/\//i.test(text.slice(e.offset, end))) out = `${out.slice(0, e.offset)}https://${out.slice(e.offset)}`;
    if (e.type === 'text_link' && e.url && parseReelLink(e.url)) out = `${out.slice(0, end)} ${e.url} ${out.slice(end)}`;
  }
  return out;
}

/** Content worth asking a link for; stickers, "X pinned a message" and the like are passed over. */
const MEDIA = ['photo', 'video', 'animation', 'video_note', 'document', 'audio', 'voice', 'location', 'venue', 'contact', 'story'];
const COMMAND = /^\/[a-z0-9_]+(@\w+)?(\s|$)/i;

/**
 * Message numbers are only unique within one chat of one bot. The photos of an album without words share one mid, so
 * the bot asks for the link once.
 */
function telegramMid(m: TgMessage, botId: string): string {
  const chat = `${PREFIX}${botId}:${m.chat.id}`;
  return m.media_group_id && !(m.text ?? m.caption) ? `${chat}:album-${m.media_group_id}` : `${chat}:${m.message_id}`;
}

/** Pure: what one Telegram message means. Only private chats with people; a group's talk is not the bot's business. */
export function telegramDm(m: TgMessage, botId: string): Dm {
  const base = {
    mid: telegramMid(m, botId), senderId: `${PREFIX}${m.from?.id ?? 0}`, username: m.from?.username ?? null, at: m.date * 1000,
    links: [], note: null,
  };
  if (m.chat.type !== 'private' || !m.from || m.from.is_bot) return { ...base, kind: 'echo' };
  const text = fullText(m).trim();
  if (COMMAND.test(text)) return { ...base, kind: 'command' };
  if (text) {
    const split = splitMessage(text);
    if (split.links.length) return { ...base, kind: 'share', ...split };
    if (split.note) return { ...base, kind: 'note', note: split.note };
  }
  return { ...base, kind: MEDIA.some((k) => m[k] !== undefined) ? 'empty' : 'echo' };
}

/** An album with words on one of its photos: the other photos say nothing more. */
function withoutAlbumRest(msgs: TgMessage[]): TgMessage[] {
  const told = new Set(msgs.filter((m) => m.media_group_id && m.caption).map((m) => m.media_group_id));
  return msgs.filter((m) => m.caption || !m.media_group_id || !told.has(m.media_group_id));
}

const when = (ms: number) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const JOIN_WELCOME_TELEGRAM =
  "You're in! 🎉 In Instagram, TikTok or YouTube, tap Share and pick Telegram, or paste the link here. Add a note if you like.";
export const LINK_ASK_TELEGRAM =
  "I can only read links 🙈 In Instagram, TikTok or YouTube, tap Share and pick Telegram, or copy the link and paste it here, and I'll add it.";

export function telegramChannel(api: TelegramClient): Channel {
  const checkedKey = `checked:${PREFIX}${api.botId}`;
  const batchOf = (messages: TgMessage[], settle: Batch['settle']): Batch => ({
    items: messages.map((m): Incoming => ({ id: telegramMid(m, api.botId), raw: m, dm: () => telegramDm(m, api.botId) })),
    settle,
  });

  return {
    id: 'telegram',
    replyWindowMs: WEEK_MS,
    texts: { join: joinAsk('a reel, TikTok or YouTube Short'), named: joinNamed, welcome: JOIN_WELCOME_TELEGRAM, needLink: LINK_ASK_TELEGRAM, unreadable: 'a photo, video or file without a link: the link is needed' },
    exclusive: true,
    send: (senderId, text) => api.send(senderId.slice(PREFIX.length), text),
    async *fetch({ use, now }) {
      // The username is only for the map's invite (with the bot's id: another token is another bot).
      const nameKey = botNameKey('telegram');
      if (!(await use((s) => s.getKv(nameKey)))?.startsWith(api.botId + ' ')) {
        const name = (await api.me().catch(() => null))?.username;
        if (name) await use((s) => s.setKv(nameKey, `${api.botId} ${name}`));
      }
      // 1. What people sent before they were let in (and messages that failed last time).
      const held = await use((s) => s.heldMessages(PREFIX, true));
      if (held.length) {
        yield batchOf(
          held.map((h) => h.raw as TgMessage),
          (s, outcomes) => s.dropHeld(held.filter((_, i) => outcomes[i] !== 'failed').map((h) => h.id)),
        );
      }
      // 2. Telegram's queue. Asking for the next batch confirms the one before it, which is stored by then.
      let offset: number | undefined;
      for (let i = 0; i < MAX_BATCHES; i++) {
        const updates = await api.updates(offset);
        const first = i === 0;
        if (!updates.length && !first) return;
        const messages = withoutAlbumRest(updates.map((u) => u.message).filter((m): m is TgMessage => !!m));
        yield batchOf(messages, async (s, outcomes) => {
          for (const [k, m] of messages.entries()) {
            if (outcomes[k] === 'unknown' || outcomes[k] === 'failed')
              await s.holdMessage(`${PREFIX}${api.botId}:${m.chat.id}:${m.message_id}`, `${PREFIX}${m.from?.id ?? 0}`, m);
          }
          if (messages.length) await s.trimHeld();
          if (!first) return;
          const last = Date.parse((await s.getKv(checkedKey)) ?? '');
          await s.setKv(checkedKey, new Date(now()).toISOString());
          if (!(now() - last > TELEGRAM_KEEPS_MS)) return; // also the very first time (no stamp yet)
          return {
            notices: [
              `Telegram keeps messages for 24 hours only, and this computer did not check from ${when(last)} to ${when(now())}. ` +
                `Anything sent to the Telegram bot in that time before ${when(now() - TELEGRAM_KEEPS_MS)} is lost: ask people to send it again.`,
            ],
          };
        });
        if (!updates.length) return;
        offset = Math.max(...updates.map((u) => u.update_id)) + 1;
      }
    },
  };
}

const client = () => new TelegramClient(process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '');

export const telegram: ChannelDef = {
  id: 'telegram',
  label: 'Telegram',
  about: 'people send messages to a Telegram bot. Free, no Meta account, a few minutes. Everyone needs Telegram.',
  owns: (senderId) => senderId.startsWith(PREFIX),
  chatLink: (username) => `https://t.me/${username}`,
  ready: (env) => !!env.TELEGRAM_BOT_TOKEN?.trim(),
  pinnedWindowMs: WEEK_MS,
  background: true,
  async open() {
    if (!process.env.TELEGRAM_BOT_TOKEN?.trim()) throw new Error('No Telegram bot yet. Run `npm run setup` in the Clip2Trip folder once.');
    return telegramChannel(client());
  },
  setup: (io) => setupTelegram(io),
  linkOwner: (io, store) => linkOwner(io, store, client()),
};

const STEPS = [
  'a. In Telegram, open a chat with @BotFather (the one with the blue tick) and send /newbot.',
  'b. Give the bot a name, then a username ending in "bot". This is what your friends will look for.',
  'c. BotFather answers with a token like 123456789:AAF... Anyone who has it can read the bot: keep it to yourself.',
  'Details: https://github.com/ThymoFieten/Clip2Trip/blob/main/docs/telegram-setup.md',
];

/** Setup: a working token in .env, and a bot no other service is reading. */
export async function setupTelegram(io: SetupIo, make = (token: string) => new TelegramClient(token)): Promise<boolean> {
  const works = async (token: string): Promise<boolean> => {
    const api = make(token);
    const me = await api.me();
    const name = `@${me.username ?? me.id}`;
    if ((await api.call<{ url?: string }>('getWebhookInfo')).url) {
      io.say(`${name} is connected to another service (a webhook). Clip2Trip can only read it once that is disconnected.`);
      if (io.check || !(await io.yes('        Disconnect it? That other service then stops getting its messages.', false))) {
        io.todo('the bot is still connected to the other service');
        return false;
      }
      await api.call('deleteWebhook');
    }
    io.ok(`Telegram bot ${name}. Friends open https://t.me/${me.username ?? ''} and press Start.`);
    io.say('Telegram keeps messages for 24 hours only. This computer has to pick them up at least once a day.');
    return true;
  };
  const saved = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (saved) {
    try {
      return await works(saved);
    } catch (e) {
      io.todo(errMsg(e));
      // No answer or a hiccup on Telegram's side says nothing about the token; only a refused one is asked again.
      if (io.check || (TOKEN_RE.test(saved) && !(e instanceof TelegramError && [401, 404].includes(e.code)))) return false;
    }
  }
  if (io.check) return (io.todo('no Telegram bot yet (run npm run setup without "check")'), false);
  for (const l of STEPS) io.say(l);
  for (let tries = 0; tries < 5; tries++) {
    const token = (await io.askSecret('        The token from BotFather: ')).trim();
    if (!token) return (io.todo('no token given; run npm run setup again when you have it'), false);
    try {
      if (!(await works(token))) return false;
    } catch (e) {
      const refused = !TOKEN_RE.test(token) || (e instanceof TelegramError && [401, 404].includes(e.code));
      if (!refused) return (io.todo(errMsg(e)), false); // Telegram did not answer: the token may be fine
      io.say('Telegram does not accept that token. Copy the whole line from BotFather and paste it again (only Enter = stop).');
      continue;
    }
    io.save({ TELEGRAM_BOT_TOKEN: token });
    io.ok('token saved to .env');
    return true;
  }
  return (io.todo('no working token; run npm run setup again when you have it'), false);
}

/**
 * Setup: connect the owner's own Telegram account to person 1. The link opens the bot with a one-time code, so it is
 * certain whose account it is; a matching name would not be.
 */
export async function linkOwner(io: SetupIo, store: Store, api: TelegramClient, code = randomBytes(9).toString('base64url')): Promise<void> {
  const owner = (await store.listUsers())[0];
  if (!owner) return;
  if ((await store.links()).some((l) => l.user_id === owner.id && l.sender_id.startsWith(PREFIX))) return io.ok(`your Telegram account is linked to ${owner.name}`);
  if (io.check) return io.say(`Your own Telegram account is not linked to ${owner.name} yet (npm run setup does that).`);
  try {
    const me = await api.me();
    io.say(`Link your own Telegram account to ${owner.name}'s list: open this on your phone or computer and press Start:`);
    io.say(`  https://t.me/${me.username}?start=${code}`);
    io.say(`No Telegram on this computer? On your phone, open a chat with @${me.username} and send it:  /start ${code}`);
    for (let i = 0; i < 3; i++) {
      if (/^s/i.test(await io.ask('        Press Enter when you have done that (or type skip): '))) break;
      // Looked at, not confirmed: the messages stay in Telegram's queue for the next Update. The open Claude app may
      // have fetched the Start already; then it is among the held messages.
      const queue = (await api.updates()).map((u) => u.message).filter((m): m is TgMessage => !!m);
      const held = (await store.heldMessages(PREFIX, false)).map((h) => h.raw as TgMessage);
      const mine = [...queue, ...held].find((m) => m.text === `/start ${code}` && m.chat.type === 'private' && m.from);
      if (mine) {
        await store.linkSender(`${PREFIX}${mine.from!.id}`, owner.id, mine.from!.username);
        return io.ok(`your Telegram account is linked to ${owner.name}`);
      }
      io.say('Nothing arrived yet. The message needs your code: use the link above, or send the /start line above to the bot.');
    }
  } catch (e) {
    io.say(errMsg(e));
  }
  io.say(`You can also do it later: send the bot a message, press Update in the map, and in the inbox pick "Same person as ${owner.name}".`);
}
