import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSrc } from '../artifact/tools/load-src.mjs';
import * as rules from '../artifact/src/geomatch.js';

interface GeoCandidate { name: string; names?: string[]; lat: number; lng: number; type?: string; cc?: string; [k: string]: unknown }
const { coreWords, fold, pickCandidate } = rules as any;

const c = (name: string, lat: number, lng: number, type = 'natural/water', cc = 'NZ'): GeoCandidate => ({ name, lat, lng, type, cc });

test('fold and coreWords drop accents and generic words', () => {
  assert.equal(fold("Thác Bản Giốc's"), 'thac ban giocs');
  assert.equal(fold('Đà Lạt'), 'da lat');
  assert.deepEqual(coreWords('Moke Lake'), ['moke']);
  assert.deepEqual(coreWords('Hot Springs'), ['hot', 'spring']);
  assert.deepEqual(coreWords('Wānaka Tree'), ['wanaka', 'tree']);
});

test('roads and schools never match, even when nearest', () => {
  const place = { name: 'Moke Lake', country: 'NZ', lat: -45.0, lng: 168.56 };
  const m = pickCandidate(place, [
    c('Moke Lake Road', -45.0, 168.56, 'highway/unclassified'),
    c('Moke Lake School', -45.0, 168.561, 'amenity/school'),
    c('Moke Lake', -44.99, 168.57, 'natural/water'),
  ]);
  assert.equal(m?.name, 'Moke Lake');
  assert.equal(m?.precision, 'exact');
});

test('name must contain the core words; other country and > 60 km are rejected', () => {
  const place = { name: 'Escarpment Track', country: 'NZ', lat: -41.03, lng: 174.88 };
  assert.equal(pickCandidate(place, [c('Escarpment Track', -41.9, 173.7, 'highway/path')]), null);
  assert.equal(pickCandidate(place, [c('Escarpment Walk', -41.9, 173.7, 'leisure/nature_reserve')]), null); // 130 km
  assert.equal(pickCandidate(place, [c('Kapiti Coast', -41.03, 174.88, 'natural/coastline')]), null);
  assert.equal(pickCandidate({ ...place, country: 'AU' }, [c('Escarpment', -41.03, 174.88, 'natural/cliff', 'NZ')]), null);
});

test('full-name match beats a partial one; then good types; then nearest', () => {
  const place = { name: 'Blue Spring', search: 'Blue Spring', country: 'NZ', lat: -38.0, lng: 175.8 };
  const m = pickCandidate(place, [c('Blue Lake', -38.0, 175.8, 'natural/water'), c('Blue Spring', -38.05, 175.85, 'natural/spring')]);
  assert.equal(m?.name, 'Blue Spring');
  const far = pickCandidate({ name: 'Karekare Falls', country: 'NZ', lat: -36.98, lng: 174.48 }, [
    c('Karekare Falls', -36.99, 174.49, 'waterway/waterfall'),
    c('Karekare Falls', -36.985, 174.485, 'tourism/attraction'),
  ]);
  assert.equal(far?.type, 'tourism/attraction');
});

test('search name in local spelling matches when place_name is English', () => {
  const place = { name: 'Ban Gioc Waterfall', search: 'Thác Bản Giốc', country: 'VN', lat: 22.85, lng: 106.72 };
  const m = pickCandidate(place, [c('Thác Bản Giốc', 22.8547, 106.7234, 'waterway/waterfall', 'VN')]);
  assert.equal(m?.name, 'Thác Bản Giốc');
  assert.ok(m && m.km! < 2);
});

test('towns give area precision and count as good for town pins; no guess means no distance check', () => {
  const m = pickCandidate({ name: 'Raglan', country: 'NZ', category: 'town' }, [c('Raglan', -37.8, 174.87, 'place/town')]);
  assert.equal(m?.precision, 'area');
  assert.equal(m?.km, null);
});

// Real Nominatim/Photon answers of 2026-12-20 (© OpenStreetMap contributors), decoys included: ticket shops, bus stops,
// info boards, a defibrillator, namesakes in other cities.
test('temples, shrines, churches and mosques land on the building itself', () => {
  const rows: { place: any; answers: Record<string, GeoCandidate[]> }[] = JSON.parse(readFileSync(new URL('./fixtures/osm-worship.json', import.meta.url), 'utf8'));
  for (const { place, answers } of rows) {
    const m = [place.search, place.name].filter(Boolean).map((q) => pickCandidate(place, answers[q] ?? [])).find(Boolean);
    assert.ok(m, `${place.name}: no match`);
    assert.ok(m.km < 1, `${place.name}: ${m.km} km off`);
    assert.match(m.type, /^(amenity\/(place_of_worship|monastery)|historic\/heritage)$/, place.name);
  }
});

test('a town, lake or cove never lands on the church named after it', () => {
  const church = (name: string, lat = -44.85) => c(name, lat, 168.39, 'amenity/place_of_worship');
  const at = { country: 'NZ', lat: -44.85, lng: 168.39 };
  assert.equal(pickCandidate({ ...at, name: 'Glenorchy', category: 'town' }, [church('Glenorchy Church'), c('Glenorchy', -44.851, 168.385, 'place/village')])?.type, 'place/village');
  assert.equal(pickCandidate({ ...at, name: 'Glenorchy' }, [church('Glenorchy Church'), c('Glenorchy', -44.851, 168.385, 'place/village')])?.type, 'place/village', 'also when the model gives no town category');
  assert.equal(pickCandidate({ ...at, name: 'Moke Lake' }, [church('Moke Church')]), null);
  assert.equal(pickCandidate({ ...at, name: 'Cathedral Cove' }, [church('Cove Chapel')]), null);
  assert.equal(pickCandidate({ ...at, name: "St Mary's Church" }, [church("St Mary's Church", -44.6)]), null, 'a namesake 28 km on');
});

