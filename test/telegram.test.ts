import assert from 'node:assert/strict';
import { joinAsk } from '../lib/local/inbox.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pull } from '../lib/local/app.js';
import { runChannel } from '../lib/local/channels/channel.js';
import type { SetupIo } from '../lib/local/prompt.js';
import { chooseChannels, collect, enabledChannels, takeCollected, tellPinned } from '../lib/local/channels/index.js';
import { instagram } from '../lib/local/channels/instagram.js';
import {
  JOIN_WELCOME_TELEGRAM, LINK_ASK_TELEGRAM, linkOwner, setupTelegram, telegram, telegramChannel, TelegramClient, telegramDm, TelegramError,
} from '../lib/local/channels/telegram.js';
import { LogRing, redact } from '../lib/local/diag.js';
import { loadMap, saveChanges } from '../lib/local/map-api.js';
import { startPinnedReplies } from '../lib/local/pinned.js';
import type { Store } from '../lib/local/store.js';
import { memStore } from './helpers/mem-store.js';
import { fakeTelegram, msg, T0, text, TOKEN } from './helpers/fake-telegram.js';
import { BASE, slice } from './helpers/map-page.js';

// pull() reads .env in the working directory again: work in an empty folder, so a real token never gets in here.
process.chdir(mkdtempSync(join(tmpdir(), 'clip2trip-test-')));

const BOT = '123456789';
const mid = (chat: number, id: number) => `telegram:${BOT}:${chat}:${id}`;
const quiet = { log: () => {} };
const HOUR = 3600_000;

function setup(messages: Parameters<typeof fakeTelegram>[0] = []) {
  const tg = fakeTelegram(messages);
  const api = new TelegramClient(TOKEN, { fetchImpl: tg.fetchImpl, sleep: async () => {} });
  const clock = { t: T0 + 60_000 };
  const poll = (s: Store) => runChannel(telegramChannel(api), s, { now: () => clock.t, ...quiet });
  return { tg, api, clock, poll };
}
async function withRobin() {
  const s = await memStore();
  const robin = await s.addUser('Robin', 'robin.ig', '3');
  await s.linkSender('telegram:7', robin.id, 'user7');
  return { s, robin };
}
const all = (s: Store) => s.execute('select mid, kind, source, permalink, note, status, user_id, sender_id from reels order by received_at, mid');

// ---- reading messages --------------------------------------------------------------------------------

test('telegramDm: shares, notes, captions, hidden and bare links, forwards', () => {
  const dm = (m: any) => telegramDm(m, BOT);
  const share = dm(text(1, 7, 0, 'day 3? https://www.instagram.com/reel/DAbc123_-x/?igsh=abc'));
  assert.deepEqual([share.kind, share.mid, share.senderId, share.username, share.at], ['share', mid(7, 1), 'telegram:7', 'user7', T0]);
  assert.deepEqual([share.links[0]!.url, share.note], ['https://www.instagram.com/reel/DAbc123_-x/', 'day 3?']);
  const urls = (m: any) => dm(m).links.map((l) => l.url);
  assert.deepEqual(urls(text(1, 7, 0, 'https://vm.tiktok.com/ZMabc123/')), ['https://vm.tiktok.com/ZMabc123/']);
  assert.deepEqual(urls(text(1, 7, 0, 'https://www.tiktok.com/t/ZT8abc12/ https://youtube.com/shorts/dQw4w9WgXcQ')), ['https://www.tiktok.com/t/ZT8abc12/', 'https://www.youtube.com/shorts/dQw4w9WgXcQ']);
  // Telegram links an address typed without https:// too (after an emoji: entity positions are UTF-16 units).
  const bare = dm(text(1, 7, 0, '😍 vm.tiktok.com/ZMabc123/ wow'));
  assert.deepEqual([bare.links[0]!.url, bare.note], ['https://vm.tiktok.com/ZMabc123/', '😍 wow']);
  // Words with a link behind them, and a photo whose caption has the link.
  const hidden = dm(msg(1, 7, 0, { text: 'look here', entities: [{ type: 'text_link', offset: 5, length: 4, url: 'https://www.instagram.com/p/DPost123ab/' }] }));
  assert.deepEqual([hidden.links[0]!.kind, hidden.note], ['post', 'look here']);
  assert.deepEqual(urls(msg(1, 7, 0, { photo: [{}], caption: 'https://vt.tiktok.com/ZSabc123/', caption_entities: [{ type: 'url', offset: 0, length: 31 }] })), ['https://vt.tiktok.com/ZSabc123/']);
  // A forwarded reel counts for the person who forwarded it.
  assert.equal(dm({ ...text(1, 7, 0, 'https://vm.tiktok.com/ZMabc123/'), forward_origin: { type: 'user', sender_user: { id: 99 } } }).senderId, 'telegram:7');
  assert.deepEqual([dm(text(1, 7, 0, 'go at low tide')).kind, dm(text(1, 7, 0, 'go at low tide')).note], ['note', 'go at low tide']);
});

