import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveDay, saveStops, saveTrip } from './helpers/plan-fixture.js';
import { memStore } from './helpers/mem-store.js';
import { seededPage } from './helpers/map-page.js';

// "Open in Google Maps": which links a day gives, within what Google accepts (one mode a link, few stops between).
const at = (k: number) => ({ lat: -37 - k / 10, lng: 175 });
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
    const q = new URL(l.url).searchParams;
    return { label: l.label, sub: l.sub, from: q.get('origin'), to: q.get('destination'), via: q.get('waypoints')?.split('|') ?? [], mode: q.get('travelmode'), url: l.url };
  });
}

test('a driving day is one link: last night, the stops in order, tonight', async () => {
  const [l, ...more] = (await setup([item(1), item(2)]))();
  assert.equal(more.length, 0);
  assert.ok(l.url.startsWith('https://www.google.com/maps/dir/?api=1&'));
  assert.deepEqual([l.from, l.via, l.to, l.mode], ['-37,175', ['-37.1,175', '-37.2,175'], '-39,175', 'driving']);
  assert.deepEqual([l.label, l.sub], ['Drive: Start → Night', '2 stops between']);
});

test('more stops than a link takes: the next link goes on where the last one ended', async () => {
  const links = await setup([1, 2, 3, 4, 5, 6].map(item));
  assert.equal(links().length, 1, 'six fit in a computer browser');
  const phone = links(3);
  assert.deepEqual(phone.map((l: any) => l.via.length), [3, 2]);
  assert.equal(phone[0].to, phone[1].from);
  assert.equal(phone[1].to, '-39,175');
});

test('each travel mode its own link; every public transport ride one of its own; flights and ferries none', async () => {
  const links = (await setup([1, 2, 3, 4, 5].map(item), [leg(0, 1), leg(1, 2, 'walk'), leg(2, 3, 'transit'), leg(3, 4, 'transit', { line: 'Bus 5' }), leg(4, 5, 'ferry')]))();
  assert.deepEqual(links.map((l: any) => [l.mode, l.from, l.to]), [
    ['driving', '-37,175', '-37.1,175'], ['walking', '-37.1,175', '-37.2,175'], ['transit', '-37.2,175', '-37.3,175'], ['transit', '-37.3,175', '-37.4,175'],
    ['driving', '-37.5,175', '-39,175']]);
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
