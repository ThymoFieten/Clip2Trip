/**
 * Instagram: FETCH the bot's DMs (Conversations API) instead of receiving webhooks. Everything the API still shows
 * of a chat can be read again, so a chat is simply not marked as read while something in it was not handled.
 * A shared post comes back empty; the bot asks for its link, only within Instagram's 24 h reply window.
 * Cost per pull: 1 call + 1 per conversation that changed since the last pull, and 1 more per extra 25 new messages.
 */
import { botToken, TOKEN_DEAD } from '../bot-token.js';
import { JOIN_WELCOME, joinAsk, joinNamed, POST_REPLY, parseTime, REPLY_WINDOW_MS, toDm, type ApiMessage } from '../inbox.js';
import { GraphClient, GraphError, sendText } from '../instagram.js';
import { botNameKey, type Channel, type ChannelDef, type Incoming } from './channel.js';

export interface InboxApi {
  /** The bot's own ids (user_id and id) and username. */
  me(): Promise<{ ids: string[]; username: string | null }>;
  conversations(): Promise<{ id: string; updated_time?: string }[]>;
  /**
   * Newest first, as the API returns them: page by page back to `since` (the chat's time at the last pull), or to the
   * start of the chat. `cut`: there was more, but it could not be read.
   */
  messages(conversationId: string, since?: string | null): Promise<{ list: ApiMessage[]; cut: boolean }>;
  send(recipientId: string, text: string): Promise<void>;
}

const MESSAGE_FIELDS = 'id,created_time,from,message,shares,is_unsupported';
/**
 * Messages per page of a chat, and how many pages at most. Meta documents that only the newest 20 messages of a chat can
 * be read in detail; on the real bot every message was readable (2026-12-20: 77 of 77, back to the first one, 12 weeks old).
 */
const MESSAGES_PER_PAGE = 25;
const MAX_MESSAGE_PAGES = 20;
/** Chats per page of me/conversations, and how many pages at most (newest chats first). */
const CHATS_PER_PAGE = 50;
const MAX_CHAT_PAGES = 20;

export function graphInbox(g: GraphClient): InboxApi {
  return {
    async me() {
      const me = await g.get<{ id?: string; user_id?: string; username?: string }>('me', { fields: 'user_id,username' });
      return { ids: [me.user_id, me.id].filter((x): x is string => !!x).map(String), username: me.username ?? null };
    },
    async conversations() {
      // Page through every chat (newest first), not only the first 50.
      const out: { id: string; updated_time?: string }[] = [];
      let after: string | undefined;
      for (let page = 0; page < MAX_CHAT_PAGES; page++) {
        const r = await g.get<{ data?: { id: string; updated_time?: string }[]; paging?: { cursors?: { after?: string }; next?: string } }>(
          'me/conversations',
          { platform: 'instagram', fields: 'id,updated_time', limit: String(CHATS_PER_PAGE), ...(after ? { after } : {}) },
        );
        out.push(...(r.data ?? []));
        after = r.paging?.cursors?.after;
        if (!r.paging?.next || !after || !r.data?.length) break;
      }
      return out;
    },
    async messages(id, since) {
      const list: ApiMessage[] = [], ids = new Set<string>(), stop = since ? parseTime(since) : NaN;
      let after: string | undefined;
      for (let page = 0; page < MAX_MESSAGE_PAGES; page++) {
        let r: { data?: ApiMessage[]; paging?: { cursors?: { after?: string }; next?: string } };
        try {
          r = await g.get(`${id}/messages`, { fields: MESSAGE_FIELDS, limit: String(MESSAGES_PER_PAGE), ...(after ? { after } : {}) });
        } catch (e) {
          // Meta's documented answer for a message that is too old: keep what came before it. Anything else (rate limit,
          // login, network) fails the pull, so the next one reads the chat again.
          if (page > 0 && e instanceof GraphError && /deleted/i.test(e.message)) return { list, cut: true };
          throw e;
        }
        for (const m of r.data ?? []) if (!ids.has(String(m.id))) { ids.add(String(m.id)); list.push(m); }
        after = r.paging?.cursors?.after;
        if (!r.paging?.next || !after || !r.data?.length) return { list, cut: false };
        if (r.data.some((m) => parseTime(m.created_time) <= stop)) return { list, cut: false }; // from here on it was read before
      }
      return { list, cut: true };
    },
    async send(recipientId, text) {
      await sendText(g, recipientId, text);
    },
  };
}

