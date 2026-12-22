import type { TgMessage, TgUpdate } from '../../lib/local/channels/telegram.js';

/** Made-up token in BotFather's format; tests check it never shows up in an error or a log line. */
export const TOKEN = '123456789:AAFakeFakeFakeFakeFakeFakeFakeFake_-9';
export const T0 = Date.parse('2026-12-18T10:00:00Z');

/** A message as the Bot API documents it (Message, User, Chat objects). */
export function msg(id: number, from: number, sec: number, over: Partial<TgMessage> = {}): TgMessage {
  const person = { id: from, first_name: `P${from}`, username: `user${from}` };
  return { message_id: id, date: T0 / 1000 + sec, from: { ...person, is_bot: false }, chat: { ...person, type: 'private' }, ...over } as TgMessage;
}
/** A text with its `url` entities, the way Telegram marks links. */
export function text(id: number, from: number, sec: number, t: string): TgMessage {
  const entities = [...t.matchAll(/(https?:\/\/|(?:www\.|vm\.|vt\.)?tiktok\.com\/)\S+/g)].map((m) => ({ type: 'url', offset: m.index, length: m[0].length }));
  return msg(id, from, sec, { text: t, ...(entities.length ? { entities } : {}) });
}

type Answer = { status?: number; body: unknown } | 'throw';

/** A Bot API server in memory: the update queue confirms on a higher offset, like the real one. */
export function fakeTelegram(messages: TgMessage[] = [], firstUpdate = 5000) {
  let next = firstUpdate;
  const queue: TgUpdate[] = [];
  const add = (...ms: TgMessage[]) => ms.forEach((message) => queue.push({ update_id: next++, message }));
  add(...messages);
  const f = {
    queue,
    add,
    calls: [] as { method: string; params: any }[],
    sent: [] as { chat_id: number; text: string }[],
    /** Answers handed out before the normal ones, per method. */
    script: {} as Record<string, Answer[]>,
    webhook: '',
    renumber(n: number) {
      next = n;
    },
    fetchImpl: async (url: string, init?: RequestInit): Promise<Response> => {
      const method = url.split('/').at(-1)!;
      const params = JSON.parse(String(init?.body ?? '{}'));
      f.calls.push({ method, params });
      const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      if (!url.startsWith(`https://api.telegram.org/bot${TOKEN}/`)) return reply({ ok: false, error_code: 401, description: 'Unauthorized' }, 401);
      const a = f.script[method]?.shift();
      if (a === 'throw') throw new TypeError(`Failed to fetch ${url}`, { cause: { code: 'ENOTFOUND', message: url } });
      if (a) return reply(a.body, a.status ?? 200);
      if (method === 'getMe') return reply({ ok: true, result: { id: 123456789, is_bot: true, first_name: 'Trip', username: 'trip_test_bot' } });
      if (method === 'getWebhookInfo') return reply({ ok: true, result: { url: f.webhook, pending_update_count: queue.length } });
      if (method === 'deleteWebhook') return (f.webhook = ''), reply({ ok: true, result: true });
      if (method === 'getUpdates') {
        if (params.offset !== undefined) while (queue.length && queue[0]!.update_id < params.offset) queue.shift();
        return reply({ ok: true, result: queue.slice(0, params.limit ?? 100) });
      }
      if (method === 'sendMessage') {
        f.sent.push({ chat_id: params.chat_id, text: params.text });
        return reply({ ok: true, result: { message_id: 9000 + f.sent.length } });
      }
      return reply({ ok: false, error_code: 404, description: 'Not Found' }, 404);
    },
  };
  return f;
}
