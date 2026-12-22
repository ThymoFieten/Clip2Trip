import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveDay, saveStops, saveTrip } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage } from './helpers/map-page.js';

// "Open in Google Maps": which links a day gives, within what Google accepts (one mode a link, few stops between).
const at = (k: number) => ({ lat: -37 - k / 10, lng: 175 });
// A route link as Google's own shared links are: /dir/<names>/data=<a spot for each>!3e<mode>.
function read(url: string | null) {
  const m = /^https:\/\/www\.google\.com\/maps\/dir\/(.+)\/data=!4m(\d+)!4m(\d+)(.+)!3e(\d)$/.exec(url ?? '');
  if (!m) return null;
  const names = m[1]!.split('/').map((x) => decodeURIComponent(x.replace(/\+/g, ' ')));
  const spots = [...m[4]!.matchAll(/!1m0|!1m5!1m1!1s0x0:0x0!2m2!1d([-\d.]+)!2d([-\d.]+)/g)].map((x) => (x[1] ? `${x[2]},${x[1]}` : 'look up'));
  assert.equal(names.length, spots.length);
  assert.deepEqual([Number(m[2]), Number(m[3])], [m[4]!.split('!').length + 1, m[4]!.split('!').length], 'the counts Google reads the data by');
  return { names, spots, mode: ['driving', 'bicycling', 'walking', 'transit'][Number(m[5])] };
}
const S = (k: number) => `Stop ${k}`;
const item = (k: number) => ({ title: `Stop ${k}`, place_name: `Stop ${k}`, start_time: null, minutes: 30, ...at(k) });
const leg = (a: number, b: number, mode = 'drive', more = {}) => ({ from: a ? `Stop ${a}` : 'Start', to: `Stop ${b}`, mode, minutes: 20, from_pt: at(a), to_pt: at(b), ...more });

async function setup(items: any[], travel: any[] = [], transport = 'car') {
  const s = await memStore();
  await s.addUser('Sam', 'sam', '1');
  const t = await saveTrip(s, { name: 'NZ', countries: ['NZ'], members: ['Sam'], start_date: '2026-11-01', end_date: '2026-11-05', transport, start_place: { name: 'Start', ...at(0) } });
  const st = await saveStops(s, t.id, [{ place_name: 'Night', lat: -39, lng: 175, nights: 4 }]);
  await saveDay(s, { trip_id: t.id, day_no: 1, stop_id: st.stops[0].id, items, travel });
  const { page } = await seededPage(s, t.id);
  return (via?: number) => page.dayMapLinks(page.curPlan(), page.curPlan().days[0], via).map((l: any) => {
    const r = read(l.url);
    return { label: l.label, sub: l.sub, from: r?.names[0], to: r?.names.at(-1), via: r?.names.slice(1, -1) ?? [], spots: r?.spots, mode: r?.mode, url: l.url };
  });
}

test('a driving day is one link: last night, the stops in order, tonight', async () => {
  const [l, ...more] = (await setup([item(1), item(2)]))();
  assert.equal(more.length, 0);
  assert.deepEqual([l.from, l.via, l.to, l.mode], ['Start', ['Stop 1', 'Stop 2'], 'Night', 'driving']);
  assert.deepEqual(l.spots, ['-37,175', '-37.1,175', '-37.2,175', '-39,175']);
  assert.deepEqual([l.label, l.sub], ['Drive: Start → Night', '2 stops between']);
});

test('more stops than a link takes: the next link goes on where the last one ended', async () => {
  const links = await setup([1, 2, 3, 4, 5, 6].map(item));
  assert.equal(links().length, 1, 'six fit in a computer browser');
  const phone = links(3);
  assert.deepEqual(phone.map((l: any) => l.via.length), [3, 2]);
  assert.equal(phone[0].to, phone[1].from);
  assert.equal(phone[1].to, 'Night');
});

