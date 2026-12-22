import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PullRounds, type PullResult } from '../lib/local/app.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const res = (p: Partial<PullResult>): PullResult => ({
  conversationsRead: 0, reels: 0, notes: 0, posts: 0, postReplies: 0, replies: 0, wouldReply: 0, newRequests: 0,
  mediaReady: 0, mediaFailed: 0, unknown: [], gaps: [], remaining: 0, ...p,
});

/** A pull whose steps the test releases one by one. */
function controlled() {
  let step: (() => void) | null = null;
  const next = () => new Promise<void>((r) => (step = r));
  let runs = 0;
  const run = async (onProgress: (r: PullResult) => void) => {
    runs++;
    await next(); // reading DMs
    onProgress(res({ reels: 3, unknown: ['ann'], remaining: 3 }));
    await next(); // first download
    onProgress(res({ reels: 3, unknown: ['ann'], mediaReady: 1, remaining: 2 }));
    await next(); // the other two
    return res({ reels: 3, unknown: ['ann'], mediaReady: 2, mediaFailed: 1, remaining: 0 });
  };
  return { run, release: () => step?.(), runs: () => runs };
}

test('a slow pull is spread over several calls; the counts add up to the whole pull', async () => {
  const c = controlled();
  const rounds = new PullRounds(c.run, 30);

  let r = await rounds.next(); // still reading DMs
  assert.deepEqual([r.running, r.reels, r.remaining], [true, 0, 1]);

  c.release();
  await sleep(5);
  r = await rounds.next();
  assert.deepEqual([r.running, r.reels, r.unknown, r.mediaReady, r.remaining], [true, 3, ['ann'], 0, 3]);

  c.release();
  await sleep(5);
  r = await rounds.next();
  assert.deepEqual([r.running, r.reels, r.unknown, r.mediaReady, r.remaining], [true, 0, [], 1, 2], 'only what is new since the last answer');

  const last = rounds.next();
  c.release();
  r = await last;
  assert.deepEqual([r.running, r.reels, r.mediaReady, r.mediaFailed, r.remaining], [false, 0, 1, 1, 0], 'answers as soon as the pull ends');
  assert.equal(c.runs(), 1, 'every call joined the same pull');

  const again = rounds.next(); // the next Update starts a new pull
  await sleep(5);
  assert.equal(c.runs(), 2);
  c.release(), await sleep(5), c.release(), await sleep(5), c.release();
  await again;
});

test('a pull that finished while nobody waited is reported by the next call, which also pulls afresh', async () => {
  let runs = 0;
  const rounds = new PullRounds(async (onProgress) => {
    runs++;
    if (runs === 1) {
      onProgress(res({ reels: 1, remaining: 1 }));
      await sleep(40);
      return res({ reels: 1, mediaReady: 1 });
    }
    return res({ notes: 2 });
  }, 10);
  const first = await rounds.next(); // map closed after this answer
  assert.deepEqual([first.running, first.reels], [true, 1]);
  await sleep(60);
  const r = await rounds.next();
  assert.equal(runs, 2);
  assert.deepEqual([r.running, r.reels, r.mediaReady, r.notes, r.remaining], [false, 0, 1, 2, 0]);
});

test('an error reaches the call that waits for it; the next call starts again', async () => {
  let runs = 0;
  const rounds = new PullRounds(async () => {
    if (++runs === 1) throw new Error('No bot token yet');
    return res({ reels: 1 });
  }, 50);
  await assert.rejects(rounds.next(), /No bot token/);
  const r = await rounds.next();
  assert.deepEqual([r.running, r.reels], [false, 1]);
});

test('a fast pull answers at once, with the whole result', async () => {
  const rounds = new PullRounds(async () => res({ reels: 2, mediaReady: 2, gaps: ['bob'] }), 10_000);
  const t = Date.now();
  const r = await rounds.next();
  assert.ok(Date.now() - t < 1000);
  assert.deepEqual([r.running, r.reels, r.mediaReady, r.gaps, r.remaining], [false, 2, 2, ['bob'], 0]);
});
