import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { backupIfDue, backupName, listBackups, pruneBackups, restoreBackup, writeBackup } from '../lib/local/backup.js';
import { StoreBusyError } from '../lib/local/lock.js';
import { SharedStore } from '../lib/local/shared-store.js';
import { Store } from '../lib/local/store.js';
import { tempDir } from './helpers/tmp.js';

const tmp = () => tempDir('reels-backup-');

test('backup, change, restore: the data is back and the changed folder is kept aside', async () => {
  const root = tmp();
  const db = join(root, 'pg');
  const dir = join(root, 'backups');
  let s = await Store.open(db);
  await s.addUser('Ann', 'ann');
  const odd = `It's "odd" \\ é 日本\n$1`;
  const [reel] = await s.execute(`insert into reels (mid, status, permalink, raw, user_id) select 'm', 'new', 'https://www.instagram.com/reel/A/', '{"a":[1,null]}', id from users returning id`);
  await s.updateReel(reel!.id, { caption: odd });
  await s.replaceFrames(reel!.id, ['F'.repeat(1000)]);
  await s.execute(`insert into pins (place_name, lat, lng, country, reel_id) values ('Lake Tekapo', -44, 170.5, 'NZ', '${reel!.id}')`);
  await s.execute(`insert into trips (name, country, countries, owner_id) select 'T', 'NZ', '{NZ,AU}', id from users`);
  await s.setKv('doc:trips/t', '{"x":1}');
  await s.setKv('phone_key', 'secret');
  const all = async () => [await s.execute('select * from users'), await s.execute('select * from pins'), await s.execute('select * from trips'), await s.execute('select raw, caption, received_at from reels')];
  const before = await all();
  const b = await writeBackup(s, dir, new Date('2026-12-09T10:00:00Z'));
  assert.equal(b.file, 'clip2trip-2026-12-09T10-00-00Z.json.gz');
  assert.ok(!gunzipSync(readFileSync(b.path)).includes('secret') && b.bytes < 3000, 'no frames, no phone key');
  await s.addUser('Bob', 'bob');
  await s.execute('delete from pins');
  await s.close();

  const r = await restoreBackup(b.path, db, new Date('2026-12-09T11:00:00Z'));
  assert.equal(r.previous, `${db}.before-restore-2026-12-09T11-00-00`);
  assert.ok(existsSync(r.previous!));
  assert.ok(!existsSync(`${db}.lock`));

  s = await Store.open(db);
  assert.deepEqual(await all(), before, 'every value as it was');
  assert.equal((before[3] as any)[0].caption, odd);
  assert.equal(await s.getKv('doc:trips/t'), '{"x":1}');
  assert.equal((await s.listReels())[0]!.status, 'processing', 'its frames are not in the backup: the next Update downloads them again');
  await s.close();
  s = await Store.open(r.previous!);
  assert.equal((await s.listUsers()).length, 2, 'the folder that was replaced still has the later data');
  await s.close();
});

test('restore refuses while another process has the database, and leaves it alone', async () => {
  const root = tmp();
  const db = join(root, 'pg');
  const s = await Store.open(db);
  await s.addUser('Ann', 'ann');
  const b = await writeBackup(s, join(root, 'backups'));
  await s.close();
  writeFileSync(`${db}.lock`, String(process.ppid)); // another live process holds it
  await assert.rejects(restoreBackup(b.path, db), StoreBusyError);
  assert.ok(existsSync(`${db}.lock`), 'its lock is left alone');
  rmSync(`${db}.lock`);
  assert.deepEqual(readdirSync(root).sort(), ['backups', 'pg', 'pg.rev']); // pg.rev: the change stamp of the last close
});

test('a backup from before 2026-12-20 (the whole folder as one tar.gz) can still be put back', async () => {
  const root = tmp(), db = join(root, 'pg'), file = join(root, 'clip2trip-2026-12-01T00-00-00Z.tar.gz');
  let s = await Store.open(db);
  await s.addUser('Ann', 'ann');
  await s.db.exec('checkpoint');
  writeFileSync(file, Buffer.from(await (await s.db.dumpDataDir('gzip')).arrayBuffer()));
  await s.addUser('Bob', 'bob');
  await s.close();
  await restoreBackup(file, db);
  s = await Store.open(db);
  assert.deepEqual((await s.listUsers()).map((u) => u.name), ['Ann']);
  await s.close();
});

test('a broken backup file puts the old folder back', async () => {
  const root = tmp();
  const db = join(root, 'pg');
  const s = await Store.open(db);
  await s.addUser('Ann', 'ann');
  await s.close();
  const bad = join(root, 'bad.tar.gz');
  writeFileSync(bad, 'not a tar');
  await assert.rejects(restoreBackup(bad, db));
  writeFileSync(join(root, 'bad.json'), '{"format":"clip2trip-rows","schema":1,"tables":{"users":[{"name":null}]}}');
  await assert.rejects(restoreBackup(join(root, 'bad.json'), db));
  const again = await Store.open(db);
  assert.equal((await again.listUsers()).length, 1);
  await again.close();
});

test('only the newest backups are kept; temp files are cleaned up', () => {
  const dir = tmp();
  // The three oldest are whole-folder backups (.tar.gz), as they were made before 2026-12-20: they count too.
  for (let d = 1; d <= 5; d++) writeFileSync(join(dir, backupName(new Date(Date.UTC(2026, 11, d))).replace('json', d < 4 ? 'tar' : 'json')), 'x');
  writeFileSync(join(dir, 'clip2trip-2026-12-06T00-00-00Z.json.gz.tmp'), 'half');
  writeFileSync(join(dir, 'notes.txt'), 'mine');
  const gone = pruneBackups(dir, 3);
  assert.deepEqual(gone.sort(), ['clip2trip-2026-12-01T00-00-00Z.tar.gz', 'clip2trip-2026-12-02T00-00-00Z.tar.gz', 'clip2trip-2026-12-06T00-00-00Z.json.gz.tmp']);
  assert.deepEqual(listBackups(dir).map((b) => b.at.toISOString().slice(0, 10)), ['2026-12-05', '2026-12-04', '2026-12-03']);
  assert.ok(existsSync(join(dir, 'notes.txt')), 'other files are left alone');
});

test('backupIfDue makes one a day, through a SharedStore', async () => {
  const root = tmp();
  const dir = join(root, 'backups');
  const shared = new SharedStore(join(root, 'pg'), { idleMs: 10 });
  const use = <T>(fn: (s: Store) => Promise<T>) => shared.use(fn);
  let now = new Date('2026-12-09T08:00:00Z');
  assert.ok(await backupIfDue(use, { dir, now: () => now }));
  now = new Date('2026-12-09T20:00:00Z');
  assert.equal(await backupIfDue(use, { dir, now: () => now }), null, 'not again the same day');
  now = new Date('2026-12-10T08:00:01Z');
  assert.ok(await backupIfDue(use, { dir, now: () => now }));
  assert.equal(listBackups(dir).length, 2);
  await shared.release();
});
