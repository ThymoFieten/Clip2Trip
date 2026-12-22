import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { SharedStore, Store, StoreBusyError, openStoreWaiting, type UseStore } from '../lib/local/store.js';
import type { InboxApi } from '../lib/local/channels/instagram.js';
import { pollOnce, processPending } from '../lib/local/fetcher.js';
import { geocode } from '../lib/local/geocode.js';
import { travelTime } from '../lib/local/plan.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = () => join(mkdtempSync(join(tmpdir(), 'reels-shared-')), 'pg');

/** Another process that opens the database, says "open", holds it for `ms`, then closes. */
function holder(dir: string, ms: number): Promise<{ done: Promise<void> }> {
  const storeUrl = pathToFileURL(join(import.meta.dirname, '../lib/local/store.ts')).href;
  const code = `const { Store } = await import(${JSON.stringify(storeUrl)});
    const s = await Store.open(${JSON.stringify(dir)}); console.log('open');
    await new Promise((r) => setTimeout(r, ${ms})); await s.close();`;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', 'tsx', '--input-type=module', '-e', code], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const done = new Promise<void>((res, rej) => child.on('exit', (c) => (c === 0 ? res() : rej(new Error(`holder exited ${c}`)))));
  return new Promise((res, rej) => {
    child.stdout.on('data', (d) => String(d).includes('open') && res({ done }));
    done.catch(rej);
  });
}

test('SharedStore: one open store for overlapping calls, closed (lock gone) after idle, reopened on next use', async () => {
  const dir = tmp();
  const shared = new SharedStore(dir, { idleMs: 100 });
  const seen = new Set<Store>();
  await Promise.all([1, 2, 3].map(() => shared.use(async (s) => (seen.add(s), sleep(20)))));
  assert.equal(seen.size, 1);
  assert.ok(existsSync(`${dir}.lock`));
  await sleep(300);
  assert.ok(!existsSync(`${dir}.lock`), 'lock released after idle');
  await shared.use((s) => s.execute('create table t (x int); insert into t values (1)'));
  assert.deepEqual(await shared.use((s) => s.query('select x from t')), [{ x: 1 }]);
  await shared.release();
  assert.ok(!existsSync(`${dir}.lock`));
  rmSync(dir, { recursive: true, force: true });
});

test('a database held by another process: Store.open says busy, SharedStore waits for it', async () => {
  const dir = tmp();
  const h = await holder(dir, 1500);
  assert.match(readFileSync(`${dir}.lock`, 'utf8'), /^\d+$/);
  await assert.rejects(Store.open(dir), StoreBusyError);
  await assert.rejects(openStoreWaiting(dir, 200, 50), StoreBusyError);
  const asleep = new Date(Date.now() - 10 * 60_000);
  utimesSync(`${dir}.lock`, asleep, asleep);
  await assert.rejects(Store.open(dir), StoreBusyError, 'no heartbeat for 10 minutes, but the process lives: its writes would be lost');
  const shared = new SharedStore(dir, { idleMs: 50 });
  const t = Date.now();
  const rows = await shared.use((s) => s.query('select 1 as one'));
  assert.deepEqual(rows, [{ one: 1 }]);
  assert.ok(Date.now() - t > 500, 'waited for the other process');
  await h.done;
  await shared.release();
  rmSync(dir, { recursive: true, force: true });
});

test('a lock left by a dead process is taken over', async () => {
  const dir = tmp();
  const s0 = await Store.open(dir);
  await s0.close();
  const { writeFileSync } = await import('node:fs');
  writeFileSync(`${dir}.lock`, '999999');
  const s = await Store.open(dir);
  assert.equal(readFileSync(`${dir}.lock`, 'utf8'), String(process.pid));
  await s.close();
  rmSync(dir, { recursive: true, force: true });
});

