import assert from 'node:assert/strict';
import { readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { LOCK_STALE_MS, LOCK_WATCH_MS, StoreBusyError, takeLock } from '../lib/local/lock.js';
import { readRev } from '../lib/local/rev.js';
import { openStoreWaiting, SharedStore } from '../lib/local/shared-store.js';
import { Store } from '../lib/local/store.js';
import { tempDir } from './helpers/tmp.js';

const tmp = () => join(tempDir('reels-lock-'), 'pg');

test('a lock whose holder is alive is never taken at first sight, however old its last heartbeat (the computer slept)', () => {
  const lock = `${tmp()}.lock`;
  // The parent of this test process is alive and is not us.
  writeFileSync(lock, String(process.ppid));
  assert.throws(() => takeLock(lock), StoreBusyError);
  const old = new Date(Date.now() - LOCK_STALE_MS - 5_000);
  utimesSync(lock, old, old);
  const t = Date.now();
  assert.throws(() => takeLock(lock, t), StoreBusyError, 'stale, but its holder may just be waking up');
  assert.throws(() => takeLock(lock, t + LOCK_WATCH_MS - 1), StoreBusyError, 'still inside the time it gets to touch the file');
  const touched = new Date(t - LOCK_STALE_MS - 1_000);
  utimesSync(lock, touched, touched);
  assert.throws(() => takeLock(lock, t + LOCK_WATCH_MS + 1), StoreBusyError, 'it was touched: a holder that lives');
  // Watched for longer than any heartbeat and never touched: Windows gave a dead holder's PID to another program.
  takeLock(lock, t + 2 * LOCK_WATCH_MS + 2);
});

test('a second open in the same process is refused; waiting for it works', async () => {
  const dir = tmp();
  const a = await Store.open(dir);
  await assert.rejects(Store.open(dir), StoreBusyError);
  setTimeout(() => void a.close(), 100);
  const b = await openStoreWaiting(dir, 5_000, 20);
  await b.close();
});

test('a store that lost its lock leaves the new owner alone: no more calls, no flush, no deleted lock file', async () => {
  const dir = tmp();
  const shared = new SharedStore(dir, { idleMs: 60_000 });
  await shared.use((s) => s.setKv('a', '1'));
  // A server from before this rule (or a person) removes the lock file, and another process takes it.
  rmSync(`${dir}.lock`);
  writeFileSync(`${dir}.lock`, String(process.ppid));
  await assert.rejects(shared.use((s) => s.setKv('b', '1')), /lost/i);
  await shared.release();
  assert.equal(readFileSync(`${dir}.lock`, 'utf8'), String(process.ppid), "the other process's lock is still there");
  rmSync(`${dir}.lock`);
  await shared.use((s) => s.setKv('c', '1')); // free again: the same process carries on
  await shared.release();
});

test('closing after a write changes the stamp; a read-only burst does not', async () => {
  const dir = tmp();
  const s = await Store.open(dir);
  await s.execute(`insert into kv (k, v) values ('a', '1')`);
  await s.close();
  const r1 = readRev(dir);
  assert.ok(r1, 'stamp written');

  const shared = new SharedStore(dir, { idleMs: 10 });
  await shared.use((x) => x.query(`select v from kv where k = 'a'`), { read: true });
  await shared.release();
  assert.equal(readRev(dir), r1, 'reads leave the stamp');

  await shared.use((x) => x.execute(`update kv set v = '2' where k = 'a'`));
  await shared.release();
  assert.notEqual(readRev(dir), r1, 'a write changes it');
});