test('telegramDm: commands, media without a link, stickers, groups and other bots', () => {
  const kind = (m: any) => telegramDm(m, BOT).kind;
  assert.equal(kind(msg(1, 7, 0, { text: '/start' })), 'command');
  assert.equal(kind(msg(1, 7, 0, { text: '/start abc-123' })), 'command');
  assert.equal(kind(msg(1, 7, 0, { video: {} })), 'empty');
  assert.equal(kind(msg(1, 7, 0, { sticker: {} })), 'echo');
  assert.equal(kind({ ...text(1, 7, 0, 'https://vm.tiktok.com/ZMabc123/'), chat: { id: -100, type: 'supergroup' } }), 'echo', 'a group is not read');
  assert.equal(kind(msg(1, 7, 0, { text: 'hi', from: { id: 8, is_bot: true } })), 'echo');
});

// ---- polling -----------------------------------------------------------------------------------------

test('a poll stores reels and TikToks, pairs the note, confirms the queue and dedupes', async () => {
  const { s, robin } = await withRobin();
  const { tg, poll } = setup([
    msg(10, 7, 0, { text: '/start' }),
    text(11, 7, 10, 'https://www.instagram.com/reel/AAAAA1/'),
    text(12, 7, 20, 'go at low tide'),
    text(13, 7, 600, 'https://vm.tiktok.com/ZMabc123/ https://www.tiktok.com/t/ZT8abc12/'),
  ]);
  const before = [...tg.queue];
  const r = await poll(s);
  assert.deepEqual([r.reels, r.notes, r.replies, tg.queue.length], [3, 1, 0, 0]);
  const rows = await all(s);
  assert.deepEqual(rows.map((x: any) => [x.mid, x.kind, x.source, x.note, x.status]), [
    [mid(7, 11), 'ig_reel', 'instagram', 'go at low tide', 'processing'],
    [mid(7, 12), 'note', null, 'go at low tide', 'skipped'],
    [mid(7, 13), 'ig_reel', 'tiktok', null, 'processing'],
    [`${mid(7, 13)}#1`, 'ig_reel', 'tiktok', null, 'processing'],
  ]);
  assert.ok(rows.every((x: any) => x.user_id === robin.id && x.sender_id === 'telegram:7'));
  assert.ok(tg.calls.every((c) => c.method !== 'getUpdates' || c.params.allowed_updates.join() === 'message'));
  // The computer died after storing, before confirming: Telegram hands out the same messages again.
  tg.queue.push(...before);
  assert.deepEqual([(await poll(s)).reels, (await all(s)).length], [0, 4]);
});

test('more than 100 messages come in batches; each is confirmed only after it is stored', async () => {
  const { s } = await withRobin();
  const { tg, api, clock } = setup(Array.from({ length: 230 }, (_, i) => text(i + 1, 7, i * 600, `https://www.instagram.com/reel/CODE${1000 + i}/`)));
  tg.script.getUpdates = [];
  const channel = telegramChannel(api);
  const seen: number[] = [];
  await runChannel({ ...channel, fetch: async function* (ctx) { for await (const b of channel.fetch(ctx)) { seen.push(b.items.length); yield b; } } }, s, { now: () => clock.t, ...quiet });
  assert.deepEqual(seen, [100, 100, 30]);
  assert.equal((await all(s)).length, 230);

  // The database fails while storing: nothing is confirmed, so nothing is lost.
  tg.add(text(900, 7, 0, 'https://www.instagram.com/reel/LATER1/'));
  let n = 0;
  const flaky = (fn: any) => (++n === 3 ? Promise.reject(new Error('disk full')) : fn(s));
  await assert.rejects(runChannel(channel, flaky as any, { now: () => clock.t, ...quiet }), /disk full/);
  assert.equal(tg.queue.length, 1);
});

