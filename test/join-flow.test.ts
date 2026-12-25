import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { botLinks } from '../lib/local/channels/index.js';
import { instagram, type InboxApi } from '../lib/local/channels/instagram.js';
import { pollOnce } from '../lib/local/fetcher.js';
import { JOIN_WELCOME, joinAsk, joinNamed, nameFrom, type ApiMessage } from '../lib/local/inbox.js';
import { saveChanges } from '../lib/local/map-api.js';
import type { Store } from '../lib/local/store.js';
import { memStore } from './helpers/mem-store.js';
import { BASICS } from './helpers/map-page.js';
import { loadSrc } from '../artifact/tools/load-src.mjs';

// Someone not in users DMs the bot: the bot asks their name once, their answer is kept, and the map's
// Accept (artifact/src/store/people-trips.js) adds them so the next pull stores what they sent. Ignore keeps them out for good.
const BOT = '17841400000000001';
const T0 = Date.parse('2026-12-07T10:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString().replace('.000Z', '+0000');
const reel = (id: string, from: string, min: number): ApiMessage => ({
  id, created_time: at(min), from: { id: from, username: 'finn.ig' }, message: '',
  shares: { data: [{ link: `https://www.instagram.com/reel/${id}AAAA/` }] },
});
const text = (id: string, from: string, min: number, message: string): ApiMessage => ({ id, created_time: at(min), from: { id: from, username: 'finn.ig' }, message });

function fakeApi(msgs: ApiMessage[]) {
  const sent: { to: string; text: string }[] = [];
  let v = 1;
  const api: InboxApi = {
    me: async () => ({ ids: [BOT], username: 'bot' }),
    conversations: async () => [{ id: 'c1', updated_time: `v${v}` }],
    messages: async () => ({ list: [...msgs].reverse(), cut: false }),
    send: async (to, t) => { sent.push({ to, text: t }); },
  };
  return { api, sent, msgs, touch: () => v++ };
}

function mapOps(s: Store, state: any) {
  return loadSrc([...BASICS, 'store/people-trips.js'], { state, write: (c: any) => saveChanges(s, c), uuid4: randomUUID, IGSID_RE: /^[0-9]{1,30}$/ });
}

test('nameFrom: plain names and short intros, not sentences or links', () => {
  assert.equal(nameFrom('finn'), 'Finn');
  assert.equal(nameFrom("Hi! I'm Finn de Vries 👋"), 'Finn de Vries');
  assert.equal(nameFrom('Hoi, ik ben Vera.'), 'Vera');
  assert.equal(nameFrom('check this out https://instagram.com/reel/x'), null);
  assert.equal(nameFrom('we should totally go here next summer with everyone'), null);
  for (const t of ['What is this?', 'who is this', 'ok', 'Yes!', 'thanks', 'Cool 😀', 'no thanks']) assert.equal(nameFrom(t), null, t);
  assert.equal(nameFrom('Noa'), 'Noa');
  assert.equal(nameFrom('Yesim'), 'Yesim');
});

test('join flow: ask once, keep the name, Accept stores their earlier reels', async () => {
  const s = await memStore();
  await s.addUser('Tom', 'tom', '9');
  const f = fakeApi([reel('r1', '2', 0)]);
  const now = { t: T0 + 5 * 60_000 };
  const poll = () => pollOnce(f.api, s, { now: () => now.t, log: () => {} });

  let r = await poll();
  assert.equal(r.newRequests, 1);
  assert.deepEqual(f.sent, [{ to: '2', text: joinAsk('a reel or TikTok') }]);
  assert.deepEqual(r.unknown, [{ id: '2', username: 'finn.ig', name: null }]);
  assert.equal(await s.getReelByMid('r1'), null, 'nothing stored before Accept');

  // They answer; the next pull keeps the name and does not ask again.
  now.t = T0 + 20 * 60_000;
  f.msgs.push(text('t1', '2', 15, "I'm Finn"));
  f.touch();
  r = await poll();
  assert.deepEqual(f.sent.slice(1), [{ to: '2', text: joinNamed('Finn') }], 'they hear that the owner still has to let them in');
  f.touch();
  await poll();
  assert.equal(f.sent.length, 2, 'said once');
  assert.equal(r.newRequests, 0);
  assert.equal((await s.joinRequest('2'))?.name, 'Finn');

  // Accept in the map (its own SQL), then the next pull stores the reel they sent before.
  const state: any = { users: [{ id: 'x', name: 'Tom', slot: 1 }], requests: (await s.listJoinRequests()).map((q) => ({ ...q })) };
  await mapOps(s, state).acceptRequest(state.requests[0], 'Finn');
  const u = (await s.findUserByIgsid('2'))!;
  assert.equal(u.name, 'Finn');
  assert.equal(u.slot, 2);
  assert.equal(u.ig_username, 'finn.ig');
  assert.equal(await s.joinRequest('2'), null);
  r = await poll();
  assert.equal(r.reels, 1);
  assert.equal(r.notes, 0, 'the message with their name is not a note about a place');
  assert.equal((await s.getReelByMid('r1'))?.user_id, u.id);
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(f.sent.slice(2), [{ to: '2', text: JOIN_WELCOME }], 'and that they are in');
  f.touch();
  await poll();
  assert.equal(f.sent.length, 3, 'also once');
  assert.deepEqual((await s.listKv('join_last:')).concat(await s.listKv('welcome:')), []);
});

test('welcome: not when Accept comes too late to answer, not for a second account, tried again when sending fails', async () => {
  const s = await memStore();
  const f = fakeApi([reel('r1', '2', 0)]);
  const poll = (h: number) => pollOnce(f.api, s, { now: () => T0 + h * 3600_000, log: () => {} });
  const accept = (igsid: string) => saveChanges(s, [{ type: 'accept_join', user_id: crypto.randomUUID(), igsid, name: 'Finn' }]);
  await poll(1);
  await accept('2');
  await poll(30);
  assert.deepEqual([f.sent.length, (await s.listKv('welcome:')).length], [1, 0]);

  f.msgs.push(reel('r2', '3', 30 * 60));
  f.touch();
  await poll(31);
  await saveChanges(s, [{ type: 'link_join', user_id: (await s.findUserByIgsid('2'))!.id, igsid: '3' }]);
  await poll(31);
  assert.equal(f.sent.length, 2, 'only the two questions for a name');

  f.msgs.push(reel('r3', '4', 31 * 60));
  f.touch();
  await poll(32);
  await accept('4');
  const send = f.api.send;
  f.api.send = async () => { throw new Error('offline'); };
  await poll(32);
  f.api.send = send;
  await poll(33);
  assert.deepEqual(f.sent.at(-1), { to: '4', text: JOIN_WELCOME });
});

test("the bot's first message: short, the owner's name and the GitHub link only when asked for", () => {
  const plain = joinAsk('a reel', undefined, false), full = joinAsk('a reel', 'Robin', true);
  assert.match(plain, /I'm a travel bot[\s\S]*plan your next trip[\s\S]*Know the owner\? Reply with your first name/);
  assert.doesNotMatch(plain, /github/);
  assert.match(full, /I'm Robin's travel bot[\s\S]*Know Robin\?[\s\S]*github\.com\/ThymoFieten\/Clip2Trip$/);
  for (const t of [joinAsk('a reel', 'x'.repeat(40), true), JOIN_WELCOME, joinNamed('x'.repeat(40))]) assert.ok(Buffer.byteLength(t) < 1000, "Instagram's limit");
  for (const t of [JOIN_WELCOME, joinNamed('Finn')]) assert.match(t, /reels and TikToks/);
});

test('the invite link: also on an install that knew its bot before the name was kept', async () => {
  const s = await memStore();
  await s.setKv('bot_ids', BOT);
  const f = fakeApi([]);
  assert.deepEqual(await botLinks(s, [instagram]), []);
  const me = f.api.me;
  f.api.me = async () => { throw new Error('offline'); };
  await pollOnce(f.api, s, { log: () => {} });
  f.api.me = me;
  await pollOnce(f.api, s, { log: () => {} });
  assert.deepEqual(await botLinks(s, [instagram]), [{ channel: 'Instagram', username: 'bot', link: 'https://ig.me/m/bot' }]);
});

test('join flow: too old to ask, ignored people are never reported and their chat counts as read', async () => {
  const s = await memStore();
  const f = fakeApi([reel('r1', '2', 0)]);
  let r = await pollOnce(f.api, s, { now: () => T0 + 30 * 3600_000, log: () => {} });
  assert.equal(f.sent.length, 0, 'outside the reply window');
  assert.equal(r.unknown.length, 1);

  const state: any = { users: [], requests: (await s.listJoinRequests()).map((q) => ({ ...q })) };
  await mapOps(s, state).setRequestStatus(state.requests[0], 'ignored');
  f.touch();
  r = await pollOnce(f.api, s, { now: () => T0 + 31 * 3600_000, log: () => {} });
  assert.deepEqual(r.unknown, []);
  assert.equal(r.conversationsRead, 1);
  r = await pollOnce(f.api, s, { now: () => T0 + 32 * 3600_000, log: () => {} });
  assert.equal(r.conversationsRead, 0, 'marked seen: not read again');
});

test('dry run counts the ask without sending; add-user removes the request', async () => {
  const s = await memStore();
  const f = fakeApi([reel('r1', '2', 0)]);
  const r = await pollOnce(f.api, s, { now: () => T0, log: () => {}, replies: false });
  assert.equal(r.wouldReply, 1);
  assert.equal(f.sent.length, 0);
  await s.addUser('Finn', 'Finn.IG');
  assert.equal(await s.joinRequest('2'), null);
});
