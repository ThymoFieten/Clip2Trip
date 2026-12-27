import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import type { Page } from 'playwright-core';
import { btn, clicks, menu, noErrors, panel, see, toast, worldWith } from './steps.js';
import type { World } from './world.js';

// A trip from nothing: people, dates, wishlist, route, days, bookings; deleted and put back.
let w: World, desk: Page;
const test = clicks('plan', () => w);
before(async () => {
  w = await worldWith('places');
  desk = await w.open();
});
after(() => w?.close());

test('a solo trip: one person is enough, nobody is not', async () => {
  await menu(desk, '#scopeBtn', 'New trip');
  await panel(desk).getByLabel('Name', { exact: true }).fill('Solo trip');
  await panel(desk).getByLabel('Country').selectOption('NZ');
  for (const who of ['Robin', 'Kim']) await panel(desk).getByLabel(who).uncheck();
  await see(desk, 'Pick who is going.');
  await btn(desk, 'Create trip').click();
  await toast(desk, 'A trip has 1 to 10 people');
  await panel(desk).getByLabel('Robin').check();
  await see(desk, /places? in New Zealand from 1 list\./);
  await btn(desk, 'Create trip').click();
  await toast(desk, 'Trip created');
  await desk.locator('#planBtn').click();
  await see(desk, 'When and where?');
  await btn(desk, 'Details').click();
  await btn(desk, /Delete trip/).click();
  await btn(desk, 'Delete trip').click();
  await toast(desk, 'Trip deleted');
});

test('a trip: create it, set the dates, start and end', async () => {
  await menu(desk, '#scopeBtn', 'New trip');
  await panel(desk).getByLabel('Name', { exact: true }).fill('Coast trip');
  await panel(desk).getByLabel('Country').selectOption('NZ');
  for (const who of ['Robin', 'Kim']) await panel(desk).getByLabel(who).check();
  await see(desk, '2 places in New Zealand from 2 lists.');
  await btn(desk, 'Create trip').click();
  await toast(desk, 'Trip created');
  await desk.locator('#planBtn').click();
  await see(desk, 'When and where?');
  await panel(desk).locator('summary', { hasText: 'Dates' }).click();
  await panel(desk).getByLabel('First day').fill('2027-02-01');
  await panel(desk).getByLabel('Last day').fill('2027-02-03');
  await see(desk, /1–3 Feb/);
  await btn(desk, 'Details').click();
  // A save can redraw the panel right after the tap on a row: the row stays open.
  const start = panel(desk).locator('summary', { hasText: /^Start/ });
  assert.equal(await start.evaluate((el: HTMLElement) => {
    el.click(); (globalThis as any).renderAll();
    return [...document.querySelectorAll<HTMLDetailsElement>('#panel details')].filter((d) => d.open).map((d) => d.innerText.split('\n')[0]).join();
  }), 'Start');
  await start.click();
  for (const row of ['Start', 'End']) {
    const field = panel(desk).locator('details', { has: desk.locator('summary', { hasText: new RegExp(`^${row}`) }) });
    await field.locator('summary').first().click();
    await field.getByRole('combobox').pressSequentially('Auck', { delay: 200 }); // slow: the save of the row before comes in between
    const option = field.getByRole('option', { name: /Auckland/ });
    await option.waitFor();
    assert.doesNotMatch(await field.getByRole('listbox').innerText(), /null/);
    await option.click();
    await field.locator('summary', { hasText: 'Auckland' }).first().waitFor();
  }
  await btn(desk, 'Car').click();
  await see(desk, '✓ Saved');
  await btn(desk, 'Open the plan').click();
  await see(desk, /2 nights.*Auckland → Auckland/);
});

test('the wishlist: the model suggests, a tap decides', async () => {
  w.ai.push({ has: 'into a wishlist', answer: (prompt) => ({ summary: 'Beaches', places: [...prompt.matchAll(/"id":"([0-9a-f]+)"/g)].map((m) => ({ id: m[1], verdict: 'must', why: 'Both want it' })) }) });
  await btn(desk, /^Places/).click();
  await btn(desk, /Use fake-vision|Suggest/).click();
  if (await btn(desk, 'Suggest').isVisible()) await btn(desk, 'Suggest').click();
  await btn(desk, 'Use them').click();
  await btn(desk, /^Next open area/).click();
  await panel(desk).getByRole('group', { name: 'Verdict for Hot Water Beach' }).getByRole('button', { name: 'Nice' }).click();
  await see(desk, /Saved/);
  await btn(desk, 'Previous area').click();
  await panel(desk).getByRole('button', { name: 'Must', pressed: true }).waitFor();
});

test('the route: the model proposes, nights are changed by hand', async () => {
  w.ai.push({ has: 'You plan the route of a trip', answer: () => ({ summary: 'Stay at the beach', options: [{ label: 'Coast', tradeoff: 'One base', stops: [{ place_name: 'Hahei', lat: -36.84, lng: 175.8, nights: 1, leg_minutes: 150, leg_mode: 'drive' }] }] }) });
  await btn(desk, /^Itinerary/).click();
  await btn(desk, 'Plan route').click();
  await btn(desk, 'Plan route').click();
  await see(desk, 'One base');
  await btn(desk, 'Use this route').click();
  await see(desk, '1 of 2 nights');
  await btn(desk, 'One night more at Hahei').click();
  await see(desk, '2 of 2 nights');
  await see(desk, '✓ Saved');
  await btn(desk, 'Done').click();
  await see(desk, 'Plan 3 open days');
});

