import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mapFile, mapPath } from '../lib/local/mapfiles.js';

test('mapPath: only OpenFreeMap style, tile, font and sprite files', () => {
  assert.equal(mapPath('styles/liberty').path, 'styles/liberty');
  assert.equal(mapPath('https://tiles.openfreemap.org/planet/20261122_124456_pt/12/4013/2632.pbf').mime, 'application/x-protobuf');
  assert.equal(mapPath('fonts/Noto%20Sans%20Bold/0-255.pbf').path, 'fonts/Noto Sans Bold/0-255.pbf');
  assert.equal(mapPath('sprites/ofm_f384/ofm@2x.png').mime, 'image/png');
  for (const bad of ['https://example.com/x', 'planet/../../.env', '../.env', 'fonts/x/../../.env', 'styles/LIBERTY;rm', '']) {
    assert.throws(() => mapPath(bad), /not a map file/, bad);
  }
});

test('mapFile: fetched once, then served from the disk cache; empty tile on 204', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'mapfiles-'));
  try {
    let calls = 0;
    const fake = async (url: string) => {
      calls++;
      return url.endsWith('/1/1.pbf') ? new Response(null, { status: 204 }) : new Response(new Uint8Array([1, 2, 3]));
    };
    const a = await mapFile('planet/v1/1/0/0.pbf', dir, fake);
    const b = await mapFile('planet/v1/1/0/0.pbf', dir, fake);
    assert.deepEqual([a.cached, b.cached, b.b64, calls], [false, true, 'AQID', 1]);
    await mapFile('planet', dir, fake); // the index next to the tiles' folder of the same name
    assert.equal((await mapFile('planet/v1/1/1/1.pbf', dir, fake)).bytes, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('mapFiles: many in one answer; past the byte budget the rest is `later`; bad paths answer an error', async () => {
  const { mapFiles } = await import('../lib/local/mapfiles.js');
  const dir = await mkdtemp(path.join(tmpdir(), 'mapfiles-'));
  try {
    const fake = async () => new Response(new Uint8Array(300)); // 400 base64 chars each
    const out = await mapFiles(['planet/v/2/0/0.pbf', 'planet/v/2/0/1.pbf', 'planet/v/2/0/2.pbf', '../.env'], dir, fake, 900);
    const vals = Object.values(out);
    assert.equal(vals.filter((v) => 'b64' in v).length, 2);
    assert.equal(vals.filter((v) => 'later' in v).length, 1);
    assert.match((out['../.env'] as { error: string }).error, /not a map file/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('pruneMapCache: deletes the oldest files down to 80 % of the limit', async () => {
  const { pruneMapCache } = await import('../lib/local/mapfiles.js');
  const { mkdir, writeFile, utimes, readdir } = await import('node:fs/promises');
  const dir = await mkdtemp(path.join(tmpdir(), 'mapprune-'));
  try {
    await mkdir(path.join(dir, 'planet', 'v', '5'), { recursive: true });
    for (let i = 0; i < 10; i++) {
      const f = path.join(dir, 'planet', 'v', '5', `${i}.pbf`);
      await writeFile(f, new Uint8Array(100));
      await utimes(f, 1000 + i, 1000 + i); // file 0 is the oldest
    }
    const r = await pruneMapCache(dir, 500); // 1000 bytes held, limit 500 → keep at most 400
    assert.equal(r.deleted, 6);
    assert.deepEqual((await readdir(path.join(dir, 'planet', 'v', '5'))).sort(), ['6.pbf', '7.pbf', '8.pbf', '9.pbf']);
    assert.equal((await pruneMapCache(dir, 500)).deleted, 0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
