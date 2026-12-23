import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { loadMap, loadPlanCopy, reelFrames, saveChanges } from '../lib/local/map-api.js';
import type { Store } from '../lib/local/store.js';
import { memStore } from './helpers/mem-store.js';
import { BASE, slice } from './helpers/map-page.js';

// The map's fixed operations (lib/local/map-api.ts): what used to be SQL built in the page.
async function reel(s: Store, status = 'new', frames = 3): Promise<string> {
  const [r] = await s.execute(`insert into reels (mid, kind, status) values ('${randomUUID()}', 'ig_reel', '${status}') returning id`);
  if (frames) await s.replaceFrames(r!.id, Array.from({ length: frames }, (_, i) => 'QUJD' + i));
  return r!.id;
}
const pin = (over: Record<string, unknown> = {}) => ({ id: randomUUID(), place_name: 'Roys Peak', lat: -44.6, lng: 168.98, category: 'hike', country: 'NZ', ...over });
const count = async (s: Store, sql: string) => Number((await s.execute(sql))[0]!.n);

test('place_reel inserts pins, keeps ids that stay, drops frames once placed', async () => {
  const s = await memStore();
  const r = await reel(s);
  const a = pin(), b = pin({ place_name: 'Lake Wanaka', category: 'weird' });
  const res = await saveChanges(s, [{ type: 'place_reel', reel_id: r, status: 'placed', pins: [a, b] }]);
  assert.deepEqual(res.pins.sort(), [a.id, b.id].sort());
  const rows = await s.execute(`select id, category, geo_source, created_at from pins order by created_at`);
  assert.deepEqual(rows.map((p) => p.id), [a.id, b.id], 'pins keep the reel order');
  assert.equal(rows[1]!.category, 'other', 'unknown category becomes other');
  assert.equal(rows[0]!.geo_source, 'claude');
  assert.equal(await count(s, `select count(*)::int n from reel_frames`), 0);
  // Placed again with one place: a stays (same id, new name), b goes.
  await saveChanges(s, [{ type: 'place_reel', reel_id: r, status: 'placed', pins: [{ ...a, place_name: 'Roys Peak Track' }] }]);
  assert.deepEqual(await s.execute(`select id, place_name from pins`), [{ id: a.id, place_name: 'Roys Peak Track' }]);
});

test('an unplaced reel keeps its frames; a batch is all or nothing', async () => {
  const s = await memStore();
  const r = await reel(s), r2 = await reel(s);
  await saveChanges(s, [{ type: 'place_reel', reel_id: r, status: 'unplaced', error: 'no OSM match', pins: [pin()] }]);
  assert.equal(await count(s, `select count(*)::int n from reel_frames where reel_id = '${r}'`), 3);
  // The second change is invalid: nothing of the batch is saved.
  await assert.rejects(saveChanges(s, [{ type: 'reel_status', reel_id: r2, status: 'skipped' }, { type: 'reel_status', reel_id: r2, status: 'bogus' }]));
  assert.equal((await s.execute(`select status from reels where id = '${r2}'`))[0]!.status, 'new');
  // A failure inside the transaction (accept_join with a taken igsid) rolls back the earlier change too.
  await s.execute(`insert into users (name, slot, igsid) values ('A', 1, '111')`);
  await assert.rejects(saveChanges(s, [{ type: 'reel_status', reel_id: r2, status: 'skipped' }, { type: 'accept_join', user_id: randomUUID(), igsid: '111', name: 'B' }]));
  assert.equal((await s.execute(`select status from reels where id = '${r2}'`))[0]!.status, 'new');
});

test('no SQL gets through: text is data, unknown change types are refused', async () => {
  const s = await memStore();
  const r = await reel(s);
  await saveChanges(s, [{ type: 'tell_where', reel_id: r, where: "'); drop table pins; --", status: 'new' }]);
  assert.equal((await s.execute(`select note from reels where id = '${r}'`))[0]!.note, "Where: '); drop table pins; --");
  await saveChanges(s, [{ type: 'tell_where', reel_id: r, where: 'Wanaka', status: 'new' }]);
  assert.equal((await s.execute(`select note from reels where id = '${r}'`))[0]!.note, "Where: '); drop table pins; --\nWhere: Wanaka");
  await assert.rejects(saveChanges(s, [{ type: 'execute', query: 'delete from pins' }]));
  await assert.rejects(saveChanges(s, [{ type: 'reel_status', reel_id: "x' or 1=1 --", status: 'new' }]));
  await assert.rejects(saveChanges(s, [{ type: 'set_setting', key: 'schema_version', value: 'on' }]));
});

