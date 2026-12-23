import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { clicks, mapCopied, noErrors, worldWith } from './steps.js';
import type { World } from './world.js';

// The street map around the pins, copied to storage for the phone.
let w: World;
const test = clicks('map-copy', () => w);
before(async () => {
  w = await worldWith('places');
});
after(() => w?.close());

test('the computer copies the map around the pins to storage; the phone draws it, with coarser tiles away from them', async () => {
  const p = await w.open({ host: 'late' });
  await mapCopied(p);
  const phone = await w.open({ phone: true });
  const shown = (lng: number, lat: number, zoom: number) => phone.waitForFunction(`(() => {
    if (window.at !== "${lng},${lat},${zoom}") { window.at = "${lng},${lat},${zoom}"; map.jumpTo({ center: [${lng}, ${lat}], zoom: ${zoom} }); return false; }
    const names = map.querySourceFeatures("openmaptiles", { sourceLayer: "place" }).map((f) => Object.keys(f.properties).sort().join());
    return baseKey === "copy-light" && names.length > 0 && names.every((n) => n === "class,name") && !map.querySourceFeatures("openmaptiles", { sourceLayer: "housenumber" }).length;
  })()`, null, { polling: 300 });
  await shown(175.79, -36.83, 13); // at a pin: the finest level, stretched
  await shown(175.28, -37.79, 12); // 100 km away: only a coarser level was copied
  assert.deepEqual((phone as any).errors, []);
});

test('no script errors on the way', async () => noErrors(w));