test('each travel mode its own link; every public transport ride one of its own; a ferry is named without a link', async () => {
  const links = (await setup([1, 2, 3, 4, 5].map(item), [leg(0, 1), leg(1, 2, 'walk'), leg(2, 3, 'transit'), leg(3, 4, 'transit', { line: 'Bus 5' }), leg(4, 5, 'ferry')]))();
  assert.deepEqual(links.map((l: any) => [l.mode, l.from, l.to]), [
    ['driving', 'Start', S(1)], ['walking', S(1), S(2)], ['transit', S(2), S(3)], ['transit', S(3), S(4)], [undefined, undefined, undefined], ['driving', S(5), 'Night']]);
  assert.deepEqual([links[4]!.label, links[4]!.sub, links[4]!.url], ['Ferry: Stop 4 → Stop 5', 'not in Google Maps', null]);
});

// A day in and out of a city by public transport: no way from the city's middle to the first stop, the bus on to the next town.
async function city(items: any[], travel: any[] = [], pins: any[] = []) {
  const s = await memStore();
  await s.addUser('Sam', 'sam', '1');
  const t = await saveTrip(s, { name: 'VN', countries: ['VN'], members: ['Sam'], start_date: '2027-09-01', end_date: '2027-09-05', transport: 'public', start_place: { name: 'Hanoi', lat: 21.0242, lng: 105.8406 } });
  const st = await saveStops(s, t.id, [{ place_name: 'Sapa', lat: 22.3334, lng: 103.8427, nights: 4 }]);
  await saveDay(s, { trip_id: t.id, day_no: 1, stop_id: st.stops[0].id, items, travel });
  const { page, state } = await seededPage(s, t.id);
  state.pins = pins;
  return page.dayMapLinks(page.curPlan(), page.curPlan().days[0]);
}
const lake = { title: 'Morning walk with coffee', place_name: 'Hoan Kiem Lake', lat: 21.0288, lng: 105.8522, start_time: '08:30', minutes: 75 };
const lunch = { title: 'Early lunch at Tầm Vị', place_name: 'Tầm Vị', lat: 21.0393, lng: 105.8133, start_time: '10:15', minutes: 75 };
const sapa = { title: 'Stroll', place_name: 'Sapa', lat: 22.33337, lng: 103.84266, start_time: '17:30', minutes: 90 };

test('a planned bus gets its link; the way from the middle of the city to the first stop is not made up', async () => {
  const links = await city([lake, lunch, sapa], [
    { from: 'Hoan Kiem Lake', to: 'Tầm Vị', mode: 'taxi', minutes: 10, from_pt: { lat: 21.0288, lng: 105.8522 }, to_pt: { lat: 21.0393, lng: 105.8133 } },
    { from: 'Tầm Vị', to: 'Sapa', mode: 'bus', minutes: 285, depart: '11:45', arrive: '16:30', line: 'Limousine bus', from_pt: null, to_pt: null }]);
  assert.deepEqual(links.map((l: any) => [l.label, l.sub]), [['Taxi: Hoan Kiem Lake → Tầm Vị', null], ['Bus: Tầm Vị → Sapa', 'leaves 11:45 · Limousine bus']]);
  assert.deepEqual(read(links[0].url), { names: ['Hoan Kiem Lake', 'Tầm Vị'], spots: ['21.0288,105.8522', '21.0393,105.8133'], mode: 'driving' });
  assert.deepEqual(read(links[1].url), { names: ['Tầm Vị', 'Sapa'], spots: ['21.0393,105.8133', '22.33337,103.84266'], mode: 'transit' });
});

