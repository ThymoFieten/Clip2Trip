import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import type { Page } from 'playwright-core';
import { btn, clicks, fits, menu, noErrors, openAndCopy, openPlace, panel, see, toast, worldWith } from './steps.js';
import type { World } from './world.js';

// A phone: away from the computer on the saved copy, and connected to it over Wi-Fi.
let w: World, desk: Page, phone: Page;
const test = clicks('phone', () => w);
before(async () => {
  w = await worldWith('trip');
  desk = await openAndCopy(w);
});
after(() => w?.close());

test('phone, computer out of reach: the same places and plan from the saved copy, nothing that cannot work', async () => {
  phone = await w.open({ phone: true });
  await phone.locator('#scopeBtn').click();
  await phone.locator('#pop').getByText('Everyone').click();
  await phone.locator('#counts').getByText('3 places').waitFor({ state: 'attached' });
  for (const id of ['#empty', '#updateBtn', '#inboxBtn', '.toast']) assert.equal(await phone.locator(id).first().isVisible(), false, id);
  await fits(phone, 'map');
  await phone.locator('#listBtn').click();
  await see(phone, 'Hot Water Beach');
  await fits(phone, 'list');
  await panel(phone).getByText('Cathedral Cove').first().click();
  await see(phone, 'Saved 2 times');
  for (const name of ['Edit', 'Move']) assert.equal(await btn(phone, name).count(), 0, name);
  assert.match((await panel(phone).getByRole('link', { name: 'Google Maps' }).getAttribute('href'))!, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=Cathedral\+Cove/);
  await fits(phone, 'card');
  await phone.locator('#panelClose').click();
  await phone.locator('#settingsBtn').click();
  await see(phone, 'Saved copy');
  await see(phone, /Copied from your computer/);
  await see(phone, 'Troubleshooting');
  assert.equal(await panel(phone).getByText(/problems?$/).count(), 0, 'no computer is not a problem');
  await fits(phone, 'settings');
  await phone.locator('#panelClose').click();
});

test('phone: plan the trip there, the computer follows', async () => {
  await menu(phone, '#scopeBtn', 'Coast trip');
  await phone.locator('#planBtn').click();
  await see(phone, 'Travel times are estimates');
  await fits(phone, 'itinerary');
  await btn(phone, /^Day 3,/).click();
  await fits(phone, 'open day');
  await panel(phone).locator('summary', { hasText: /by hand|Add something/ }).click();
  await panel(phone).getByLabel('Add to day 3').fill('Ferry to town');
  await btn(phone, 'Add').click();
  await toast(phone, 'Ferry to town added to day 3');
  await btn(phone, 'All days').click();
  for (const tab of [/^Places/, /^Bookings/, /^Itinerary/]) { await btn(phone, tab).click(); await fits(phone, String(tab)); }
  await btn(phone, 'Edit route').click();
  await see(phone, '2 of 2 nights');
  await fits(phone, 'edit route');
  await btn(phone, 'Done').click();
  await menu(desk, '#scopeBtn', 'Coast trip');
  await desk.locator('#planBtn').click();
  await btn(desk, /^Itinerary/).click();
  await see(desk, 'Ferry to town');
});

test('npm start: switch it on, scan the code, use the whole map on the phone; switching it off ends that', async () => {
  const p = await w.open();
  await p.locator('#settingsBtn').click();
  const sw = panel(p).getByRole('switch', { name: 'Show map on phone' });
  assert.equal(await sw.isChecked(), false);
  await sw.click();
  await panel(p).getByRole('img', { name: /QR code/ }).waitFor();
  await fits(p, 'phone code');
  await btn(p, 'Anywhere (Tailscale)').click();
  await see(p, 'Tailscale must be on');
  await btn(p, 'Same Wi-Fi').click();
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await btn(p, 'Copy link').click();
  await toast(p, 'Link copied');
  const link = await p.evaluate(() => navigator.clipboard.readText());
  if (process.env.E2E_SHOTS) await panel(p).screenshot({ path: `${process.env.E2E_SHOTS}/phone-code.png` });

  const stranger = await w.open({ phone: true, at: link.split('#')[0]! });
  await stranger.getByText("This phone isn't connected").waitFor();

  const real = await w.open({ phone: true, at: link });
  await real.locator('#updateBtn').waitFor();
  assert.ok(!real.url().includes('k='), 'the key does not stay in the address');
  assert.equal(await real.evaluate(() => isSecureContext), false);
  await menu(real, '#scopeBtn', 'Everyone');
  await real.locator('#counts').getByText('3 places').waitFor({ state: 'attached' });
  await fits(real, 'map over Wi-Fi');
  await openPlace(real, 'Hot Water Beach');
  await btn(real, 'Edit').waitFor(); // pins can be changed here, unlike on the saved copy
  await fits(real, 'card over Wi-Fi');
  await real.locator('#panelClose').click();
  await real.locator('#settingsBtn').click();
  await see(real, 'Connected to your computer');
  assert.equal(await panel(real).getByRole('switch', { name: 'Show map on phone' }).count(), 0);
  if (process.env.E2E_SHOTS) await real.screenshot({ path: `${process.env.E2E_SHOTS}/phone-wifi.png` });
  await real.reload();
  await real.locator('#updateBtn').waitFor();
  assert.deepEqual([(p as any).errors, (real as any).errors], [[], []]);

  await sw.click();
  await panel(p).getByRole('img', { name: /QR code/ }).waitFor({ state: 'detached' });
  await p.locator('#phoneSwitch:enabled').waitFor(); // the server has answered
  await assert.rejects(real.goto(link.split('#')[0]!));
  await p.close();
});

test('no script errors on the way', async () => noErrors(w));
