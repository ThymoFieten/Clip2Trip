import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import type { Page } from 'playwright-core';
import { btn, clicks, fits, menu, noErrors, openAndCopy, openPlace, panel, see, toast, worldWith } from './steps.js';
import type { World } from './world.js';

// The map shared with others: an Editor plans along, a Viewer looks.
let w: World;
const test = clicks('shared', () => w);
before(async () => {
  w = await worldWith('trip', 'Ferry to town');
  await (await openAndCopy(w)).close();
});
after(() => w?.close());

test('shared with an Editor: they plan along, at the same moment too, and touch nothing but trips', async () => {
  const ed = await w.open({ as: 'editor' });
  await menu(ed, '#scopeBtn', 'Coast trip');
  for (const id of ['#updateBtn', '#inboxBtn', '.toast']) assert.equal(await ed.locator(id).first().isVisible(), false, id);
  await ed.locator('#planBtn').click();
  await see(ed, "until the map opens on the owner's computer");
  const add = async (p: Page, what: string) => {
    const box = panel(p).getByLabel('Add to day 3');
    if (!(await box.isVisible())) await panel(p).locator('summary', { hasText: /by hand|Add something/ }).click();
    await box.fill(what);
  };
  await btn(ed, /^Day 3,/).click(); await add(ed, 'Kayak');
  const own = await w.open(); // the owner, at the computer, has the same day open
  await menu(own, '#scopeBtn', 'Coast trip');
  await own.locator('#planBtn').click();
  await btn(own, /^Day 3,/).click(); await add(own, 'Picnic');
  await Promise.all([btn(ed, 'Add').click(), btn(own, 'Add').click()]);
  // Both saved, or one was told the day had changed: never a silent overwrite.
  const titles = async () => JSON.stringify((await w.store((s) => s.listKv('doc:trips/'))).map((r) => r.v));
  const told = (p: Page) => p.locator('.toast').getByText(/changed meanwhile|saving this trip too/).count();
  for (const [p, what] of [[ed, 'Kayak'], [own, 'Picnic']] as const) {
    for (let i = 0; i < 40 && !(await titles()).includes(what) && !(await told(p)); i++) await p.waitForTimeout(100);
    if (!(await titles()).includes(what)) { assert.ok(await told(p), what + ' was lost without a word'); await add(p, what); await btn(p, 'Add').click(); }
    await toast(p, what + ' added to day 3');
  }
  await see(ed, 'Picnic'); await see(own, 'Kayak'); // live on both screens, with the cursor still in the empty field
  const field = panel(ed).getByLabel('Add to day 3');
  assert.ok(await field.evaluate((el) => el === document.activeElement), 'the cursor stays');
  await field.fill('Half a wo'); // what is being typed is never thrown away
  await add(own, 'Swim'); await btn(own, 'Add').click(); await toast(own, 'Swim added to day 3');
  await ed.waitForTimeout(6000); // longer than the page's 4 s poll
  assert.equal(await field.inputValue(), 'Half a wo');
  await field.fill(''); await field.blur();
  await see(ed, 'Swim');
  const all = await titles();
  assert.ok(all.includes('Kayak') && all.includes('Picnic') && all.includes('Ferry to town'));

  await ed.locator('#panelClose').click();
  await menu(ed, '#scopeBtn', 'Everyone');
  await openPlace(ed, 'Hot Water Beach');
  for (const name of ['Edit', 'Move']) assert.equal(await btn(ed, name).count(), 0, name);
  await ed.locator('#panelClose').click();
  await ed.locator('#settingsBtn').click();
  await see(ed, /Copied from the owner's computer/);
  for (const t of ['Show map on phone', 'Trip plans', 'Improve estimated pins']) assert.equal(await panel(ed).getByText(t).count(), 0, t);
  await fits(ed, 'settings of an editor');
  await ed.waitForTimeout(9000); // the owner's page copies pins 3 s and the map 8 s after a load: theirs must not
  assert.deepEqual(await ed.evaluate(() => (window as any).__guest), { tools: [], refused: [] });
  assert.deepEqual([(ed as any).errors, (own as any).errors], [[], []]);
  await ed.close(); await own.close();
});

test('shared with a Viewer: they see the plan and can change nothing', async () => {
  const p = await w.open({ as: 'viewer' });
  await p.locator('#scopeBtn').click();
  await p.locator('#pop').getByText('Coast trip').waitFor();
  assert.equal(await p.locator('#pop').getByText('New trip').count(), 0);
  await p.locator('#pop').getByText('Coast trip').click();
  await p.locator('#planBtn').click();
  await see(p, 'Viewing the plan');
  for (const name of ['Edit route', 'Add']) assert.equal(await btn(p, name).count(), 0, name);
  await btn(p, /^Day 3/).click();
  await see(p, 'Kayak');
  assert.equal(await panel(p).getByLabel('Add to day 3').count(), 0);
  assert.deepEqual(await p.evaluate(() => (window as any).__guest), { tools: [], refused: [] });
  assert.deepEqual((p as any).errors, []);
  await p.close();
});

test('no script errors on the way', async () => noErrors(w));
