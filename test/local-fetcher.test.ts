import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collect, takeCollected } from '../lib/local/channels/index.js';
import { instagram, instagramChannel, type InboxApi } from '../lib/local/channels/instagram.js';
import { pollOnce, processPending } from '../lib/local/fetcher.js';
import { canReply, parseTime, POST_REPLY, toDm, type ApiMessage } from '../lib/local/inbox.js';
import { spread } from '../lib/local/media.js';
import { memStore } from './helpers/mem-store.js';
import { needsRefresh } from '../lib/local/token.js';
import { parseInfo } from '../lib/local/ytdlp.js';
import { parseOgCaption } from '../lib/media.js';

const BOT = '17841400000000001';
const T0 = Date.parse('2026-12-07T10:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString().replace('.000Z', '+0000');
const reel = (id: string, from: string, min: number, code = id): ApiMessage => ({
  id,
  created_time: at(min),
  from: { id: from, username: `user_${from}` },
  message: '',
  shares: { data: [{ link: `https://www.instagram.com/reel/${code}AAAA/` }] },
  is_unsupported: false,
});
const text = (id: string, from: string, min: number, message: string): ApiMessage => ({
  id,
  created_time: at(min),
  from: { id: from, username: `user_${from}` },
  message,
  is_unsupported: false,
});
const empty = (id: string, from: string, min: number): ApiMessage => ({ ...text(id, from, min, ''), message: '' });

/** Fake API: conversations with messages (given oldest first, served newest first). */
function fakeApi(convs: Record<string, ApiMessage[]>) {
  const sent: { to: string; text: string }[] = [];
  let reads = 0;
  const updated: Record<string, string> = Object.fromEntries(Object.keys(convs).map((c) => [c, 'v1']));
  const api: InboxApi = {
    me: async () => ({ ids: [BOT], username: 'bot' }),
    conversations: async () => Object.keys(convs).map((id) => ({ id, updated_time: updated[id] })),
    messages: async (id) => {
      reads++;
      return { list: [...convs[id]!].reverse().slice(0, 25), cut: convs[id]!.length > 25 }; // a chat longer than can be read
    },
    send: async (to, t) => {
      sent.push({ to, text: t });
    },
  };
  return { api, sent, reads: () => reads, touch: (c: string) => (updated[c] = `${updated[c]}+`) };
}

test('parseTime handles the API offset without a colon', () => {
  assert.equal(parseTime('2026-12-07T07:39:17+0000'), Date.parse('2026-12-07T07:39:17Z'));
  assert.ok(Number.isNaN(parseTime(undefined)));
});

test('toDm: shared reel, pasted post link + note, plain note, empty post, echo', () => {
  const bot = new Set([BOT]);
  const r = toDm(reel('m1', '1', 0), bot);
  assert.equal(r.kind, 'share');
  assert.equal(r.links[0]!.url, 'https://www.instagram.com/reel/m1AAAA/');
  const p = toDm(text('m2', '1', 0, 'cute cafe https://www.instagram.com/p/DPost123ab/?img_index=2&igsh=x'), bot);
  assert.equal(p.kind, 'share');
  assert.equal(p.links[0]!.kind, 'post');
  assert.equal(p.note, 'cute cafe');
  assert.equal(toDm(text('m3', '1', 0, 'Wanaka!'), bot).kind, 'note');
  assert.equal(toDm(empty('m4', '1', 0), bot).kind, 'empty');
  assert.equal(toDm(reel('m5', BOT, 0), bot).kind, 'echo');
});

test('canReply: inside 23 h only, small clock skew ok', () => {
  assert.ok(canReply(T0, T0 + 60_000));
  assert.ok(canReply(T0 + 60_000, T0)); // 1 min in the future
  assert.ok(!canReply(T0, T0 + 24 * 3600_000));
  assert.ok(!canReply(NaN, T0));
});

test('pollOnce: unknown senders reported, known by username get linked', async () => {
  const store = await memStore();
  await store.addUser('Sam', '@User_1');
  const { api } = fakeApi({ c1: [reel('a', '1', 0)], c2: [reel('b', '2', 0)] });
  const r = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.equal(r.reels, 1);
  assert.deepEqual(r.unknown, [{ id: '2', username: 'user_2', name: null }]);
  assert.equal((await store.findUserByUsername('user_1'))?.igsid, '1');
  const row = (await store.getReelByMid('a'))!;
  assert.equal(row.sender_name, 'Sam');
  assert.equal(row.status, 'processing');
  assert.equal(row.permalink, 'https://www.instagram.com/reel/aAAAA/');
});

test('pollOnce: notes merge in both directions within 3 min, not beyond', async () => {
  const store = await memStore();
  await store.addUser('Sam', null, '1');
  const { api } = fakeApi({
    c1: [
      text('n0', '1', 0, 'before'), // joins reel r1 (sent after it)
      reel('r1', '1', 1),
      text('n1', '1', 2, 'after'), // joins r1
      text('n2', '1', 20, 'alone'), // standalone
    ],
  });
  const r = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.equal(r.notes, 3);
  assert.equal((await store.getReelByMid('r1'))!.note, 'before\nafter');
  assert.equal((await store.getReelByMid('n0'))!.status, 'skipped');
  assert.equal((await store.getReelByMid('n1'))!.status, 'skipped');
  assert.equal((await store.getReelByMid('n2'))!.status, 'new');
});

test('pollOnce: empty post gets one reply, old ones none; unchanged conversations are not re-read', async () => {
  const store = await memStore();
  await store.addUser('Alex', null, '2');
  const f = fakeApi({ c1: [empty('old', '2', -48 * 60), empty('p1', '2', 0)] });
  const r1 = await pollOnce(f.api, store, { now: () => T0 + 60_000, log: () => {} });
  assert.equal(r1.posts, 2);
  assert.equal(r1.replies, 1);
  assert.equal(r1.postReplies, 1, 'only the fresh post was asked about');
  assert.deepEqual(f.sent, [{ to: '2', text: POST_REPLY }]);
  assert.equal((await store.getReelByMid('p1'))!.kind, 'unsupported');

  await pollOnce(f.api, store, { now: () => T0 + 120_000, log: () => {} });
  assert.equal(f.reads(), 1, 'unchanged conversation is skipped');
  f.touch('c1');
  const r3 = await pollOnce(f.api, store, { now: () => T0 + 180_000, log: () => {} });
  assert.equal(f.reads(), 2);
  assert.equal(r3.replies, 0, 'never asks twice');
  assert.equal(f.sent.length, 1);
});

test('pollOnce: echoes skipped, several links in one message get <mid>#i rows', async () => {
  const store = await memStore();
  await store.addUser('Robin', null, '3');
  const two = text('m', '3', 0, 'https://www.instagram.com/reel/One11/ and https://www.instagram.com/p/Two22/');
  const { api } = fakeApi({ c1: [reel('echo', BOT, 0), two] });
  const r = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.equal(r.reels, 2);
  assert.equal((await store.getReelByMid('m'))!.kind, 'ig_reel');
  assert.equal((await store.getReelByMid('m#1'))!.kind, 'ig_post');
  assert.equal(await store.getReelByMid('echo'), null);
});

test('processPending: frames + caption → new; nothing at all → error', async () => {
  const store = await memStore();
  const u = await store.addUser('Sam', null, '1');
  const ok = (await store.insertReel({ mid: 'x', kind: 'ig_reel', status: 'processing', user_id: u.id, permalink: 'https://www.instagram.com/reel/okokok/' }))!;
  const bad = (await store.insertReel({ mid: 'y', kind: 'ig_post', status: 'processing', user_id: u.id, permalink: 'https://www.instagram.com/p/badbad/' }))!;
  const r = await processPending(
    store,
    async (url) =>
      url.includes('okokok')
        ? { frames: ['AAA', 'BBB'], caption: 'Lake Tekapo', transcript: null, via: 'yt-dlp', warnings: [] }
        : { frames: [], caption: null, transcript: null, via: 'none', warnings: ['yt-dlp: private'] },
    { log: () => {} },
  );
  assert.deepEqual(r, { done: 1, failed: 1, remaining: 0 });
  assert.equal((await store.getReel(ok.id))!.status, 'new');
  assert.equal((await store.getReel(ok.id))!.caption, 'Lake Tekapo');
  assert.equal((await store.getReel(ok.id))!.media_via, 'yt-dlp');
  assert.equal(await store.frameCount(ok.id), 2);
  assert.equal((await store.getReel(bad.id))!.status, 'error');
  assert.match((await store.getReel(bad.id))!.error!, /private/);
});

test('parseInfo: single reel and a mixed carousel', () => {
  const single = parseInfo({ description: ' Hooker Valley ', formats: [{ vcodec: 'h264' }], thumbnail: 'https://cdn/x.jpg' });
  assert.deepEqual(single, { caption: 'Hooker Valley', items: [{ index: 1, video: true, imageUrl: 'https://cdn/x.jpg' }] });
  const carousel = parseInfo({
    description: 'cap',
    entries: [
      { formats: [], thumbnails: [{ url: 'https://cdn/small.jpg', width: 100, height: 100 }, { url: 'https://cdn/big.jpg', width: 1080, height: 1350 }] },
      { formats: [{ vcodec: 'none' }, { vcodec: 'avc1' }], thumbnail: 'https://cdn/v.jpg' },
    ],
  });
  assert.deepEqual(carousel.items, [
    { index: 1, video: false, imageUrl: 'https://cdn/big.jpg' },
    { index: 2, video: true, imageUrl: 'https://cdn/v.jpg' },
  ]);
});

test('spread keeps first and last, evenly', () => {
  assert.deepEqual(spread([1, 2, 3, 4, 5, 6, 7, 8, 9], 3), [1, 5, 9]);
  assert.deepEqual(spread([1, 2], 5), [1, 2]);
});

test('parseOgCaption pulls the quoted caption out of og:description', () => {
  const html = `<meta property="og:description" content="12 likes, 3 comments - nz.travel on May 1, 2026: &quot;Roy&#039;s Peak at sunrise &#x1F304;&quot;." />`;
  assert.equal(parseOgCaption(html), "Roy's Peak at sunrise 🌄");
  assert.equal(parseOgCaption('<meta property="og:title" content="Just text">'), 'Just text');
  assert.equal(parseOgCaption('<html></html>'), null);
});

test('needsRefresh: under 50 days left, unknown expiry never', () => {
  assert.ok(needsRefresh(new Date(T0 + 40 * 86400_000).toISOString(), T0));
  assert.ok(!needsRefresh(new Date(T0 + 59 * 86400_000).toISOString(), T0));
  assert.ok(!needsRefresh(undefined, T0));
});

test('pollOnce with replies off: counts, never sends', async () => {
  const store = await memStore();
  await store.addUser('Alex', null, '2');
  const f = fakeApi({ c1: [empty('p1', '2', 0)] });
  const r = await pollOnce(f.api, store, { now: () => T0, log: () => {}, replies: false });
  assert.equal(r.wouldReply, 1);
  assert.equal(f.sent.length, 0);
});

test('pollOnce: a chat with an unknown sender stays unread until they are added, then their old DMs come in', async () => {
  const store = await memStore();
  await store.addUser('Sam', 'user_1');
  const { api, reads } = fakeApi({ c1: [reel('a', '1', 0)], c2: [reel('b', '2', 0), text('n', '2', 1, 'Wanaka!')] });
  const first = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.equal(first.reels, 1);
  assert.deepEqual(first.unknown.map((u) => u.username), ['user_2']);
  const again = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.equal(again.conversationsRead, 1, 'c2 is read again, c1 is not');
  assert.equal(reads(), 3);
  await store.addUser('Alex', 'user_2');
  const after = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.equal(after.reels, 1, "Alex's earlier reel is picked up");
  assert.equal(after.notes, 1);
  assert.equal(after.conversationsRead, 2, 'add-user forgot the seen marks');
  const quiet = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.equal(quiet.conversationsRead, 0);
});

test('pollOnce: a message that fails is retried on the next pull', async () => {
  const store = await memStore();
  await store.addUser('Sam', 'user_1');
  const { api } = fakeApi({ c1: [reel('a', '1', 0), reel('b', '1', 5)] });
  const insert = store.insertReel.bind(store);
  let fail = true;
  store.insertReel = async (row) => {
    if (fail && row.mid === 'b') throw new Error('disk full');
    return insert(row);
  };
  const first = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.equal(first.reels, 1);
  fail = false;
  const second = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.equal(second.conversationsRead, 1, 'the chat was not marked seen');
  assert.equal(second.reels, 1, 'the failed message is stored now');
});

test('pollOnce: more new messages than could be read is reported as a possible gap', async () => {
  const store = await memStore();
  await store.addUser('Sam', 'user_1');
  const msgs = [reel('a0', '1', 0)];
  const { api, touch } = fakeApi({ c1: msgs });
  await pollOnce(api, store, { now: () => T0, log: () => {} });
  for (let i = 1; i <= 30; i++) msgs.push(text(`t${i}`, '1', 10 + i * 5, `note ${i}`));
  touch('c1');
  const r = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.deepEqual(r.gaps, ['user_1']);
});

test('graphInbox reads a chat back to the last pull, or to its start; only a message too old to read is a gap', async () => {
  const { GraphClient } = await import('../lib/local/instagram.js');
  const { graphInbox } = await import('../lib/local/channels/instagram.js');
  const day = (n: number) => new Date(Date.parse('2026-12-20T10:00:00Z') - n * 86_400_000).toISOString().replace('.000Z', '+0000');
  const all = Array.from({ length: 77 }, (_, i) => ({ id: `m${i}`, created_time: day(i) })); // newest first
  let calls = 0, fail = '';
  const fetchImpl = async (url: string) => {
    const u = new URL(url), at = Number(u.searchParams.get('after') ?? 0);
    calls++;
    if (at && fail) return Response.json({ error: { message: fail, code: 4 } }, { status: 400 });
    return Response.json({ data: all.slice(at, at + 25), paging: { cursors: { after: String(at + 25) }, ...(at + 25 < all.length ? { next: 'https://next' } : {}) } });
  };
  const read = async (since?: string) => { calls = 0; const r = await graphInbox(new GraphClient('t', { minIntervalMs: 0, fetchImpl })).messages('c1', since); return [r.list.length, r.cut, calls]; };
  assert.deepEqual(await read(), [77, false, 4], 'a new chat: all of it');
  assert.deepEqual(await read(day(3)), [25, false, 1], 'a few new ones: one call');
  assert.deepEqual(await read(day(30)), [50, false, 2], '30 new ones: none is missed');
  fail = 'This message has been deleted';
  assert.deepEqual(await read(), [25, true, 2]);
  fail = 'Application request limit reached';
  await assert.rejects(read(), /limit/, 'the next pull tries again');
});

test('graphInbox reads every page of chats, not only the first 50', async () => {
  const { GraphClient } = await import('../lib/local/instagram.js');
  const { graphInbox } = await import('../lib/local/channels/instagram.js');
  const asked: string[] = [];
  const fetchImpl = async (url: string) => {
    const u = new URL(url);
    asked.push(u.searchParams.get('after') ?? '-');
    const after = u.searchParams.get('after');
    if (!after) return Response.json({ data: [{ id: 'c1' }, { id: 'c2' }], paging: { cursors: { after: 'A' }, next: 'https://next' } });
    if (after === 'A') return Response.json({ data: [{ id: 'c3' }], paging: { cursors: { after: 'B' } } }); // no `next`: last page
    throw new Error('read past the last page');
  };
  const api = graphInbox(new GraphClient('t', { minIntervalMs: 0, fetchImpl }));
  assert.deepEqual((await api.conversations()).map((c) => c.id), ['c1', 'c2', 'c3']);
  assert.deepEqual(asked, ['-', 'A']);
});

test('Instagram in the background: the friend who shared a post hears back without an Update, and only once', async () => {
  const s = await memStore();
  await s.addUser('Ann', 'user_1', '1');
  const now = new Date().toISOString();
  const f = fakeApi({ c1: [{ ...empty('m1', '1', 0), created_time: now }, { ...reel('m2', '1', 0), created_time: now }], c2: [{ ...text('m3', '2', 0, 'hi'), created_time: now }] });
  assert.equal(instagram.background, true);
  const def = { ...instagram, open: async () => { const c = instagramChannel(f.api); return { ...c, async *fetch(x: any) { await new Promise((r) => setTimeout(r, 20)); yield* c.fetch(x); } }; } };
  const use = (fn: any) => fn(s);
  await Promise.all([collect(use, () => {}, [def]), collect(use, () => {}, [def])]); // two copies of the server
  await collect(use, () => {}, [def]);
  assert.deepEqual(f.sent.map((x) => x.to).sort(), ['1', '2'], 'the link asked of one, the name of the other');
  const r = await takeCollected(s);
  assert.deepEqual([r.reels, r.posts, r.postReplies, r.unknown.length], [1, 1, 1, 1], 'the next Update tells');
});

const media = () => ({ frames: ['F'], caption: 'c', transcript: null, via: 'yt-dlp' as const, warnings: [] });
const waiting = async (codes: string[]) => {
  const s = await memStore();
  for (const c of codes) await s.insertReel({ mid: c, kind: 'ig_reel', status: 'processing', permalink: `https://www.instagram.com/reel/${c}/` });
  return s;
};

test('a reel skipped while it downloads stays skipped, whether the download works or fails', async () => {
  const s = await waiting(['works', 'fails']);
  const r = await processPending(s, async (url) => {
    await s.execute(`update reels set status = 'skipped' where permalink = '${url}'`); // Skip in the inbox
    if (url.includes('fails')) throw new Error('gone');
    return media();
  }, { log: () => {} });
  assert.deepEqual((await s.listReels()).map((x) => [x.status, x.error]), [['skipped', null], ['skipped', null]]);
  assert.equal((await s.execute('select count(*)::int as n from reel_frames'))[0]!.n, 0, 'nor are its frames stored');
  assert.deepEqual(r, { done: 0, failed: 0, remaining: 0 });
});

test('two pulls at once download each reel once; a reservation of a process that died is free again', async () => {
  const s = await waiting(['a', 'b', 'c']);
  const seen: string[] = [];
  const get = async (url: string) => { seen.push(url); await new Promise((r) => setTimeout(r, 20)); return media(); };
  const [x, y] = await Promise.all([processPending(s, get, { log: () => {}, pollMs: 5 }), processPending(s, get, { log: () => {}, pollMs: 5 })]);
  assert.equal(seen.length, 3);
  assert.deepEqual([x.done, y.done, x.remaining, y.remaining], [3, 3, 0, 0], 'each waits for what the other downloads, and reports it ready');
  assert.equal((await s.listKv('fetch:')).length, 0, 'reservations are given back');

  await s.execute(`update reels set status = 'processing'`);
  const [first] = await s.listReels();
  await s.setKv(`fetch:${first!.id}`, `99999999-gone ${Date.now()}`); // the app was quit halfway
  assert.equal((await processPending(s, get, { log: () => {} })).done, 3);
});

test('a pull that reaches the other server copy mid-download keeps the reel in `remaining` until it is ready', async () => {
  const s = await waiting(['slow']);
  const [r] = await s.listReels();
  const lease = (await s.takeLease(`fetch:${r!.id}`, 60_000))!; // the other copy is downloading it
  let t = 0;
  const now = () => (t += 20_000); // a minute passes in three looks
  // Still going when this pull gives up waiting: not "nothing left".
  const early = await processPending(s, async () => media(), { log: () => {}, now, pollMs: 1 });
  assert.deepEqual([early.done, early.remaining], [0, 1]);
  // The other copy finishes while this one waits: reported ready, not downloaded twice.
  let calls = 0;
  setTimeout(async () => { await s.execute(`update reels set status = 'new' where id = '${r!.id}'`); await s.freeLease(`fetch:${r!.id}`, lease); }, 30);
  const later = await processPending(s, async () => (calls++, media()), { log: () => {}, pollMs: 5 });
  assert.deepEqual([later.done, later.remaining, calls], [1, 0, 0]);
});

test('downloads run side by side, up to `parallel`', async () => {
  const s = await waiting(['a', 'b', 'c', 'd']);
  let now = 0, most = 0;
  const r = await processPending(s, async () => {
    most = Math.max(most, ++now);
    await new Promise((ok) => setTimeout(ok, 20));
    now--;
    return media();
  }, { parallel: 2, log: () => {} });
  assert.deepEqual([most, r.done, r.remaining], [2, 4, 0]);
});