test('move, edit, delete and Pin locations', async () => {
  const s = await memStore();
  const r = await reel(s), r2 = await reel(s);
  const a = pin(), b = pin(), c = pin({ place_name: 'Blue Pools' });
  await saveChanges(s, [
    { type: 'place_reel', reel_id: r, status: 'unplaced', pins: [a] },
    { type: 'place_reel', reel_id: r2, status: 'placed', pins: [b, c] },
  ]);
  await saveChanges(s, [{ type: 'move_pins', pin_ids: [a.id], lat: -44.7, lng: 169.1, country: 'NZ' }]);
  assert.deepEqual(await s.execute(`select status from reels where id = '${r}'`), [{ status: 'placed' }], 'a moved hint places its reel');
  assert.equal(await count(s, `select count(*)::int n from reel_frames where reel_id = '${r}'`), 0);
  assert.deepEqual(await s.execute(`select lat, manual, geo_source from pins where id = '${a.id}'`), [{ lat: -44.7, manual: true, geo_source: 'manual' }]);

  await saveChanges(s, [{ type: 'edit_pin', pin_id: b.id, place_name: 'Roys Peak summit', category: 'viewpoint', blurb: 'Go early', country: 'NZ', others: [a.id] }]);
  assert.deepEqual(await s.execute(`select place_name, category, blurb from pins where id in ('${a.id}', '${b.id}') order by id = '${b.id}'`), [
    { place_name: 'Roys Peak summit', category: 'viewpoint', blurb: null },
    { place_name: 'Roys Peak summit', category: 'viewpoint', blurb: 'Go early' },
  ]);

  await saveChanges(s, [{ type: 'osm_moves', moves: [{ pin_id: a.id, lat: 1, lng: 1 }, { pin_id: c.id, lat: -44.1, lng: 169.3, precision: 'exact' }] }]);
  assert.deepEqual(await s.execute(`select lat from pins where id = '${a.id}'`), [{ lat: -44.7 }], 'a pin placed by hand is not moved');
  assert.deepEqual(await s.execute(`select lat, geo_source from pins where id = '${c.id}'`), [{ lat: -44.1, geo_source: 'osm' }]);

  await saveChanges(s, [{ type: 'delete_pin', pin_id: b.id }]);
  assert.deepEqual(await s.execute(`select status from reels where id = '${r2}'`), [{ status: 'placed' }], 'one pin left: still placed');
  await saveChanges(s, [{ type: 'delete_pin', pin_id: c.id }]);
  assert.deepEqual(await s.execute(`select status from reels where id = '${r2}'`), [{ status: 'skipped' }], 'last pin gone: skipped');
});

test('claims, join requests, and loadMap / reelFrames', async () => {
  const s = await memStore();
  await s.setKv('conv:1', 'x');
  const r = await reel(s), done = await reel(s, 'placed');
  const one = await saveChanges(s, [{ type: 'claim_reels', page: 'pageone1', reel_ids: [r, done] }]);
  assert.deepEqual(one.claimed, [r], 'only waiting reels can be claimed');
  assert.deepEqual((await saveChanges(s, [{ type: 'claim_reels', page: 'pagetwo2', reel_ids: [r] }])).claimed, []);
  assert.deepEqual((await saveChanges(s, [{ type: 'claim_reels', page: 'pageone1', reel_ids: [r] }])).claimed, [r], 'a page renews its own claim');
  await saveChanges(s, [{ type: 'release_claims', page: 'pageone1' }]);
  assert.deepEqual((await saveChanges(s, [{ type: 'claim_reels', page: 'pagetwo2', reel_ids: [r] }])).claimed, [r]);

  // A claim older than 30 min has run out (a map closed mid-run).
  await s.execute(`update kv set v = split_part(v, ' ', 1) || ' ' || (extract(epoch from now())::bigint - 3600) where k = 'claim:${r}'`);
  assert.deepEqual((await saveChanges(s, [{ type: 'claim_reels', page: 'pageone1', reel_ids: [r] }])).claimed, [r]);
  assert.equal(await s.getKv('conv:1'), 'x', 'other settings are left alone');
  // Read and left unplaced, then sent back by "Tell Claude where": another map may take it at once.
  await saveChanges(s, [{ type: 'reel_status', reel_id: r, status: 'unplaced', error: 'where?' }]);
  await s.execute(`update reels set status = 'new' where id = '${r}'`);
  assert.deepEqual((await saveChanges(s, [{ type: 'claim_reels', page: 'pagetwo2', reel_ids: [r] }])).claimed, [r], 'a settled reel gave its claim back');

  await s.saveJoinRequest('222', { username: 'Vera', status: 'new' });
  await s.saveJoinRequest('333', { status: 'new' });
  const uid = randomUUID();
  await saveChanges(s, [{ type: 'accept_join', user_id: uid, igsid: '222', name: ' Vera ', username: 'Vera' }, { type: 'join_status', igsid: '333', status: 'ignored' }]);
  assert.deepEqual(await s.execute(`select id, name, slot, ig_username from users`), [{ id: uid, name: 'Vera', slot: 1, ig_username: 'vera' }]);
  assert.equal(await s.getKv('conv:1'), null, 'chats are read again');
  await assert.rejects(saveChanges(s, [{ type: 'set_setting', key: 'pin_replies', value: 'on' }]));

  const m = await loadMap(s);
  assert.equal(m.reels.length, 2);
  assert.deepEqual(m.users.map((u) => u.name), ['Vera']);
  assert.deepEqual(m.requests.map((q) => [q.igsid, q.status]), [['333', 'ignored']]);
  assert.deepEqual(m.settings, { pin_replies: 'off' }, 'the switch in a map published before 2026-12-23 stays off');
  assert.equal(m.reels.find((x) => x.id === r)!.has_frames, true);

  assert.deepEqual(await reelFrames(s, { reel_id: r }), { count: 3, frames: [] });
  assert.deepEqual((await reelFrames(s, { reel_id: r, idx: [2, 0] })).frames, [{ idx: 0, b64: 'QUJD0' }, { idx: 2, b64: 'QUJD2' }]);
  await assert.rejects(reelFrames(s, { reel_id: r, idx: Array.from({ length: 13 }, (_, i) => i) }), /12/);
});

