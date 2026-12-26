import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import * as geo from '../artifact/src/geomatch.js';
import * as ev from '../artifact/src/evidence.js';
import * as day from '../artifact/src/daycheck.js';
import { loadSrc } from '../artifact/tools/load-src.mjs';
import { compare, compareTable, score, sameAs } from '../bench/reels.js';
import { saveChanges } from '../lib/local/map-api.js';
import { readReport } from '../lib/local/report.js';
import { ANSWER, BASICS, CLAUDE, IN_NZ } from './helpers/map-page.js';
import { memStore } from './helpers/mem-store.js';

// The fixes of the AI review: what the map accepts as a match or as proof, which
// days can't work, places a reel promises but the answer lacks, and how a reading is kept and scored.
const { pickCandidate, plainName } = geo as any;
const { checkQuote } = ev as any;
const { dayFaults, checkDay } = day as any;
const c = (name: string, lat: number, lng: number, type: string, cc = 'NZ') => ({ name, lat, lng, type, cc });

test('a hike may match its trail, a landmark its tower, a station its station; only under the full name', () => {
  const hike = { name: 'Roys Peak Track', country: 'NZ', lat: -44.66, lng: 169.05, category: 'hike' };
  assert.equal(pickCandidate(hike, [c('Roys Peak Track', -44.68, 169.06, 'highway/path')])?.name, 'Roys Peak Track');
  assert.equal(pickCandidate({ ...hike, category: 'viewpoint' }, [c('Roys Peak Track', -44.68, 169.06, 'highway/path')]), null, 'a path is a hike only');
  assert.equal(pickCandidate({ ...hike, name: 'Isthmus Peak Track' }, [c('Roys Peak Track', -44.68, 169.06, 'highway/path')]), null, 'not under another name');
  const tower = { name: 'Sky Tower', country: 'NZ', lat: -36.85, lng: 174.76, category: 'viewpoint' };
  assert.equal(pickCandidate(tower, [c('Sky Tower', -36.848, 174.762, 'man_made/tower')])?.name, 'Sky Tower');
  const st = { name: 'Kyoto Station', country: 'JP', lat: 34.98, lng: 135.76, category: 'other' };
  assert.equal(pickCandidate(st, [c('Kyoto Station', 34.985, 135.758, 'railway/station', 'JP')])?.name, 'Kyoto Station');
  assert.equal(pickCandidate({ ...st, name: 'Kyoto Tower' }, [c('Kyoto Tower', 34.985, 135.758, 'railway/station', 'JP')]), null, 'a station only under a station name');
  assert.equal(pickCandidate({ name: 'Moke Lake', country: 'NZ', lat: -45, lng: 168.56, category: 'lake' }, [c('Moke Lake', -45, 168.56, 'highway/unclassified')]), null, 'roads still never');
  assert.equal(plainName('Hobbiton (Movie Set)'), 'Hobbiton');
  assert.equal(plainName('Blue Pools / Makarora'), 'Blue Pools');
  assert.equal(plainName('Blue Pools'), null);
});

test('words on screen count as proof only when they name the place', () => {
  const f = { place_name: 'Kodai-ji Temple', search: 'Kodaiji', evidence: 'on_screen', evidence_quote: 'Kodaiji Temple' };
  assert.equal(checkQuote(f, {}, true).evidence, 'on_screen');
  assert.equal(checkQuote({ ...f, evidence_quote: 'Follow for more!' }, {}, true).evidence, 'visual');
  assert.equal(checkQuote({ ...f, evidence_quote: 'hidden temple in Kyoto' }, {}, true).evidence, 'visual');
  assert.equal(checkQuote(f, {}, false).evidence, 'visual', 'no images, no screen');
});

test("a day that can't work is a hard fault: the drive doesn't fit the gap, or it starts before waking up", () => {
  const it = (start_time: string, minutes: number, title: string) => ({ start_time, minutes, title });
  const leg = (from: string, to: string, minutes: number, depart?: string) => ({ from, to, mode: 'drive', minutes, depart });
  const f = dayFaults([it('09:00', 60, 'Lake walk'), it('10:15', 60, 'Cave tour')], [leg('Lake walk', 'Cave tour', 90)], { wake: '07:30' });
  assert.deepEqual(f, [{ text: '15 min between "Lake walk" and "Cave tour", but getting there takes 90 min', hard: true, over: 75 }]);
  assert.deepEqual(checkDay([it('09:00', 60, 'Lake walk'), it('12:00', 60, 'Cave tour'), it('18:00', 60, 'Dinner in Queenstown')],
    [leg('Queenstown', 'Lake walk', 60), leg('Lake walk', 'Cave tour', 90), leg('Cave tour', 'Queenstown', 200)], { wake: '07:30' }), [], 'each leg fits its own gap');
  assert.deepEqual(checkDay([it('08:00', 60, 'Lake walk')], [leg('Queenstown', 'Lake walk', 60)], { wake: '07:30' }),
    ['to be at "Lake walk" by 08:00 you leave at 07:00, before the wake-up time 07:30']);
  assert.deepEqual(checkDay([it('09:00', 60, 'A walk'), it('11:30', 60, 'B walk')], [leg('A walk', 'B walk', 90, '10:00')], {}), [], 'a timed leg is its own block');
  assert.ok(dayFaults([it('09:00', 60, 'A')], [leg('X', 'A', 500)], { drive_max_min: 300 }).some((x: any) => x.hard && /over the long-day max/.test(x.text)));
});

