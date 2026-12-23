import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Page } from 'playwright-core';
import { startWorld, type World } from './world.js';

// How the map opens (the whole world, or an open trip's countries) and how it looks (Settings > Appearance).
let w: World, p: Page;
const ids: Record<string, string> = {};
before(async () => {
  w = await startWorld();
  await w.store(async (s) => {
    const spots: [string, string, string, number, number, string, boolean][] = [
      ['Robin', 'Cathedral Cove', 'NZ', -36.828, 175.79, 'osm', false], ['Robin', 'Roys Peak', 'NZ', -44.69, 169.05, 'osm', false],
      ['Kim', 'Belém Tower', 'PT', 38.6916, -9.216, 'osm', false]];
    for (const n of ['Robin', 'Kim']) ids[n] = (await s.addUser(n, `${n}.ig`, n)).id;
    for (const [who, name, cc, lat, lng, src] of spots) {
      const [r] = await s.execute(`insert into reels (mid, user_id, status) values ('${name}', '${ids[who]}', 'placed') returning id`);
      await s.execute(`insert into pins (reel_id, place_name, lat, lng, country, category, geo_source) values ('${r!.id}', '${name}', ${lat}, ${lng}, '${cc}', 'viewpoint', '${src}')`);
    }
  });
  p = await w.open();
});
after(() => w?.close());

const place = (q: Page) => q.locator('#placeLbl').innerText();
/** How many degrees of longitude the map shows (the page's own variables: its script is not a module). */
const wide = (q: Page) => q.evaluate('(() => { const b = map.getBounds(); return b.getEast() - b.getWest(); })()') as Promise<number>;
const pick = async (q: Page, opener: string, item: string) => { await q.locator(opener).click(); await q.locator('#pop').getByText(item).first().click(); };
const loaded = (q: Page) => q.locator('#counts').getByText(/place/).waitFor();
const counts = (q: Page, t: string) => q.locator('#counts').getByText(t).waitFor();

test('the map opens on the whole world, also after picking someone with no places in the country on screen', async () => {
  await loaded(p);
  await counts(p, '2 places');
  assert.equal(await place(p), 'World');
  assert.ok((await wide(p)) > 200, `${await wide(p)} degrees`);
  await pick(p, '#placeBtn', 'New Zealand');
  assert.equal(await place(p), 'New Zealand');
  await pick(p, '#scopeBtn', 'Everyone');
  assert.equal(await place(p), 'New Zealand', 'they have places there: the map stays');
  await pick(p, '#scopeBtn', 'Kim');
  assert.equal(await place(p), 'World');
  await p.waitForTimeout(700);
  assert.ok((await wide(p)) > 200);
});

test('an open trip opens on its countries: one, or all of them', async () => {
  const trip = (id: string, name: string, countries: string[]) => p.evaluate(`state.db.doc("trips/${id}").set(${JSON.stringify({ id, name, country: countries[0], countries, owner_id: ids.Robin, created_at: new Date().toISOString(), members: [ids.Robin, ids.Kim], excluded: [], prefs: {}, phase: 'frame', stops: [], wish: {}, rev: 1 })})`);
  await trip('11111111-1111-4111-8111-111111111111', 'Coast', ['NZ']);
  await trip('22222222-2222-4222-8222-222222222222', 'Long way', ['PT', 'ES']);
  for (const [name, label, min, max] of [['Coast', null, 8, 80], ['Long way', 'Whole trip', 10, 100]] as const) {
    await p.reload(); await loaded(p);
    await pick(p, '#scopeBtn', name);
    await p.reload(); await loaded(p);
    await p.locator('#scopeName').getByText(name).waitFor();
    if (label) assert.equal(await place(p), label);
    const d = await wide(p);
    assert.ok(d > min && d < max, `${name}: ${d} degrees`);
  }
});
