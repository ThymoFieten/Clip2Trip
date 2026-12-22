import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flightEstimate, fromTransitous, legKey, localTime, travelTime } from '../lib/local/plan.js';
import { memStore } from './helpers/mem-store.js';
import * as rules from '../artifact/src/daycheck.js';

const { checkDay } = rules as any;

test('checkDay: a clean day has no warnings; untimed items are ignored for overlaps', () => {
  assert.deepEqual(
    checkDay([{ start_time: '08:00', minutes: 60, title: 'a' }, { start_time: '09:00', minutes: 60, title: 'b' }, { title: 'c' }], [{ mode: 'ferry', minutes: 400 }], {
      wake: '07:00', drive_max_min: 300, pace: 'medium',
    }),
    [],
  );
});

test('travel_time asks OSRM once per leg and caches it', async () => {
  const s = await memStore();
  const urls: string[] = [];
  const fake = async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify({ code: 'Ok', routes: [{ duration: 7260, distance: 152_340 }] }));
  };
  const pts = [{ lat: -36.85, lng: 174.76, name: 'Auckland' }, { lat: -36.8277, lng: 175.7906, name: 'Hahei' }];
  const a = await travelTime(s, pts, 'drive', undefined, fake);
  assert.deepEqual(a.legs, [{ from: 'Auckland', to: 'Hahei', minutes: 121, km: 152.3 }]);
  assert.match(urls[0]!, /driving\/174\.76,-36\.85;175\.7906,-36\.8277\?overview=false$/);
  const b = await travelTime(s, pts, 'drive', undefined, fake);
  assert.equal(b.total_minutes, 121);
  assert.equal(urls.length, 1);
  assert.equal(legKey(pts[0]!, pts[1]!), 'driving:-36.8500,174.7600;-36.8277,175.7906');
  const bad = await travelTime(s, [pts[1]!, { lat: 0, lng: 0 }], 'drive', undefined, async () => new Response(JSON.stringify({ code: 'NoRoute', message: 'Impossible route' })));
  assert.deepEqual(bad.legs[0], { from: 'Hahei', to: null, minutes: null, km: null, error: 'Impossible route' });
});

test('travel_time: walk and bike use the OpenStreetMap foot/bike routers, cached apart from driving', async () => {
  const s = await memStore();
  const urls: string[] = [];
  const fake = async (url: string) => (urls.push(url), new Response(JSON.stringify({ code: 'Ok', routes: [{ duration: 1233, distance: 1541 }] })));
  const pts = [{ lat: -36.8485, lng: 174.7633 }, { lat: -36.8442, lng: 174.7762 }];
  assert.equal((await travelTime(s, pts, 'walk', undefined, fake)).total_minutes, 21);
  await travelTime(s, pts, 'walk', undefined, fake);
  await travelTime(s, pts, 'bike', undefined, fake);
  assert.equal(urls.length, 2);
  assert.match(urls[0]!, /routing\.openstreetmap\.de\/routed-foot\//);
  assert.match(urls[1]!, /routed-bike\//);
  await assert.rejects(travelTime(s, pts, 'transit'), /transit needs time/);
  await assert.rejects(travelTime(s, pts, 'boat' as any), /mode must be one of/);
});

test('travel_time transit: Transitous options with local times; none found is said plainly', async () => {
  const s = await memStore();
  const tz = 'Pacific/Auckland';
  const answer = {
    itineraries: [{
      duration: 11100, startTime: '2026-12-08T20:25:00Z', endTime: '2026-12-08T23:30:00Z', transfers: 1,
      legs: [
        { mode: 'WALK', duration: 120, startTime: '2026-12-08T20:25:00Z', from: { name: 'START' }, to: { name: 'Britomart', tz } },
        { mode: 'REGIONAL_RAIL', duration: 4440, startTime: '2026-12-08T20:27:00Z', displayName: 'S-C', agencyName: 'AT Metro', from: { name: 'Britomart', tz }, to: { name: 'Pukekohe', tz } },
        { mode: 'BUS', duration: 1320, startTime: '2026-12-08T23:05:00Z', routeShortName: '21', agencyName: 'Busit', from: { name: 'The Base', tz }, to: { name: 'Transport Centre', tz } },
      ],
    }],
  };
  const urls: string[] = [];
  const r = await travelTime(s, [{ lat: -36.85, lng: 174.76, name: 'Auckland' }, { lat: -37.79, lng: 175.28, name: 'Hamilton' }], 'transit', '2026-12-09T09:00+13:00',
    async (url) => (urls.push(url), new Response(JSON.stringify(answer))));
  assert.match(urls[0]!, /time=2026-12-08T20%3A00%3A00\.000Z/);
  assert.deepEqual(r.legs[0].options[0], {
    depart: '2026-12-09 09:25', arrive: '2026-12-09 12:30', minutes: 185, transfers: 1,
    legs: [
      { mode: 'regional_rail', line: 'S-C', operator: 'AT Metro', from: 'Britomart', to: 'Pukekohe', depart: '09:27', minutes: 74 },
      { mode: 'bus', line: '21', operator: 'Busit', from: 'The Base', to: 'Transport Centre', depart: '12:05', minutes: 22 },
    ],
  });
  const none = await travelTime(s, [{ lat: -41.29, lng: 174.78 }, { lat: -41.29, lng: 174.0 }], 'transit', '2026-12-09T09:00+13:00', async () => new Response('{"itineraries":[]}'));
  assert.equal(none.legs[0].minutes, null);
  assert.match(none.legs[0].error, /no public transport found/);
  assert.deepEqual(fromTransitous({}), []);
  assert.equal(localTime('2026-12-08T20:25:00Z'), '2026-12-08 20:25Z');
});

test('travel_time flight: an estimate from the distance, longer door to door when international', async () => {
  const akl = { lat: -37.008, lng: 174.792 }, zqn = { lat: -45.021, lng: 168.739 }, syd = { lat: -33.946, lng: 151.177 };
  assert.deepEqual(flightEstimate(akl, zqn, false), { km: 1025, air_minutes: 105, door_to_door_minutes: 255 });
  const s = await memStore();
  const r = await travelTime(s, [{ ...akl, country: 'NZ' }, { ...syd, country: 'AU' }], 'flight', undefined, async () => { throw new Error('no network for flights'); });
  assert.equal(r.legs[0].estimate, true);
  assert.equal(r.legs[0].door_to_door_minutes - r.legs[0].air_minutes, 210);
});

test('checkDay: a train with a departure time is a timed block; total travel has its own limit; a taxi is not driving', () => {
  const w = checkDay(
    [{ start_time: '09:00', minutes: 120, title: 'Museum' }],
    [{ mode: 'train', from: 'Utrecht', to: 'Paris', depart: '10:30', minutes: 230 }, { mode: 'taxi', minutes: 200 }],
    { travel_max_min: 300, drive_normal_min: 60 },
  );
  assert.deepEqual(w, ['"Museum" (until 11:00) overlaps "train Utrecht → Paris" (10:30)', '430 min of travel, over the max of 300']);
});

