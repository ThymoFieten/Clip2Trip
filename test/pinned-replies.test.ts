import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PIN_REPLIES_KEY, pinnedText, sendPinnedReplies, startPinnedReplies } from '../lib/local/pinned.js';
import { memStore } from './helpers/mem-store.js';

const NOW = Date.parse('2026-12-13T12:00:00Z');
const ago = (h: number) => new Date(NOW - h * 3600_000).toISOString();

async function setup() {
  const store = await memStore();
  const sam = await store.addUser('Sam', null, '111');
  const alex = await store.addUser('Alex', null, '222');
  let n = 0;
  const reel = async (who: { id: string; igsid: string | null }, hoursAgo: number, status: string, places: string[]) => {
    const r = (await store.insertReel({
      mid: `m${n++}`, kind: 'ig_reel', status: 'new', user_id: who.id, sender_id: who.igsid, received_at: ago(hoursAgo),
    }))!;
    await store.execute(`update reels set status = '${status}' where id = '${r.id}'`);
    for (const [i, p] of places.entries())
      await store.execute(`insert into pins (reel_id, place_name, lat, lng, created_at) values ('${r.id}', '${p.replace(/'/g, "''")}', -45, 168, now() + interval '${i} ms')`);
    return r;
  };
  const sent: { to: string; text: string }[] = [];
  const send = async (to: string, text: string) => void sent.push({ to, text });
  return { store, sam, alex, reel, sent, send };
}

test('pinnedText: one place, a few, many', () => {
  assert.equal(pinnedText(['Milford Sound']), '📍 Pinned on the map: Milford Sound');
  assert.equal(pinnedText(['A', 'B', 'C']), '📍 Pinned 3 places on the map: A, B and C');
  assert.equal(pinnedText(['A', 'B', 'C', 'D', 'E', 'F', 'G']), '📍 Pinned 7 places on the map: A, B, C, D, E and 2 more');
});

test('first run marks what is already pinned and sends nothing', async () => {
  const { store, sam, reel, sent, send } = await setup();
  await reel(sam, 1, 'placed', ['Milford Sound']);
  assert.deepEqual(await sendPinnedReplies(store, send, { now: () => NOW }), { sent: 0, reels: 0, failed: 0 });
  assert.equal(sent.length, 0);
  await sendPinnedReplies(store, send, { now: () => NOW });
  assert.equal(sent.length, 0, 'the old reel stays untold');
});

test('baseline at server start: old reels stay quiet, reels placed afterwards are told', async () => {
  const { store, sam, reel, sent, send } = await setup();
  await reel(sam, 2, 'placed', ['Old place']);
  await startPinnedReplies(store, NOW - 3600_000);
  await startPinnedReplies(store, NOW); // the second server copy: no-op
  await reel(sam, 1, 'placed', ['Milford Sound']);
  assert.deepEqual(await sendPinnedReplies(store, send, { now: () => NOW }), { sent: 1, reels: 1, failed: 0 });
  assert.deepEqual(sent, [{ to: '111', text: '📍 Pinned on the map: Milford Sound' }]);
});

test('one message per sender, only placed reels inside the window, each reel once', async () => {
  const { store, sam, alex, reel, sent, send } = await setup();
  await sendPinnedReplies(store, send, { now: () => NOW }); // first run
  await reel(sam, 2, 'placed', ['Milford Sound', 'Key Summit']);
  await reel(sam, 1, 'placed', ['Te Anau', 'milford sound']);
  await reel(sam, 1, 'unplaced', ['Somewhere']);
  await reel(sam, 30, 'placed', ['Too old']);
  await reel(alex, 3, 'placed', ['Cathedral Cove']);
  const r = await sendPinnedReplies(store, send, { now: () => NOW });
  assert.deepEqual(r, { sent: 2, reels: 3, failed: 0 });
  assert.deepEqual(sent.sort((a, b) => a.to.localeCompare(b.to)), [
    { to: '111', text: '📍 Pinned 3 places on the map: Milford Sound, Key Summit and Te Anau' },
    { to: '222', text: '📍 Pinned on the map: Cathedral Cove' },
  ]);
  await sendPinnedReplies(store, send, { now: () => NOW });
  assert.equal(sent.length, 2, 'told reels are not told again');
});

test('a failed send is tried again; off sends nothing', async () => {
  const { store, sam, reel, sent, send } = await setup();
  await sendPinnedReplies(store, send, { now: () => NOW });
  await reel(sam, 1, 'placed', ['Milford Sound']);
  const r = await sendPinnedReplies(store, async () => { throw new Error('window closed'); }, { now: () => NOW, log: () => {} });
  assert.deepEqual(r, { sent: 0, reels: 0, failed: 1 });
  await store.setKv(PIN_REPLIES_KEY, 'off');
  await sendPinnedReplies(store, send, { now: () => NOW });
  assert.equal(sent.length, 0);
  await store.setKv(PIN_REPLIES_KEY, 'on');
  await sendPinnedReplies(store, send, { now: () => NOW });
  assert.equal(sent.length, 1);
});
