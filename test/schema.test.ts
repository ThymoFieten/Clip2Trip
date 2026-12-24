import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { buildPage, page, pageFiles } from '../artifact/tools/build-page.mjs';
import { API } from '../lib/local/map-api.js';
import { SCHEMA_VERSION, TABLES } from '../lib/local/schema.js';
import { Store } from '../lib/local/store.js';
import { tempDir } from './helpers/tmp.js';

const tmp = () => join(tempDir('reels-schema-'), 'db');
const version = (s: Store) => s.getKv('schema_version');

test('changed tables need a new SCHEMA_VERSION', () => {
  // Changed TABLES? Count SCHEMA_VERSION up, then put the new pair here.
  assert.deepEqual([SCHEMA_VERSION, createHash('sha256').update(TABLES.replace(/\r/g, '')).digest('hex').slice(0, 12)], [2, '996ae5679d34']);
});

test('map.html is what artifact/src makes (else: npm run build-page), and every file there is in it once', () => {
  assert.equal(buildPage(), page());
  const files = readdirSync('artifact/src', { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => relative('artifact/src', join(f.parentPath, f.name)).replaceAll('\\', '/'));
  assert.deepEqual(files.filter((f) => f !== 'page.html').sort(), pageFiles().sort());
  assert.doesNotMatch(page(), /^(@include|import|export) /m, 'nothing of the build is left in the page');
});

test('the map and the server name the same API number', () => {
  assert.match(readFileSync('artifact/map.html', 'utf8'), new RegExp(`const API = ${API};`));
});

test('the tables are made once; an older database is upgraded after its rows are saved; a newer one is left alone', async () => {
  const dir = tmp(), saved = `${dir}.before-upgrade.json.gz`;
  const idx = async (s: Store) => (await s.query(`select count(*)::int as n from pg_indexes where indexname = 'reels_status_idx'`))[0]!.n;
  let s = await Store.open(dir);
  await s.addUser('Ann', 'ann');
  await s.execute('drop index reels_status_idx');
  await s.close();
  s = await Store.open(dir);
  assert.equal(await idx(s), 0, 'same version: nothing is run');
  // A database as it was before 2026-12-20: a hash instead of a number, the old plan tables, frames of placed reels.
  await s.execute(`delete from kv where k = 'schema_version'; insert into kv values ('schema_hash', 'abc');
    create table trip_items (id int); alter table trips add column plan_rev int;
    insert into reels (mid, status) values ('a', 'placed'), ('b', 'new'); insert into reel_frames select id, 0, 'F' from reels`);
  await s.close();
  assert.ok(!existsSync(saved));
  s = await Store.open(dir);
  assert.deepEqual([await version(s), await idx(s)], [String(SCHEMA_VERSION), 1]);
  assert.deepEqual(await s.query(`select r.mid from reel_frames f join reels r on r.id = f.reel_id`), [{ mid: 'b' }]);
  assert.equal((await s.query(`select count(*)::int as n from pg_tables where tablename = 'trip_items'`))[0]!.n, 0);
  assert.equal(JSON.parse(gunzipSync(readFileSync(saved)).toString()).tables.users[0].name, 'Ann');

  await s.setKv('schema_version', String(SCHEMA_VERSION + 1));
  await s.close();
  await assert.rejects(Store.open(dir), /newer Clip2Trip/);
  assert.ok(!existsSync(`${dir}.lock`), 'and is free again');
});