export function instagramChannel(api: InboxApi): Channel {
  return {
    id: 'instagram',
    exclusive: true, // two server copies would both answer the same message
    replyWindowMs: REPLY_WINDOW_MS,
    texts: { join: joinAsk('a reel'), named: joinNamed, welcome: JOIN_WELCOME, needLink: POST_REPLY, unreadable: 'shared post: Instagram gives nothing for it; the link is needed' },
    send: (to, text) => api.send(to, text),
    async *fetch({ use }) {
      // 1. Instagram: the chat list; database: the bot's ids and which chats changed.
      const convs = await api.conversations();
      const marks = await use(async (s) => ({
        botIds: await s.getKv('bot_ids'),
        botName: await s.getKv(botNameKey('instagram')),
        seen: await Promise.all(convs.map((c) => s.getKv(`conv:${c.id}`))),
      }));
      // The username is only for the map's invite: without it the poll goes on.
      const me = !marks.botIds ? await api.me() : marks.botName ? null : await api.me().catch(() => null);
      const botIds = marks.botIds ?? me!.ids.join(',');
      const bot = new Set(botIds.split(',').filter(Boolean));

      // 2. Instagram: the messages of every changed chat, oldest first, all stored as one batch.
      const chats: { conv: { id: string; updated_time?: string }; msgs: ApiMessage[]; cut: boolean; from: number }[] = [];
      const items: Incoming[] = [];
      for (const [i, conv] of convs.entries()) {
        const seen = marks.seen[i] ?? null;
        if (conv.updated_time && seen === conv.updated_time) continue;
        const { list: msgs, cut } = await api.messages(conv.id, seen);
        chats.push({ conv, msgs, cut, from: items.length });
        for (const m of [...msgs].reverse()) items.push({ id: String(m.id), raw: m, dm: () => toDm(m, bot) });
      }
      yield {
        items,
        chats: chats.length,
        async settle(store, outcomes) {
          if (!marks.botIds) await store.setKv('bot_ids', botIds);
          if (me?.username) await store.setKv(botNameKey('instagram'), me.username);
          const gaps: string[] = [];
          for (const { conv, msgs, cut, from } of chats) {
            const got = outcomes.slice(from, from + msgs.length);
            if (cut && !got.includes('known')) {
              const who = msgs.find((m) => !bot.has(String(m.from?.id ?? '')))?.from;
              gaps.push(who?.username ?? `id ${who?.id ?? conv.id}`);
            }
            // A chat is marked seen only when every message in it was handled: a failed message, or one from
            // someone not (yet) in users, makes the next pull read the chat again (add-user also clears the marks).
            const clean = !got.some((o) => o === 'failed' || o === 'unknown' || o === 'named');
            if (conv.updated_time && clean) await store.setKv(`conv:${conv.id}`, conv.updated_time);
          }
          return { gaps };
        },
      };
    },
  };
}

export const instagram: ChannelDef = {
  id: 'instagram',
  label: 'Instagram',
  about: 'people DM an Instagram account you make for the bot. Needs a free Meta developer app (about 20 minutes).',
  owns: (senderId) => /^\d+$/.test(senderId),
  chatLink: (username) => `https://ig.me/m/${username}`, // Meta's own "open a chat" link
  ready: (env) => !!env.IG_ACCESS_TOKEN?.trim(),
  pinnedWindowMs: REPLY_WINDOW_MS,
  background: true, // the bot may only answer within 24 h, so a friend's question can't wait for the next Update
  open: async (log) => instagramChannel(graphInbox(new GraphClient(await botToken(log)))),
  // 190 = invalid or expired token: say what to do instead of Instagram's wording.
  explain: (e) => (e instanceof GraphError && e.code === 190 ? new Error(TOKEN_DEAD) : e),
};