test('names in their own script are compared whole, not by a part', () => {
  const at = { name: 'Kodaiji', search: '高台寺', country: 'JP', lat: 35, lng: 135.78 };
  assert.ok(pickCandidate(at, [c('鷲峰山 高台寺', 35, 135.78, 'amenity/place_of_worship', 'JP')]));
  assert.equal(pickCandidate(at, [c('高台寺前旅館', 35, 135.78, 'tourism/hotel', 'JP')]), null);
});

test('a bakery is a shop on OpenStreetMap: found for food, under its own name only', () => {
  const at = { name: 'Tartine Bakery', country: 'US', lat: 37.7614, lng: -122.4241, category: 'food' }, shop = (name: string, type = 'shop/bakery') => c(name, 37.76146, -122.42395, type, 'US');
  assert.equal(pickCandidate(at, [shop('Tartine Bakery')])?.name, 'Tartine Bakery');
  assert.equal(pickCandidate({ ...at, category: 'town' }, [shop('Tartine Bakery')]), null);
  assert.equal(pickCandidate({ ...at, name: 'Tartine Cafe' }, [shop('Tartine Bakery')]), null);
  assert.equal(pickCandidate(at, [shop('Tartine Bakery', 'shop/clothes')]), null);
});

test('a castle that is only a building on OpenStreetMap: found under exactly its own name', () => {
  const at = { name: 'Larnach Castle', country: 'NZ', lat: -45.8617, lng: 170.627, category: 'viewpoint' }, building = (name: string, type = 'building/yes') => c(name, -45.8618, 170.6272, type);
  assert.equal(pickCandidate(at, [building('Larnach Castle')])?.precision, 'exact');
  assert.equal(pickCandidate({ ...at, lat: -45.7 }, [building('Larnach Castle')])?.name, 'Larnach Castle', 'the model is often some 20 km off');
  assert.equal(pickCandidate(at, [building('Larnach Castle Stables')]), null, 'another building of the estate');
  assert.equal(pickCandidate(at, [building('Larnach Castle', 'building/apartments')]), null);
  assert.equal(pickCandidate({ ...at, category: 'town' }, [building('Larnach Castle')]), null);
  assert.equal(pickCandidate({ ...at, name: 'Lake Hayes' }, [building('Lake Hayes')]), null, 'a hall named after the lake');
  assert.equal(pickCandidate({ ...at, name: 'Glenorchy' }, [building('Glenorchy')]), null);
  assert.equal(pickCandidate(at, [building('Larnach Castle'), c('Larnach Castle', -45.862, 170.628, 'tourism/attraction')])?.type, 'tourism/attraction', 'the sight itself comes first');
});

/** locateAll of the page, with an OpenStreetMap that has these answers. */
async function locate(f: object, answers: Record<string, GeoCandidate[]>) {
  const asked: string[] = [];
  const page = loadSrc(['base/constants.js', 'base/values.js', 'geomatch.js', 'evidence.js', 'reels/locate.js'], { toolValue: (v: unknown) => v,
    state: { mode: 'sql', pins: [], mcp: { callTool: async (_s: string, _t: string, a: { q: string }) => (asked.push(a.q), answers[a.q] ?? []) } } });
  return { place: (await page.locateAll([f]))[0], asked };
}

test('a restaurant that writes "n" for "and" is found', () => {
  const at = { name: 'Graze n Glow', country: 'NZ', lat: -45.8788, lng: 170.5028, category: 'food' };
  assert.ok(pickCandidate(at, [c('Graze and Glow', -45.8746, 170.5047, 'amenity/restaurant')]));
  assert.equal(pickCandidate(at, [c('Graze', -45.8746, 170.5047, 'amenity/restaurant')]), null);
});

test('looked up again: with the region when only a namesake far away was found', async () => {
  const far = c('Tâm Vị', 10.7821, 106.688, 'amenity/restaurant', 'VN'), near = c('Nhà hàng Tầm Vị', 21.0288, 105.8395, 'amenity/restaurant', 'VN');
  const f = { place_name: 'Tầm Vị', search: 'Tầm Vị', region: 'Hanoi', country: 'VN', lat: 21.0337, lng: 105.8393, category: 'food' };
  const r = await locate(f, { 'Tầm Vị': [far], 'Tầm Vị, Hanoi': [near] });
  assert.deepEqual([r.place.lat, r.place.geo_source], [21.0288, 'osm']);
  assert.equal((await locate(f, { 'Tầm Vị': [far], 'Tầm Vị, Hanoi': [far] })).place.geo_source, 'claude', 'still the namesake: an estimate');
  assert.deepEqual((await locate(f, { 'Tầm Vị': [near] })).asked, ['Tầm Vị'], 'found at once: no second question');
});

test('looked up again: a mountain without "Mount", and only a mountain', async () => {
  const f = { place_name: 'Mount Tauhara', search: 'Mount Tauhara', region: 'Waikato', country: 'NZ', lat: -38.7, lng: 176.15, category: 'hike' };
  const gym = c('Mount Tauhara Gymnastics Inc.', -38.6718, 176.098, 'leisure/sports_centre'), suburb = c('Tauhara', -38.6855, 176.1004, 'place/suburb'), peak = c('Tauhara', -38.6941, 176.1632, 'natural/peak');
  assert.equal((await locate(f, { 'Mount Tauhara': [gym], Tauhara: [suburb, peak] })).place.lat, -38.6941);
  assert.equal((await locate(f, { 'Mount Tauhara': [gym], Tauhara: [suburb] })).place.geo_source, 'claude');
  assert.ok(!(await locate({ ...f, category: 'town' }, {})).asked.includes('Tauhara'));
});
