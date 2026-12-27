import assert from 'node:assert/strict';
import { test } from 'node:test';
// @ts-ignore plain script
import { demoPage } from '../artifact/tools/build-demo.mjs';
// @ts-ignore plain script
import { mock } from '../artifact/demo/data.mjs';
// @ts-ignore plain script
import { dayFaults } from '../artifact/src/daycheck.js';

test('demo page: still builds from the map, with the sample data in it', () => {
  const html: string = demoPage(); // throws when a line it changes is gone from the map
  assert.ok(html.includes('Iceland ring road') && !html.includes('const MOCK = null'));
  assert.ok(html.includes(`localStorage.setItem("clip2trip.trip", "${mock.trips[0].id}")`) && html.includes('"clip2trip.view"'), 'it opens on the trip');
});

test('demo data: every pin has its reel, every planned place exists, every day works', () => {
  const reels = new Set(mock.reels.map((r: any) => r.id)), pins = new Set(mock.pins.map((p: any) => p.id));
  assert.ok(mock.pins.every((p: any) => reels.has(p.reel_id)));
  assert.ok(mock.reels.every((r: any) => /^https:\/\/www\.tiktok\.com\/@[\w.]+\/video\/\d+$/.test(r.permalink)));
  for (const plan of Object.values<any>(mock.plans)) for (const d of plan.days) {
    assert.ok(d.items.every((i: any) => !i.pin_id || pins.has(i.pin_id)), `day ${d.day_no}`);
    assert.deepEqual(dayFaults(d.items, d.travel, plan.trip.prefs, ''), [], `day ${d.day_no}`);
  }
});