test('loadMap: the newest 500 reels plus older ones with a pin; posts say whether the bot asked; cover-only reels are known', async () => {
  const s = await memStore();
  await s.execute(`insert into reels (mid, kind, status, received_at) select 'r' || i, 'ig_reel', 'new', now() - (i || ' minutes')::interval from generate_series(3, 502) i`);
  await s.execute(`insert into reels (mid, kind, status, media_via) values ('asked', 'unsupported', 'unsupported', null), ('cover', 'ig_reel', 'placed', 'cover')`);
  const [old] = await s.execute(`select id from reels where mid = 'r502'`);
  await s.execute(`insert into pins (reel_id, place_name, lat, lng, evidence) values ('${old!.id}', 'Old place', 1, 2, 'caption')`);
  await s.setKv('replied:asked', '2026-12-09T10:00:00Z');
  const m = await loadMap(s);
  assert.equal(m.reels.length, 501);
  assert.ok(m.reels.some((r) => r.id === old!.id), 'an old reel with a pin is loaded');
  assert.deepEqual(m.reels.filter((r) => r.asked).map((r) => r.kind), ['unsupported']);
  assert.equal(m.reels.filter((r) => r.media_via === 'cover').length, 1);
  assert.deepEqual([m.pins[0]!.evidence, typeof m.pins[0]!.lat], ['caption', 'number']);
});

// The page's side of two writes (artifact/map.html).
const pageCode = (s: Store, state: any, body: string, out: string) => new Function('state', 'write',
  BASE +
  'const EVIDENCE = ["tag", "caption", "note", "voiceover", "on_screen", "visual"]; const uuid4 = () => crypto.randomUUID();' +
  'const normPin = (p) => p; const loadData = async () => {};' +
  'const reelById = () => null; const pinsForReel = (id) => state.pins.filter((p) => p.reel_id === id);' +
  body + `; return ${out};`)(state, (c: any) => saveChanges(s, c));

test('the page: a reel read again keeps the pin ids of places that stay, so plans keep pointing at them', async () => {
  const s = await memStore();
  const r = await reel(s), state: any = { mode: 'sql', reels: [], pins: [], frames: new Map(), evidenceCols: true };
  const save = pageCode(s, state, slice('// ---------- Writes', '// Trips: a trip follows') + slice('function nameKey', 'function distanceKm') + slice('// Frames only exist so Claude', '// The answer as JSON'), 'opInsertPins');
  const cove = { place_name: 'Cathedral Cove', lat: -36.83, lng: 175.79, category: 'beach', country: 'NZ' };
  const [first] = await save({ id: r }, [cove], 'placed', null);
  state.pins = [{ ...first, reel_id: r }];
  const again = await save({ id: r }, [{ ...cove, place_name: 'cathedral  cove', evidence: 'tag', evidence_quote: '📍 Cathedral Cove' }, { ...cove, place_name: 'Hahei Beach' }], 'placed', null);
  assert.equal(again[0].id, first.id, 'same place, other spelling');
  assert.notEqual(again[1].id, first.id);
  assert.deepEqual(await s.execute('select place_name, evidence_quote from pins order by created_at'), [{ place_name: 'cathedral  cove', evidence_quote: '📍 Cathedral Cove' }, { place_name: 'Hahei Beach', evidence_quote: null }]);
});

