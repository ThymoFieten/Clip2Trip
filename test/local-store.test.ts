import assert from 'node:assert/strict';
import { test } from 'node:test';
import { processPending } from '../lib/local/fetcher.js';
import { fromNominatim, fromPhoton, geocode } from '../lib/local/geocode.js';
import { memStore } from './helpers/mem-store.js';

test('query: reads work, every kind of write is refused and leaves no trace', async () => {
  const s = await memStore();
  await s.addUser('Sam', 'sam', '1');
  assert.deepEqual(await s.query('select name from users'), [{ name: 'Sam' }]);
  for (const bad of [
    "insert into kv values ('a', 'b')",
    "with x as (delete from users returning id) select count(*) from x",
    "commit; insert into kv values ('a', 'b')",
    'drop table kv',
    "select 1; insert into kv values ('a', 'b')",
    'commit',
  ]) {
    await s.query(bad).then(
      () => assert.equal(bad, 'commit', `not refused: ${bad}`), // a bare commit only ends our empty transaction
      () => {},
    );
  }
  assert.equal((await s.execute('select count(*) as n from users'))[0]!.n, 1);
  assert.equal((await s.execute(`select count(*) as n from kv where k <> 'schema_version'`))[0]!.n, 0);
  assert.deepEqual(await s.query('select 1 as one'), [{ one: 1 }]); // still usable after a refusal
});

test('processPending stops at the deadline and leaves the rest for the next pull', async () => {
  const s = await memStore();
  for (const m of ['a', 'b', 'c']) await s.insertReel({ mid: m, kind: 'ig_reel', status: 'processing', permalink: `https://www.instagram.com/reel/${m}xxxxx/` });
  let t = 0;
  const seen: number[] = [];
  const r = await processPending(s, async () => {
    t += 10;
    return { frames: ['F'], caption: 'c', transcript: null, via: 'yt-dlp', warnings: [] };
  }, { now: () => t, deadline: 15, log: () => {}, onProgress: (p) => seen.push(p.remaining) });
  assert.deepEqual(r, { done: 2, failed: 0, remaining: 1 });
  assert.deepEqual(seen, [3, 2, 1], 'progress after reading the queue and after each reel');
  assert.equal((await s.listReels('processing')).length, 1);
});

test('geocode: Nominatim mapping, Photon fallback filtered by country, cached', async () => {
  const s = await memStore();
  const calls: string[] = [];
  const fake = async (url: string) => {
    calls.push(new URL(url).hostname);
    if (url.includes('nominatim')) return Response.json([]);
    return Response.json({ features: [
      { properties: { name: 'Roys Peak', countrycode: 'NZ', osm_key: 'natural', osm_value: 'peak', state: 'Otago' }, geometry: { coordinates: [169.05, -44.64] } },
      { properties: { name: 'Roys Peak', countrycode: 'US', osm_key: 'natural', osm_value: 'peak' }, geometry: { coordinates: [-100, 40] } },
    ] });
  };
  const a = await geocode(s, '  Roys   Peak ', 'NZ', fake);
  assert.equal(a.length, 1);
  assert.deepEqual({ ...a[0], display: undefined }, { name: 'Roys Peak', names: ['Roys Peak'], display: undefined, lat: -44.64, lng: 169.05, type: 'natural/peak', cc: 'NZ', src: 'photon', hours: null });
  const b = await geocode(s, 'roys peak', 'nz', fake);
  assert.deepEqual(b, a);
  assert.deepEqual(calls, ['nominatim.openstreetmap.org', 'photon.komoot.io'], 'second lookup comes from the cache');
  await assert.rejects(geocode(s, 'x', 'NZL', fake), /bad country code/);
});

test('fromNominatim keeps the useful names and the country', () => {
  const [c] = fromNominatim([{ display_name: 'Lake Tekapo, Canterbury, NZ', lat: '-44', lon: '170.5', category: 'natural', type: 'water',
    namedetails: { name: 'Lake Tekapo', 'name:mi': 'Takapō', alt_name: 'Tekapo' }, address: { country_code: 'nz' } }]);
  assert.deepEqual(c, { name: 'Lake Tekapo', names: ['Lake Tekapo', 'Tekapo'], display: 'Lake Tekapo, Canterbury, NZ', lat: -44, lng: 170.5, type: 'natural/water', cc: 'NZ', src: 'nominatim', hours: null });
  assert.deepEqual(fromPhoton({}, ''), []);
});

test('geocode: an empty answer is cached for 30 days only, a found place for good', async () => {
  const s = await memStore();
  let calls = 0;
  const none = async () => (calls++, Response.json(calls % 2 ? [] : { features: [] }));
  assert.deepEqual(await geocode(s, 'Nowhere Falls', 'NZ', none), []);
  assert.deepEqual(await geocode(s, 'Nowhere Falls', 'NZ', none), []);
  assert.equal(calls, 2, 'second lookup from the cache (nominatim + photon once)');
  await s.execute(`update geocode_cache set fetched_at = now() - interval '31 days'`);
  await geocode(s, 'Nowhere Falls', 'NZ', none);
  assert.equal(calls, 4, 'an old empty answer is asked again');
  const found = async () => Response.json([{ name: 'X', display_name: 'X', lat: '1', lon: '2', category: 'natural', type: 'peak', address: { country_code: 'nz' } }]);
  await geocode(s, 'Xpeak', 'NZ', found);
  await s.execute(`update geocode_cache set fetched_at = now() - interval '400 days'`);
  assert.equal((await geocode(s, 'Xpeak', 'NZ', async () => { throw new Error('no network expected'); })).length, 1);
});