// readReel (artifact/src/reels/read.js): the quick model, the bigger one when nothing is proved, once more for missing places.
const reader = () => loadSrc([...BASICS, 'merge.js', ...ANSWER, 'reels/read.js'], { ...IN_NZ, ...CLAUDE, state: { sampleLimits: {} }, renderJob: () => {} });
const place = (name: string, quote = name) => ({ place_name: name, country: 'NZ', lat: -44, lng: 169, category: 'town', source: 'tag', quote });

test('a caption that promises five places gets one more question for the ones missing; a failing one keeps the first answer', async () => {
  const p = reader();
  const reel = { id: 'r', caption: '📍 Milford Sound 📍 Mount Cook 📍 Wanaka 📍 Queenstown 📍 Kaikoura' };
  assert.equal(p.promisedPlaces(reel), 5);
  assert.equal(p.promisedPlaces({ caption: 'The 7 best hidden waterfalls of the South Island' }), 7);
  assert.equal(p.promisedPlaces({ caption: 'Top spot for sunset, 2026' }), 0);
  assert.equal(p.promisedPlaces({ caption: '📍 😍 Kyoto\n📍🗻 Fuji\n📍 Nara 🦌 park 📍 奈良' }), 4, 'another emoji does not end a tag');
  assert.equal(p.promisedPlaces({ caption: 'All of them 📍 👇' }), 0, 'a tag without a name is no place');
  const asked: [string, string][] = [];
  const job: any = { stats: {}, hadImages: false };
  const raw = await p.readReel(reel, job, async (tier: string, extra = '') => {
    asked.push([tier, extra]);
    return extra ? { places: [place('Wanaka'), place('Queenstown'), place('Kaikoura')] } : { places: [place('Milford Sound'), place('Mount Cook'), place('Wanaka')] };
  });
  assert.deepEqual(raw.places.map((x: any) => x.place_name), ['Milford Sound', 'Mount Cook', 'Wanaka', 'Queenstown', 'Kaikoura'], 'merged, the double left out');
  assert.equal(asked.length, 2);
  assert.match(asked[1]![1], /about 5 places.*"Milford Sound","Mount Cook","Wanaka"/s);
  const kept = await p.readReel(reel, { stats: {} }, async (_t: string, extra = '') => { if (extra) throw { code: 'upstream_error' }; return { places: [place('Wanaka')] }; });
  assert.deepEqual(kept.places.map((x: any) => x.place_name), ['Wanaka']);
  await assert.rejects(p.readReel(reel, { stats: {}, cancelled: false }, async (_t: string, extra = '') => { if (extra) throw { code: 'cancelled' }; return { places: [place('Wanaka')] }; }));
});

test('places the second question adds are kept when their names are in another script', async () => {
  const p = reader(), read = async (first: string, more: string[]) => (await p.readReel({ id: 'r', caption: [first, ...more].map((n) => `📍 ${n}`).join('\n') }, { stats: {} },
    async (_t: string, extra = '') => ({ places: (extra ? [first, ...more] : [first]).map((n) => place(n)) }))).places.map((x: any) => x.place_name);
  assert.deepEqual(await read('浅草寺', ['清水寺', '金閣寺']), ['浅草寺', '清水寺', '金閣寺']);
  assert.deepEqual(await read('浅草寺 Temple', ['清水寺 Temple']), ['浅草寺 Temple', '清水寺 Temple'], 'the Latin word they share does not make them one');
  assert.equal(p.promisedPlaces({ caption: '📍 浅草寺 Temple 📍 清水寺 Temple 📍 浅草寺 Temple' }), 2);
});