test('after a quiet week Telegram renumbers its updates: lower numbers still come in', async () => {
  const { s } = await withRobin();
  const { tg, poll } = setup([text(1, 7, 0, 'https://www.instagram.com/reel/AAAAA1/')]);
  await poll(s);
  tg.renumber(12); // far below the 5000 of the first message
  tg.add(text(2, 7, 8 * 24 * 3600, 'https://www.instagram.com/reel/AAAAA2/'));
  assert.equal((await poll(s)).reels, 1);
});

test('over 24 hours without a check: the owner is told once that messages may be lost', async () => {
  const { s } = await withRobin();
  const { clock, poll } = setup();
  assert.deepEqual((await poll(s)).notices, [], 'never on the first check');
  clock.t += 23 * HOUR;
  assert.deepEqual((await poll(s)).notices, []);
  clock.t += 60 * HOUR;
  const [n, ...more] = (await poll(s)).notices;
  assert.match(n!, /keeps messages for 24 hours only.*did not check from 19 Dec.*is lost: ask people to send it again/);
  assert.deepEqual([more, (await poll(s)).notices], [[], []]);
});

test('a photo album without a link: one inbox row, one "send me the link"', async () => {
  const { s } = await withRobin();
  const { tg, poll } = setup([1, 2, 3].map((i) => msg(i, 7, i, { photo: [{}], media_group_id: '555' })));
  const r = await poll(s);
  assert.deepEqual([r.posts, r.postReplies], [1, 1]);
  assert.deepEqual(tg.sent, [{ chat_id: 7, text: LINK_ASK_TELEGRAM }]);
  const m: any = await loadMap(s);
  assert.deepEqual([m.reels[0].kind, m.reels[0].asked], ['unsupported', true]);
  // With a link in the caption of one photo, the album is that link.
  const b = setup([msg(5, 7, 100, { photo: [{}], media_group_id: '6', caption: 'https://vm.tiktok.com/ZMabc123/' }), msg(6, 7, 100, { photo: [{}], media_group_id: '6' })]);
  const r2 = await b.poll(s);
  assert.deepEqual([r2.reels, r2.posts, b.tg.sent.length], [1, 0, 0]);
});

// ---- people ------------------------------------------------------------------------------------------

const strangerTalk = () => [msg(1, 8, 0, { text: '/start' }), text(2, 8, 1, 'https://vm.tiktok.com/ZMabc123/'), text(3, 8, 5, 'sunset spot')];

test('join flow: ask the name once, hold what they sent, Accept as a new person brings it in', async () => {
  const { s } = await withRobin();
  const { tg, clock, poll } = setup(strangerTalk());
  const r = await poll(s);
  assert.deepEqual([r.newRequests, r.unknown], [1, [{ id: 'telegram:8', username: 'user8', name: null }]]);
  assert.deepEqual(tg.sent, [{ chat_id: 8, text: joinAsk('a reel, TikTok or YouTube Short') }]);
  assert.equal((await all(s)).length, 0, 'nothing on the map before Accept');
  clock.t += HOUR;
  tg.add(text(4, 8, 3000, "I'm Finn!"));
  await poll(s);
  assert.equal(tg.sent.length, 2);
  assert.match(tg.sent[1]!.text, /^Thanks Finn!/);
  const [req] = ((await loadMap(s)) as any).requests;
  assert.deepEqual([req.igsid, req.name, req.username], ['telegram:8', 'Finn', 'user8']);

  const id = '11111111-1111-4111-8111-111111111111';
  await saveChanges(s, [{ type: 'accept_join', user_id: id, igsid: 'telegram:8', name: 'Finn', username: 'user8' }]);
  assert.deepEqual((await s.listUsers()).map((u) => [u.name, u.igsid, u.ig_username]).at(-1), ['Finn', null, null]);
  assert.equal((await poll(s)).reels, 1);
  assert.deepEqual(tg.sent.slice(2), [{ chat_id: 8, text: JOIN_WELCOME_TELEGRAM }]);
  assert.deepEqual((await all(s)).filter((x: any) => x.status !== 'skipped').map((x: any) => [x.user_id, x.source, x.note]), [[id, 'tiktok', 'sunset spot']], 'their name is not a note');
  assert.equal((await s.heldMessages('telegram:', false)).length, 0);
});

