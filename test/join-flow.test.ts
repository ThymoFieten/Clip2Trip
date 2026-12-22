import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InboxApi } from '../lib/local/channels/instagram.js';
import { pollOnce } from '../lib/local/fetcher.js';
import { JOIN_ASK, nameFrom, type ApiMessage } from '../lib/local/inbox.js';
import { saveChanges } from '../lib/local/map-api.js';
import type { Store } from '../lib/local/store.js';
import { memStore } from './helpers/mem-store.js';
import { BASE, slice } from './helpers/map-page.js';

// Someone not in users DMs the bot: the bot asks their name once, their answer is kept, and the map's
// Accept (artifact/map.html) adds them so the next pull stores what they sent. Ignore keeps them out for good.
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
  const code =
    BASE + 'const uuid4 = () => crypto.randomUUID(); const IGSID_RE = /^[0-9]{1,30}$/;' +
    slice('// People: someone who DMed the bot', '// Trips: a trip follows') +
    '; return { acceptRequest, setRequestStatus };';
  return new Function('state', 'write', code)(state, (c: any) => saveChanges(s, c));
}

test('nameFrom: plain names and short intros, not sentences or links', () => {
  assert.equal(nameFrom('finn'), 'Finn');
  assert.equal(nameFrom("Hi! I'm Finn de Vries 👋"), 'Finn de Vries');
  assert.equal(nameFrom('Hoi, ik ben Vera.'), 'Vera');
  assert.equal(nameFrom('check this out https://instagram.com/reel/x'), null);
  assert.equal(nameFrom('we should totally go here next summer with everyone'), null);
});

test('join flow: ask once, keep the name, Accept stores their earlier reels', async () => {
  const s = await memStore();
  await s.addUser('Tom', 'tom', '9');
  const f = fakeApi([reel('r1', '2', 0)]);
  const now = { t: T0 + 5 * 60_000 };
  const poll = () => pollOnce(f.api, s, { now: () => now.t, log: () => {} });

  let r = await poll();
  assert.equal(r.newRequests, 1);
  assert.deepEqual(f.sent, [{ to: '2', text: JOIN_ASK }]);
  assert.deepEqual(r.unknown, [{ id: '2', username: 'finn.ig', name: null }]);
  assert.equal(await s.getReelByMid('r1'), null, 'nothing stored before Accept');

  // They answer; the next pull keeps the name and does not ask again.
  now.t = T0 + 20 * 60_000;
  f.msgs.push(text('t1', '2', 15, "I'm Finn"));
  f.touch();
  r = await poll();
  assert.equal(f.sent.length, 1);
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
  assert.equal((await s.getReelByMid('r1'))?.user_id, u.id);
  assert.deepEqual(r.unknown, []);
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