test('the page: "Tell Claude where" downloads a reel without frames again, else it only waits to be read', async () => {
  const s = await memStore();
  const a = await reel(s, 'unplaced', 0), b = await reel(s, 'unplaced');
  const tell = pageCode(s, { mode: 'sql', pins: [] }, slice('// A reel without frames (brought back', 'function startPlacing'), 'opTellWhere');
  const row = (id: string, has_frames: boolean) => ({ id, kind: 'ig_reel', permalink: 'https://www.instagram.com/reel/AAAAAA/', note: null, has_frames });
  assert.equal(await tell(row(a, false), 'Queenstown'), true);
  assert.equal(await tell(row(b, true), 'Wanaka'), false);
  assert.deepEqual(await s.execute(`select status, note from reels order by note`), [{ status: 'processing', note: 'Where: Queenstown' }, { status: 'new', note: 'Where: Wanaka' }]);
});

test('moving a place moves all its pins in one write; editing can change all of them or only one', async () => {
  const s = await memStore();
  const ids: string[] = [];
  for (const mid of ['m1', 'm2']) {
    const [r] = await s.execute(`insert into reels (mid, status, kind) values ('${mid}', 'placed', 'ig_reel') returning id`);
    const [p] = await s.execute(`insert into pins (reel_id, place_name, category, country, lat, lng) values ('${r!.id}', 'Cathedral Cove', 'beach', 'NZ', -36.8, 175.7) returning id, reel_id`);
    ids.push(p!.id as string);
  }
  const state: any = { mode: 'sql', reels: [], pins: ids.map((id) => ({ id, country: 'NZ', category: 'beach', place_name: 'Cathedral Cove' })), frames: new Map() };
  const writes: string[] = [];
  const code = BASE + 'const COUNTRIES = { NZ: {} };' +
    'const countryAt = () => "NZ"; const reelById = () => null; const forgetFrames = () => {};' +
    slice('// Moves every pin of a merged place', 'async function opAcceptHint') +
    slice('async function opEditPin', '// People: someone who DMed') + '; return { opMovePins, opEditPin };';
  const op = new Function('state', 'write', code)(state, (c: any) => { writes.push(c); return saveChanges(s, c); });
  await op.opMovePins(state.pins, -36.83, 175.79);
  assert.equal(writes.length, 1);
  const rows = await s.execute(`select lat, lng, geo_source from pins order by id`);
  assert.ok(rows.every((r: any) => Math.abs(r.lat + 36.83) < 1e-6 && r.geo_source === 'manual'));
  const [a, b] = state.pins;
  await op.opEditPin(a, { place_name: 'Cathedral Cove Walk', category: 'beach', blurb: 'only mine' }, state.pins);
  assert.equal(writes.length, 2);
  const names = await s.execute(`select id, place_name, blurb from pins`);
  assert.deepEqual(names.map((r: any) => r.place_name), ['Cathedral Cove Walk', 'Cathedral Cove Walk']);
  assert.equal(names.find((r: any) => r.id === b.id)!.blurb, null, 'the blurb stays per reel');
  assert.equal(b.place_name, 'Cathedral Cove Walk');
  await op.opEditPin(b, { place_name: 'Mares Leg Cove', category: 'beach' }); // only this one: splits it off
  assert.equal((await s.execute(`select place_name from pins where id = '${a.id}'`))[0]!.place_name, 'Cathedral Cove Walk');
});

test('copies of trip plans: one a day, the newest five per trip, listed without their contents', async () => {
  const s = await memStore();
  const id = randomUUID(), plan = { id, name: 'NZ', stamp: 'a', trip: { id, rev: 1 }, days: [{ day_no: 1 }] };
  for (let d = 1; d <= 6; d++) await s.setKv(`plan:${id}:2026-12-0${d}`, JSON.stringify({ ...plan, at: `2026-12-0${d}T10:00:00.000Z` }));
  await saveChanges(s, [{ type: 'keep_plans', plans: [plan] }]);
  await saveChanges(s, [{ type: 'keep_plans', plans: [{ ...plan, stamp: 'b' }] }]); // the same day: replaces
  const { plans } = await loadMap(s);
  assert.equal(plans.length, 5);
  assert.deepEqual([plans[0]!.id, plans[0]!.stamp, plans[4]!.key], [id, 'b', `${id}:2026-12-03`]);
  assert.ok(!('trip' in plans[0]!));
  assert.deepEqual((await loadPlanCopy(s, String(plans[0]!.key))).plan.days, [{ day_no: 1 }]);
});