test('"Same person as": two channels, one list; a matching name or username alone never links', async () => {
  const { s, robin } = await withRobin();
  // Someone on Telegram calls themselves Robin and even has Robin's Instagram username.
  const from = { id: 8, is_bot: false, username: 'robin.ig', first_name: 'Robin' };
  const { poll, clock, tg } = setup([text(1, 8, 0, 'https://www.instagram.com/reel/AAAAA1/')].map((m) => ({ ...m, from })));
  await poll(s);
  clock.t += HOUR;
  tg.add({ ...text(2, 8, 3000, 'Robin'), from });
  await poll(s);
  assert.equal((await all(s)).length, 0);
  assert.equal((await s.listJoinRequests()).length, 1);
  await s.addUser('Robin', 'robin.ig2', null);
  assert.equal((await s.listJoinRequests()).length, 1);

  await saveChanges(s, [{ type: 'link_join', user_id: robin.id, igsid: 'telegram:8', username: 'robin.ig' }]);
  assert.equal((await poll(s)).reels, 1);
  assert.deepEqual((await all(s)).map((x: any) => [x.user_id, x.sender_id]), [[robin.id, 'telegram:8']]);
  assert.equal((await s.listUsers()).length, 2);
  assert.equal((await s.listJoinRequests()).length, 0);
  assert.equal((await s.userForSender('3', 'robin.ig'))!.id, robin.id, 'Instagram still finds the same person');
});

test('Ignore deletes what was held and keeps it that way; strangers cannot fill the database', async () => {
  const { s } = await withRobin();
  const { tg, poll } = setup(strangerTalk());
  await poll(s);
  await saveChanges(s, [{ type: 'join_status', igsid: 'telegram:8', status: 'ignored' }]);
  assert.equal((await s.heldMessages('telegram:', false)).length, 0);
  tg.add(text(9, 8, 50, 'https://vm.tiktok.com/ZMmore99/'));
  assert.deepEqual((await poll(s)).unknown, []);
  assert.equal((await s.heldMessages('telegram:', false)).length, 0);
  tg.add(...Array.from({ length: 80 }, (_, i) => text(i + 1, 9, i, `spam ${i}`)));
  await poll(s);
  assert.equal((await s.heldMessages('telegram:', false)).length, 50);
});

test('the map: Accept and "Same person as" send changes the server takes; labels name the channel', async () => {
  const { s, robin } = await withRobin();
  await s.saveJoinRequest('telegram:8', { username: 'finn_tg', name: 'Finn' });
  const state: any = { users: await s.listUsers(), requests: [{ igsid: 'telegram:8', username: 'finn_tg', name: 'Finn', status: 'new' }] };
  const code = BASE + 'const uuid4 = () => crypto.randomUUID();' +
    slice('// A sender id: Instagram', 'const joinRequests') + slice('// People: someone who DMed the bot', '// Trips: a trip follows') +
    '; return { linkRequest, requester, IGSID_RE };';
  const p = new Function('state', 'write', code)(state, (c: any) => saveChanges(s, c));
  assert.equal(p.requester({ igsid: '1000000000001234', username: null }), 'Instagram user 001234');
  assert.equal(p.requester({ igsid: '1', username: 'a' }), '@a');
  assert.equal(p.requester(state.requests[0]), '@finn_tg on Telegram');
  assert.ok(!p.IGSID_RE.test("telegram:8' or 1"));
  await p.linkRequest(state.requests[0], robin.id);
  assert.equal((await s.userForSender('telegram:8'))!.id, robin.id);
  assert.equal(state.requests.length, 0);
});

// ---- errors and the token ----------------------------------------------------------------------------