test('the answer key: found, missed and invented per reel', () => {
  assert.ok(sameAs('Aoraki / Mount Cook National Park', 'Mount Cook'));
  assert.ok(sameAs("Giants Head Mountain", "Giant's Head"));
  assert.ok(!sameAs('Lake Wanaka', 'Queenstown'));
  assert.ok(sameAs('浅草寺', '浅草寺') && sameAs('浅草寺 (Senso-ji)', '浅草寺'), 'a name in another script is itself');
  assert.ok(!sameAs('浅草寺', '清水寺') && !sameAs('浅草寺 Temple', '清水寺 Temple'));
  const e = { country: 'NZ', places: ['Wanaka', 'Queenstown'], all: true };
  assert.deepEqual(score(e, [{ name: 'Wanaka' }, { name: 'Queenstown' }], 'placed'), { found: 2, missed: [], invented: [], misplaced: [], critical: [], ok: true });
  assert.deepEqual(score(e, [{ name: 'Wanaka' }, { name: 'Te Anau' }], 'placed'), { found: 1, missed: ['Queenstown'], invented: ['Te Anau'], misplaced: [], critical: [], ok: false });
  assert.equal(score({ country: 'JP', places: [], unplaced: true }, [{ name: 'Kinkaku-ji', evidence: 'visual' }], 'unplaced').ok, true, '"can\'t tell" was right');
  assert.equal(score({ country: 'JP', places: [], atLeast: 3 }, [{ name: 'A', evidence: 'on_screen' }], 'placed').ok, false);
});

test('a reading is kept with its reel, and the report counts what people corrected afterwards', async () => {
  const s = await memStore();
  await s.execute(`insert into reels (mid, kind, status, caption) values ('m1', 'ig_reel', 'new', 'x'), ('m2', 'ig_reel', 'new', 'y')`);
  const [a, b] = (await s.query(`select id::text from reels order by mid`)).map((r: any) => r.id);
  const read = (name: string) => ({ v: 2, model: 'claude-haiku', tier: 'quick', calls: 1, seconds: 4, places: [{ name, country: 'NZ', lat: -44, lng: 169, evidence: 'tag' }] });
  const pin = (name: string) => ({ id: randomUUID(), place_name: name, lat: -44, lng: 169, country: 'NZ', category: 'town', geo_source: 'osm' });
  await saveChanges(s, [{ type: 'place_reel', reel_id: a, status: 'placed', error: null, pins: [pin('Wanaka')], read: read('Wanaka') }] as any);
  await saveChanges(s, [{ type: 'place_reel', reel_id: b, status: 'placed', error: null, pins: [pin('Wanaka')], read: read('Wanaka') }] as any);
  await saveChanges(s, [{ type: 'reel_status', reel_id: a, status: 'placed', error: null }] as any);
  assert.equal((await s.execute(`select read->>'model' as m from reels where id = '${a}'`))[0]!.m, 'claude-haiku', 'a later status change keeps the trace');
  await s.execute(`update pins set place_name = 'Lake Hawea', lat = -44.6 where reel_id = '${b}'`); // corrected by hand
  const r = await readReport(s);
  assert.equal(r.lines.length, 1);
  assert.deepEqual([r.lines[0]!.group, r.lines[0]!.reels, r.lines[0]!.placed, r.lines[0]!.corrected], ['prompt v2 · claude-haiku', 2, 2, 1]);
  assert.deepEqual(r.key.map((k) => k.places.map((p) => p.name)), [['Lake Hawea']]);
});

test('the reel test runs the page code, end to end (a fake model, no images)', async () => {
  const answer = { places: [{ place_name: 'Milford Sound', search: 'Milford Sound', country: 'NZ', lat: -44.67, lng: 167.92, category: 'nature', precision: 'exact', source: 'tag', quote: 'Milford Sound' }] };
  const provider: any = {
    name: 'Fake', models: { quick: 'fake-small', default: 'fake-big' },
    capabilities: async () => ({ vision: false, maxImages: 0 }),
    chat: async (req: any) => ({ text: JSON.stringify(req.messages[0].content.at(-1).text.includes('places that are missing') ? { places: [] } : answer), model: 'fake-small', truncated: false }),
  };
  const reel = { url: 'https://www.instagram.com/reel/abc/', tests: 'one place', caption: '📍 Milford Sound', transcript: null, frames: [], via: 'yt-dlp',
    expect: { country: 'NZ', places: ['Milford Sound'], all: true } };
  const { rows, stopped } = await compare([reel], provider, { geocode: async () => [{ name: 'Milford Sound', lat: -44.67, lng: 167.92, type: 'natural/bay', cc: 'NZ' }] as any });
  assert.equal(stopped, null);
  assert.equal(rows[0]!.status, 'placed', rows[0]!.note);
  assert.deepEqual(rows[0]!.key, { found: 1, missed: [], invented: [], misplaced: [], critical: [], ok: true });
  assert.match(compareTable(rows, 'fake'), /Answer key: 1 of 1 right/);
});