test('processPending through SharedStore: the database is free while a download runs, and the download gets a deadline', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reels-pp-')) + '/db';
  const shared = new SharedStore(dir, { idleMs: 10 });
  await shared.use((s) => s.insertReel({ mid: 'a', kind: 'ig_reel', status: 'processing', permalink: 'https://www.instagram.com/reel/aaaaaa/' }));
  let lockedDuringDownload: boolean | null = null;
  let gotDeadline: number | undefined;
  const r = await processPending((fn) => shared.use(fn), async (_url, o) => {
    gotDeadline = o?.deadline;
    await new Promise((res) => setTimeout(res, 80));
    lockedDuringDownload = existsSync(`${dir}.lock`);
    return { frames: ['F'], caption: 'c', transcript: null, via: 'yt-dlp', warnings: [] };
  }, { deadline: Date.now() + 1_000, log: () => {} });
  assert.deepEqual(r, { done: 1, failed: 0, remaining: 0 });
  assert.equal(lockedDuringDownload, false, 'lock released while downloading');
  assert.ok(gotDeadline && gotDeadline >= Date.now() + 50_000, 'at least MIN_FETCH_MS even near the end of the round');
  assert.equal((await shared.use((s) => s.listReels('new'))).length, 1);
  await shared.release();
});

test('pull, geocode and travel_time through SharedStore: the database is free during every web call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reels-net-')) + '/db';
  const shared = new SharedStore(dir, { idleMs: 10 });
  const use: UseStore = (fn) => shared.use(fn);
  const locked: string[] = [];
  /** A web call: takes longer than the idle close, then notes whether the lock file is still there. */
  const web = async <T>(what: string, v: T): Promise<T> => {
    await sleep(60);
    if (existsSync(`${dir}.lock`)) locked.push(what);
    return v;
  };
  const T = Date.parse('2026-12-09T10:00:00Z');
  const msg = (id: string, from: string) => ({ id, created_time: new Date(T).toISOString(), from: { id: from, username: `u${from}` }, message: '', is_unsupported: false });
  await shared.use((s) => s.addUser('Sam', null, '1'));
  const sent: string[] = [];
  const api: InboxApi = {
    me: () => web('me', { ids: ['bot'], username: 'bot' }),
    conversations: () => web('conversations', [{ id: 'c1', updated_time: 'v1' }, { id: 'c2', updated_time: 'v1' }]),
    messages: (id) => web(`messages ${id}`, { list: id === 'c1' ? [msg('p1', '1')] : [msg('j1', '2'), msg('j2', '2')], cut: false }),
    send: async (to) => void (await web(`send ${to}`, sent.push(to))),
  };
  const r = await pollOnce(api, use, { now: () => T, log: () => {} });
  assert.equal(r.posts, 1);
  assert.equal(r.replies, 2, 'the post reply and one name question (not one per message)');
  assert.deepEqual(sent.sort(), ['1', '2']);
  assert.equal(await shared.use((s) => s.getKv('replied:p1')), new Date(T).toISOString(), 'sent replies are recorded afterwards');
  assert.ok((await shared.use((s) => s.joinRequest('2')))?.asked_at);

  const osm = [{ name: 'Roys Peak', display_name: 'Roys Peak, NZ', lat: '-44.6', lon: '169.0', category: 'natural', type: 'peak', address: { country_code: 'nz' } }];
  const hits = await geocode(use, 'Roys Peak', 'NZ', () => web('nominatim', new Response(JSON.stringify(osm))));
  assert.equal(hits[0]!.name, 'Roys Peak');
  assert.equal((await geocode(use, 'roys peak', 'nz', () => { throw new Error('should be cached'); }))[0]!.name, 'Roys Peak');

  const pts = [{ lat: -36.85, lng: 174.76 }, { lat: -36.83, lng: 175.79 }, { lat: -36.85, lng: 174.76 }];
  const route = () => web('osrm', new Response(JSON.stringify({ code: 'Ok', routes: [{ duration: 600, distance: 10_000 }] })));
  assert.equal((await travelTime(use, pts, 'drive', undefined, route)).total_minutes, 20);
  assert.equal((await travelTime(use, pts, 'drive', undefined, () => { throw new Error('should be cached'); })).total_minutes, 20);

  assert.deepEqual(locked, [], 'lock held during: ' + locked.join(', '));
  await shared.release();
});