test('the days: draft, ask for a change, accept; one by hand; a booking ticked off', async () => {
  const place = (prompt: string, name: string) => new RegExp(`"id":"([0-9a-f]+)","name":"${name}"`).exec(prompt)?.[1] ?? null;
  w.ai.push({ has: 'You plan day ', answer: (prompt) => ({
    summary: 'Cove and back', tips: 'Bring water',
    items: [{ start_time: prompt.includes('later please') ? '11:00' : '09:30', minutes: 120, title: 'Walk to the cove', place_id: place(prompt, 'Cathedral Cove'), book_ahead: true, book_note: 'Book the shuttle', cost: 15, currency: 'NZD' }],
    travel: [{ from: 'Auckland', to: 'Hahei', mode: 'drive', minutes: 150, est: true, from_pt: { lat: -36.85, lng: 174.76 }, to_pt: { lat: -36.84, lng: 175.8 } }],
  }) });
  await btn(desk, /^Day 1,/).click();
  await btn(desk, 'Draft').click();
  await see(desk, '09:30');
  await panel(desk).getByLabel('Ask fake-vision for a change').fill('later please');
  await btn(desk, 'Ask').click();
  await see(desk, '11:00');
  await btn(desk, 'Accept').click();
  await toast(desk, 'Day 1 saved');
  await btn(desk, 'Next day').click();
  await panel(desk).locator('summary', { hasText: /by hand|Add something/ }).click();
  await panel(desk).getByLabel('Add to day 2').fill('Hot Water Beach');
  await btn(desk, 'Add').click();
  await toast(desk, 'Hot Water Beach added to day 2');
  await see(desk, 'Open day in Google Maps');
  // Another site opens through a real link, also from a menu: claude.ai blocks window.open.
  await desk.context().route('https://www.google.com/**', (r) => r.fulfill({ body: 'maps' }));
  await desk.evaluate(() => { window.open = () => { throw new Error('window.open'); }; });
  await btn(desk, 'More for Hot Water Beach').click();
  const [opened] = await Promise.all([desk.context().waitForEvent('page'), desk.locator('#pop').getByText('Open in Google Maps').click()]);
  assert.match(opened.url(), /google\.com\/maps\/search\/\?api=1&query=-36\.\d+%2C17\d\.\d+/); // moved by hand above: that exact spot
  await opened.close();
  await desk.locator('#pop').waitFor({ state: 'hidden' });
  await btn(desk, 'All days').click();
  await btn(desk, /^Bookings/).click();
  await panel(desk).getByLabel('Not booked yet: Walk to the cove').click(); // the row moves under Booked with another label
  await see(desk, 'Everything is booked.');
});

test('a deleted trip comes back whole from the copy on the computer', async () => {
  const docs = async () => Object.fromEntries((await w.store((s) => s.listKv('doc:trips/'))).map(({ k, v }) => { const { rev, at, ...d } = JSON.parse(v); return [k, d]; }));
  await desk.locator('#settingsBtn').click();
  await btn(desk, 'Copy now').click();
  await toast(desk, 'Copied 1 trip to this computer');
  // The reload after it may time a drive that was only estimated (a change of its own), so once more until nothing is new.
  const done = desk.locator('.toast').getByText('The copies are up to date');
  for (let i = 0; i < 4 && !(await done.isVisible()); i++) { await desk.waitForTimeout(1500); await btn(desk, 'Copy now').click(); await desk.waitForTimeout(500); }
  assert.ok(await done.isVisible());
  const before = await docs();
  assert.ok(Object.keys(before).length > 1, 'a trip with days');
  await desk.locator('#tripBtn').click();
  await btn(desk, 'Delete trip…').click();
  await panel(desk).locator('.confirm .btn.danger').click();
  await toast(desk, 'Trip deleted');
  assert.deepEqual(await docs(), {});
  await desk.locator('#settingsBtn').click();
  await panel(desk).locator('summary', { hasText: 'Put a copy back' }).click();
  await see(desk, 'This trip is deleted');
  await btn(desk, /^Put back/).click();
  await btn(desk, 'Bring it back').click();
  await toast(desk, /is back as it was on/);
  assert.deepEqual(await docs(), before);
  await desk.locator('#scopeBtn').click();
  await desk.locator('#pop').getByText(Object.values(before).find((d: any) => d.name)!.name).first().click();
  await desk.locator('#tripBtn').click();
});

test('deleting the trip keeps the places', async () => {
  await btn(desk, 'Delete trip…').click();
  await panel(desk).locator('.confirm .btn.danger').click();
  await toast(desk, 'Trip deleted');
  await menu(desk, '#scopeBtn', 'Everyone');
  await desk.locator('#counts').getByText('3 places').waitFor();
});

test('no script errors on the way', async () => noErrors(w));