test('the token is in no error, log line or report', async () => {
  const { tg, api } = setup();
  const errors: string[] = [];
  const grab = async (a: any) => {
    tg.script.getUpdates = Array(3).fill(a);
    const e: any = await api.updates().then(() => assert.fail('no error'), (x) => x);
    assert.ok(e instanceof TelegramError);
    errors.push([e.message, e.stack, e.cause, JSON.stringify(e)].join(' '));
    return e as TelegramError;
  };
  assert.match((await grab('throw')).message, /could not be reached \(ENOTFOUND\)/);
  await grab({ status: 400, body: { ok: false, error_code: 400, description: `Bad Request: https://api.telegram.org/bot${TOKEN}/getUpdates` } });
  assert.match((await grab({ status: 401, body: { ok: false, error_code: 401, description: 'Unauthorized' } })).message, /npm run setup/);
  assert.match((await grab({ status: 409, body: { ok: false, error_code: 409, description: "Conflict: can't use getUpdates method while webhook is active" } })).message, /webhook/);
  assert.match((await grab({ status: 409, body: { ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' } })).message, /Another program/);
  await grab({ status: 502, body: '<html>' });
  assert.throws(() => new TelegramClient(`${TOKEN} x`), (e: any) => !e.message.includes('AAFake'));
  assert.ok(!errors.join('\n').includes('AAFake'), errors.join('\n'));
  // Anything that would slip through anyway (another library, a pasted line) is taken out of the report.
  const ring = new LogRing();
  ring.add(`GET https://api.telegram.org/bot${TOKEN}/getMe failed\nTELEGRAM_BOT_TOKEN=${TOKEN}\nbot${TOKEN.replace(':', '%3A')}\n`);
  assert.ok(!/AAFake|9_-9/i.test(ring.recent().join('\n')), ring.recent().join('\n'));
  assert.equal(redact('reel telegram:123456789:7:11 at 10:30'), 'reel telegram:123456789:7:11 at 10:30');
});

test('429 waits as long as Telegram says, a short clash of two readers is retried', async () => {
  const tg = fakeTelegram();
  const slept: number[] = [];
  const api = new TelegramClient(TOKEN, { fetchImpl: tg.fetchImpl, sleep: async (ms) => slept.push(ms) });
  tg.script.sendMessage = [{ status: 429, body: { ok: false, error_code: 429, description: 'Too Many Requests: retry after 3', parameters: { retry_after: 3 } } }];
  tg.script.getUpdates = [{ status: 409, body: { ok: false, error_code: 409, description: 'Conflict: terminated by other getUpdates request' } }];
  await api.send('7', 'hi');
  await api.updates();
  assert.deepEqual([slept, tg.sent.length], [[3000, 2000], 1]);
});

test('two server copies: one reads, the other waits for its turn; a dead one is taken over', async () => {
  const s = await memStore();
  const a = await s.takeLease('lease:telegram', 60_000);
  assert.ok(a);
  const { tg, api } = setup([text(1, 7, 0, 'hello')]);
  const r = await runChannel(telegramChannel(api), s, { waitMs: 0, ...quiet });
  assert.deepEqual([r.newRequests, tg.calls.length], [0, 0]);
  await s.freeLease('lease:telegram', 'someone-else');
  assert.equal(await s.takeLease('lease:telegram', 60_000), null);
  assert.ok(await s.takeLease('lease:telegram', -1));
});

// ---- which channels, pinned replies, the whole pull --------------------------------------------------

/** Run with these env vars and Telegram answering through the global fetch; everything else on the web fails. */
async function withEnv<T>(env: Record<string, string>, tg: ReturnType<typeof fakeTelegram>, fn: () => Promise<T>): Promise<T> {
  const keys = ['CLIP2TRIP_CHANNELS', 'TELEGRAM_BOT_TOKEN', 'IG_ACCESS_TOKEN', 'IG_TOKEN_EXPIRES'];
  const old = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, env);
  globalThis.fetch = ((url: any, init: any) => (String(url).startsWith('https://api.telegram.org/') ? tg.fetchImpl(String(url), init) : Promise.reject(new Error(`unexpected call to ${new URL(String(url)).host}`)))) as any;
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const k of keys) if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k];
  }
}
const media = async () => ({ frames: ['A'], caption: 'c', transcript: null, via: 'yt-dlp' as const, warnings: [] });

test('enabledChannels: the choice in .env, else what has a login, else Instagram as before', () => {
  const ids = (env: any) => enabledChannels(env).map((c) => c.id).join();
  assert.equal(ids({}), 'instagram');
  assert.equal(ids({ IG_ACCESS_TOKEN: 'x' }), 'instagram');
  assert.equal(ids({ TELEGRAM_BOT_TOKEN: 'x' }), 'telegram');
  assert.equal(ids({ CLIP2TRIP_CHANNELS: 'telegram', IG_ACCESS_TOKEN: 'x' }), 'telegram');
  assert.equal(ids({ CLIP2TRIP_CHANNELS: 'Telegram, instagram' }), 'instagram,telegram');
});

test('Telegram only: a whole pull without any Instagram login; no Meta call, no login warning', async () => {
  const { s } = await withRobin();
  const tg = fakeTelegram([text(1, 7, 0, 'https://vm.tiktok.com/ZMabc123/')]);
  const r = await withEnv({ CLIP2TRIP_CHANNELS: 'telegram', TELEGRAM_BOT_TOKEN: TOKEN, IG_TOKEN_EXPIRES: '2020-01-01T00:00:00Z' }, tg, () => pull(s, { ...quiet, fetchMedia: media }));
  assert.deepEqual([r.reels, r.mediaReady, r.remaining, r.tokenWarning, r.notices], [1, 1, 0, null, []]);
  assert.deepEqual((await all(s)).map((x: any) => x.status), ['new']);
});

test('both channels: one that fails is reported, the other still comes in; all failing is an error', async () => {
  const { s } = await withRobin();
  const tg = fakeTelegram([text(1, 7, 0, 'https://vm.tiktok.com/ZMabc123/')]);
  const env = { CLIP2TRIP_CHANNELS: 'instagram,telegram', TELEGRAM_BOT_TOKEN: TOKEN };
  const r = await withEnv(env, tg, () => pull(s, { ...quiet, fetchMedia: media }));
  assert.equal(r.reels, 1);
  assert.match(r.notices![0]!, /^Instagram was skipped: No bot token yet/);
  tg.script.getUpdates = ['throw'];
  await assert.rejects(withEnv(env, tg, () => pull(s, { ...quiet, fetchMedia: media })), /No bot token yet/);
});

test('collected in the background: stored at once, reported by the next Update once', async () => {
  const { s } = await withRobin();
  const tg = fakeTelegram([text(1, 7, 0, 'https://vm.tiktok.com/ZMabc123/'), text(2, 8, 0, 'hello')]);
  await withEnv({ CLIP2TRIP_CHANNELS: 'telegram', TELEGRAM_BOT_TOKEN: TOKEN }, tg, async () => {
    await collect((fn) => fn(s), () => {});
    assert.equal((await all(s))[0]!.status, 'processing', 'no download yet');
    const r = await pull(s, { ...quiet, fetchMedia: media });
    assert.deepEqual([r.reels, r.mediaReady, r.unknown], [1, 1, ['user8']]);
    assert.equal((await pull(s, { ...quiet, fetchMedia: media })).reels, 0);
  });
  await s.setKv('collected', JSON.stringify({ unknown: [{ id: 'telegram:99', username: 'x', name: null }] }));
  assert.deepEqual((await takeCollected(s)).unknown, [], 'already let in or ignored');
});

test('pinned replies go out on the channel the reel came from, each with its own time limit', async () => {
  const { s, robin } = await withRobin();
  await startPinnedReplies(s, T0);
  const sent: string[] = [];
  const fake = (def: any) => ({ ...def, open: async () => ({ send: async (to: string, t: string) => {
    if (to === 'telegram:666') throw new TelegramError('Telegram: Forbidden: bot was blocked by the user', 403, true);
    sent.push(`${def.id} ${to} ${t}`);
  } }) });
  const place = async (m: string, sender: string, ageH: number) => {
    const r = await s.insertReel({ mid: m, kind: 'ig_reel', status: 'placed', sender_id: sender, user_id: robin.id, received_at: new Date(T0 - ageH * HOUR).toISOString() });
    await s.execute(`insert into pins (reel_id, place_name) values ('${r!.id}', 'Place ${m}')`);
  };
  await place('ig-new', '3', 2);
  await place('ig-old', '3', 30);
  await place('tg-old', 'telegram:7', 30);
  await place('tg-ancient', 'telegram:7', 24 * 9);
  await place('tg-blocked', 'telegram:666', 1);
  const run = (defs: any[]) => tellPinned(s, { defs: defs.map(fake), now: () => T0, ...quiet });
  assert.equal((await run([instagram])).sent, 1, 'Telegram not in use: left alone');
  assert.deepEqual(await run([instagram, telegram]), { sent: 1, reels: 1, failed: 1 });
  assert.deepEqual(sent, ['instagram 3 📍 Pinned on the map: Place ig-new', 'telegram telegram:7 📍 Pinned on the map: Place tg-old']);
  assert.deepEqual(await run([instagram, telegram]), { sent: 0, reels: 0, failed: 0 }, 'a blocked bot is not tried again');
});

// ---- setup -------------------------------------------------------------------------------------------

function fakeIo(answers: string[], check = false) {
  const out: string[] = [];
  const saved: Record<string, string> = {};
  const next = async (q: string) => (out.push(q), answers.shift() ?? '');
  const io: SetupIo = {
    ask: next, askSecret: next, yes: async (q, d = true) => (out.push(q), answers.length ? answers.shift() === 'y' : d),
    ok: (t) => out.push(`ok ${t}`), todo: (t) => out.push(`TODO ${t}`), say: (t) => out.push(t), save: (v) => void Object.assign(saved, v), check,
  };
  return { io, out, saved };
}

test('setup: pick a channel, check the token, never print it, offer to disconnect a webhook', async () => {
  const tg = fakeTelegram();
  await withEnv({}, tg, async () => {
    const c = fakeIo(['', '9', '2']);
    await chooseChannels(c.io);
    assert.deepEqual(c.saved, { CLIP2TRIP_CHANNELS: 'telegram' });
    const t = fakeIo([TOKEN]);
    assert.equal(await setupTelegram(t.io), true);
    assert.deepEqual(t.saved, { TELEGRAM_BOT_TOKEN: TOKEN });
    assert.match(t.out.join('\n'), /@trip_test_bot[\s\S]*24 hours only/);
    assert.ok(!t.out.join('\n').includes('AAFake'));
    const bad = fakeIo(['999999:AAFakeFakeFakeFakeFakeFakeFakeFake_-0']);
    assert.equal(await setupTelegram(bad.io), false);
    assert.deepEqual(bad.saved, {});
    const twice = fakeIo(['not a token', '999999:AAFakeFakeFakeFakeFakeFakeFakeFake_-0', TOKEN]);
    assert.equal(await setupTelegram(twice.io), true, 'a refused token is asked again');
    assert.deepEqual(twice.saved, { TELEGRAM_BOT_TOKEN: TOKEN });
    delete process.env.TELEGRAM_BOT_TOKEN;
    tg.webhook = 'https://example.com/hook';
    assert.equal(await setupTelegram(fakeIo([TOKEN, 'n']).io), false);
    assert.equal(tg.webhook, 'https://example.com/hook');
    assert.equal(await setupTelegram(fakeIo([TOKEN, 'y']).io), true);
    assert.equal(tg.webhook, '');
  });
  await withEnv({ IG_ACCESS_TOKEN: 'x' }, tg, async () => {
    const c = fakeIo(['']);
    await chooseChannels(c.io);
    assert.deepEqual(c.saved, { CLIP2TRIP_CHANNELS: 'instagram' }, 'Enter keeps an existing install as it is');
  });
});

test('setup: the owner links their own account with a one-time code, also when the app fetched it first', async () => {
  for (const viaHeld of [false, true]) {
    const s = await memStore();
    const me = await s.addUser('Tom', null);
    const { tg, api, poll } = setup([msg(1, 8, 0, { text: '/start' }), msg(2, 7, 1, { text: '/start c0de' })]);
    if (viaHeld) await poll(s);
    const f = fakeIo(['']);
    await linkOwner(f.io, s, api, 'c0de');
    assert.deepEqual(await s.links(), [{ sender_id: 'telegram:7', user_id: me.id, username: 'user7' }]);
    assert.ok((await s.listJoinRequests()).every((r) => r.igsid !== 'telegram:7'));
    assert.equal(tg.queue.length, viaHeld ? 0 : 2, 'the queue is only looked at');
    assert.equal(f.out.filter((l) => l.startsWith('ok')).length, 1);
  }
});