test('a saved place whose spot is only an estimate is looked up by name; one from the map or put there by hand keeps its spot', async () => {
  const id = 'aaaaaaaa-0000-4000-8000-000000000001', town = 'aaaaaaaa-0000-4000-8000-000000000002';
  const pin = { id, place_name: 'Tầm Vị', region: 'Hanoi', country: 'VN', lat: 21.0393, lng: 105.8133, geo_source: 'claude', precision: 'exact', category: 'food', manual: false };
  const osm = { id: town, place_name: 'Sapa', region: 'Lao Cai', country: 'VN', lat: 22.33337, lng: 103.84266, geo_source: 'osm', precision: 'region', manual: false };
  const day = [lake, { ...lunch, pin_id: id }, { ...sapa, pin_id: town }];
  const ways = [{ from: 'Hoan Kiem Lake', to: 'Tầm Vị', mode: 'taxi', minutes: 10, from_pt: { lat: 21.0288, lng: 105.8522 }, to_pt: { lat: 21.0393, lng: 105.8133 } },
    { from: 'Tầm Vị', to: 'Sapa', mode: 'bus', minutes: 285, depart: '11:45', line: 'Limousine bus', from_pt: null, to_pt: null }];
  const links = await city(day, ways, [pin, osm]);
  assert.deepEqual(links.map((l: any) => read(l.url)), [
    { names: ['Hoan Kiem Lake', 'Tầm Vị, Hanoi, VN'], spots: ['21.0288,105.8522', 'look up'], mode: 'driving' },
    { names: ['Tầm Vị, Hanoi, VN', 'Sapa'], spots: ['look up', '22.33337,103.84266'], mode: 'transit' }]);
  for (const more of [{ geo_source: 'osm' }, { geo_source: 'manual' }, { manual: true }, { precision: 'area' }, { region: null }, { category: 'hike' }])
    assert.equal(read((await city(day, ways, [{ ...pin, ...more }, osm]))[0].url)!.spots[1], '21.0393,105.8133', JSON.stringify(more));
});

test('a name with a slash stays one stop; a day in one spot opens that place', async () => {
  const cafe = { ...lunch, place_name: 'Café 1/2 & more' };
  const [l] = await city([lake, cafe]);
  assert.deepEqual(read(l.url)!.names, ['Hoan Kiem Lake', 'Café 1 2 & more']);
  const s = await memStore();
  await s.addUser('Sam', 'sam', '1');
  const t = await saveTrip(s, { name: 'VN', countries: ['VN'], members: ['Sam'], start_place: { name: 'Hanoi', lat: 21.0242, lng: 105.8406 } });
  await saveDay(s, { trip_id: t.id, day_no: 1, items: [lake] });
  const { page } = await seededPage(s, t.id);
  const links = page.dayMapLinks(page.curPlan(), page.curPlan().days[0]);
  assert.equal(links.length, 1);
  assert.match(links[0].url, /maps\/search\/\?api=1&query=Hoan\+Kiem\+Lake/);
});

test('a link too long for Google goes by spots', async () => {
  const long = (k: number) => ({ ...item(k), place_name: 'Ệ'.repeat(60) + k });
  const [l] = (await setup([1, 2, 3, 4, 5, 6].map(long)))();
  assert.ok(l.url.length <= 2048);
  assert.equal(new URL(l.url).searchParams.get('waypoints')!.split('|')[0], '-37.1,175');
});

test('nothing to navigate: no link', async () => {
  const s = await memStore();
  await s.addUser('Sam', 'sam', '1');
  const t = await saveTrip(s, { name: 'NZ', countries: ['NZ'], members: ['Sam'] });
  await saveDay(s, { trip_id: t.id, day_no: 1, items: [{ title: 'Rest' }] });
  const { page } = await seededPage(s, t.id);
  assert.deepEqual(page.dayMapLinks(page.curPlan(), page.curPlan().days[0]), []);
});

test('one place: by name with its region and country; a pin put there by hand by its spot', async () => {
  const s = await memStore();
  const { page } = await seededPage(s, 'x');
  const q = (p: any) => new URL(page.placeMapUrl(p)).searchParams.get('query');
  const p = { place_name: 'Fish & Chips #1', region: 'Otago (Haast Pass)', country: 'NZ', lat: -44.1, lng: 169.3 };
  assert.equal(q(p), 'Fish & Chips #1, Otago, NZ');
  assert.equal(q({ ...p, manual: true }), '-44.1,169.3');
  assert.equal(q({ lat: -44.1, lng: 169.3 }), '-44.1,169.3');
});
