import assert from 'node:assert/strict';
import { after, before, test as nodeTest } from 'node:test';
import { writeFileSync } from 'node:fs';
import type { Page } from 'playwright-core';
import { loadMap } from '../../lib/local/map-api.js';
import { TOKEN } from '../helpers/fake-telegram.js';
import { startWorld, type World } from './world.js';

// Clicks through the whole app like a person would, on one running copy: each test goes on where the last one stopped
// (see world.ts for what is real and what is fake).
let w: World, desk: Page, phone: Page;
/** A test whose failure shows what was on the screen (and, with E2E_SHOTS=<folder>, keeps a screenshot). */
const test = (name: string, fn: () => Promise<void>) => nodeTest(name, async () => {
  try { await fn(); } catch (e) {
    for (const [k, p] of Object.entries({ desk, phone })) if (p && !p.isClosed()) {
      console.error(`--- ${k}: ${await p.locator('body').innerText()}\nerrors: ${(p as any).errors}`);
      if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/${k}.png` });
    }
    throw e;
  }
});
const ROBIN = 7, KIM = 8, SAM = 9;

const btn = (p: Page, name: string | RegExp, root = '#panel') => p.locator(root).getByRole('button', { name, exact: typeof name === 'string' }).first();
const panel = (p: Page) => p.locator('#panel');
const see = (p: Page, text: string | RegExp) => panel(p).getByText(text).first().waitFor();
const toast = (p: Page, text: string | RegExp) => p.locator('.toast').getByText(text).first().waitFor();
const menu = async (p: Page, opener: string, item: string | RegExp) => { await p.locator(opener).click(); await p.locator('#pop').getByText(item).first().click(); };
async function openPlace(p: Page, name: string) {
  await p.locator('#searchInput').fill(name);
  await p.locator('#searchInput').press('Enter');
  await panel(p).getByRole('heading', { name }).waitFor();
}
/** Nothing sticks out sideways, and every button you can see is on the screen. */
async function fits(p: Page, where: string) {
  const bad = await p.evaluate(() => {
    const out = document.documentElement.scrollWidth > innerWidth + 1 ? ['the page scrolls sideways'] : [];
    const box = document.querySelector('#panel')!;
    if (!(box as HTMLElement).hidden && box.scrollWidth > box.clientWidth + 1) out.push('the panel scrolls sideways');
    for (const b of document.querySelectorAll('button, input, select, a[href]')) {
      const r = b.getBoundingClientRect();
      if (r.width && !b.closest('.strip, .maplibregl-map, .sr') && (r.left < -1 || r.right > innerWidth + 1)) out.push(`${b.id || b.textContent || b.getAttribute('aria-label')} is off screen`);
    }
    return out;
  });
  assert.deepEqual(bad, [], where);
}
const pin = (place_name: string, lat: number, lng: number, o: object = {}) =>
  ({ place_name, search: place_name, country: 'NZ', lat, lng, category: 'beach', precision: 'exact', source: 'tag', quote: place_name, blurb: `About ${place_name}`, time_needed: '2 h', ...o });

before(async () => {
  w = await startWorld();
  await w.store(async (s) => {
    for (const [name, id] of [['Robin', ROBIN], ['Kim', KIM]] as const) await s.linkSender(`telegram:${id}`, (await s.addUser(name, `${name}.ig`, String(id))).id, `user${id}`);
  });
  desk = await w.open();
});
after(() => w?.close());

test('desktop app, nothing set up yet: the map says what to do', async () => {
  const p = await w.open({ host: 'off' });
  await p.locator('#empty').getByText("Your computer isn't connected").waitFor();
  await p.locator('#empty').getByText(/Run npm run setup/).waitFor();
  await btn(p, 'Try again', '#empty').waitFor();
  await p.close();
});

test('a new map: how to send the first reel, a sample link, and out of the way when asked', async () => {
  const card = desk.locator('#empty');
  await card.getByRole('heading', { name: 'Send your first reel' }).waitFor();
  assert.match(await card.locator('input').inputValue(), /^https:\/\/www\.tiktok\.com\/@[^/]+\/video\/\d+$/);
  await desk.locator('#updateBtn').click({ trial: true }); // the card does not cover it
  await fits(desk, 'the first screen');
  await btn(desk, 'Not now', '#empty').click();
  await card.waitFor({ state: 'hidden' });
  const token = process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_BOT_TOKEN;
  try {
    const p = await w.open();
    await p.locator('#empty').getByRole('heading', { name: 'Connect your bot' }).waitFor();
    await p.locator('#empty').getByText(/npm run setup/).waitFor();
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/connect-bot.png` });
    writeFileSync('.env', `TELEGRAM_BOT_TOKEN=${token}\n`); // what setup does, in its own process
    await btn(p, 'Check again', '#empty').click();
    await p.locator('#empty').getByRole('heading', { name: 'Send your first reel' }).waitFor();
    if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/first-reel.png` });
    await p.close();
  } finally { process.env.TELEGRAM_BOT_TOKEN = token; }
});

test('Update: shared reels come in, the model reads them, OpenStreetMap places them', async () => {
  w.share(ROBIN, 'TwoBeaches1', 'Two beaches: Cathedral Cove and Hot Water Beach');
  w.share(KIM, 'CoveAtDawn1', 'Cathedral Cove at dawn');
  w.share(ROBIN, 'HiddenSpot1', 'Hidden spot up north');
  w.share(KIM, 'KyotoGates1', 'Fushimi Inari Taisha before the crowds');
  w.say(SAM, 'hi, can I join?');
  const cove = pin('Cathedral Cove', -36.82, 175.79);
  // Reading a reel takes so long that the click on Update no longer counts.
  const slow = <T>(answer: T) => { (desk as any).lapsed = Date.now(); return answer; };
  w.ai.push(
    { has: 'Two beaches', answer: () => slow({ places: [cove, pin('Hot Water Beach', -36.88, 175.82)] }) },
    { has: 'at dawn', answer: () => slow({ places: [cove] }) },
    { has: 'Hidden spot', answer: () => slow({ places: [pin('Secret Falls', -35.6, 174.3, { source: 'visual', quote: null, category: 'viewpoint' })] }) },
    { has: 'before the crowds', answer: () => slow({ places: [pin('Fushimi Inari Taisha', 34.96, 135.77, { country: 'JP', category: 'viewpoint' })] }) },
  );
  await desk.locator('#inboxBtn').click();
  await desk.evaluate(() => new MutationObserver(() => { if (document.querySelector('#processBtn:enabled')) (window as any).sawProcess = true; }).observe(document.body, { childList: true, subtree: true }));
  await desk.locator('#updateBtn').click();
  // Reading takes longer than the desktop app lets a save follow a click: the results show at once and wait in the
  // page's storage; the next click anywhere in the map saves them, without a button.
  await see(desk, /Last run: 3 placed \(4 places\), 1 need a spot, 0 failed/);
  await desk.locator('#updateBtn[aria-busy=false]').waitFor();
  assert.ok(!await desk.evaluate(() => (window as any).sawProcess), 'one button: Update reads the reels itself, nothing to press meanwhile');
  assert.ok(((desk as any).gated ?? []).includes('save_changes'), 'the save after reading was refused, as in the app: this step tests the outbox');
  const settled = async () => Number((await w.store((s) => s.execute(`select count(*)::int as n from reels where status in ('placed', 'unplaced')`)))[0]!.n);
  assert.equal(await settled(), 0, 'not on the computer yet');
  await desk.locator('#outboxNote').getByText('4 read reels are on the map').waitFor();
  await desk.locator('#panelEyebrow').click(); // any click
  await desk.locator('#outboxNote').waitFor({ state: 'detached' });
  assert.equal(await settled(), 4, 'saved by that click');
  assert.equal(w.tg.sent.length, 1, 'only the stranger gets a message: how to join');
});

test('inbox: accept a guess, let someone in', async () => {
  await see(desk, /Best guess: Secret Falls/);
  await btn(desk, 'Looks right').click();
  await toast(desk, 'Placed Secret Falls');
  await panel(desk).getByLabel('Name').fill('Sam');
  await btn(desk, 'Accept').click();
  await see(desk, 'hi, can I join?'); // what they sent before comes in as a note
  await btn(desk, 'Skip').click();
  await see(desk, 'All caught up');
  assert.equal(await desk.locator('#inboxBadge').isVisible(), false);
  assert.match(w.tg.sent.at(-1)!.text, /^You're in!/);
  await desk.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  if (process.env.E2E_SHOTS) await panel(desk).screenshot({ path: `${process.env.E2E_SHOTS}/invite.png` });
  await btn(desk, 'Copy invite').click();
  await toast(desk, 'Invite copied');
  assert.match(await desk.evaluate(() => navigator.clipboard.readText()), /https:\/\/t\.me\/trip_test_bot/);
});

test('whose places, country, filter and search', async () => {
  await menu(desk, '#scopeBtn', 'Everyone');
  await desk.locator('#counts').getByText('4 places').waitFor();
  await menu(desk, '#scopeBtn', 'Kim');
  await desk.locator('#counts').getByText('2 places').waitFor();
  await menu(desk, '#scopeBtn', 'Everyone');
  await desk.locator('#listBtn').click();
  await see(desk, 'Hot Water Beach');
  await desk.locator('#filterBtn').click();
  await desk.locator('#pop').getByText('Viewpoint').click();
  await desk.keyboard.press('Escape');
  await panel(desk).getByText('Hot Water Beach').waitFor({ state: 'detached' });
  await desk.locator('#filterBtn').click();
  await desk.locator('#pop').getByText('Viewpoint').click();
  await desk.keyboard.press('Escape');
  await menu(desk, '#placeBtn', 'Japan');
  await desk.locator('#placeLbl').getByText('Japan').waitFor();
  await menu(desk, '#placeBtn', 'World');
  await openPlace(desk, 'Cathedral Cove');
  await see(desk, /Saved by (Robin \+ Kim|Kim \+ Robin)/);
  await see(desk, 'Saved 2 times');
});

test('a place: edit, move, delete; a reload shows the same', async () => {
  await openPlace(desk, 'Hot Water Beach');
  await btn(desk, 'Edit').click();
  await panel(desk).getByLabel('Blurb').fill('Bring a spade');
  await btn(desk, 'Save').click();
  await toast(desk, 'Saved');
  await btn(desk, 'Move').click();
  await desk.locator('#map').click({ position: { x: 500, y: 420 } });
  await btn(desk, 'Save spot', '#banner').click();
  await desk.locator('#banner').waitFor({ state: 'hidden' });
  await openPlace(desk, 'Secret Falls');
  await btn(desk, /Delete pin/).click();
  await btn(desk, 'Delete pin').click();
  await toast(desk, 'Pin deleted');
  await desk.reload();
  await desk.locator('#counts').getByText('3 places').waitFor();
  await openPlace(desk, 'Hot Water Beach');
  await see(desk, 'Bring a spade');
  const [p] = await w.store((s) => s.execute(`select manual, geo_source from pins where place_name = 'Hot Water Beach'`));
  assert.deepEqual(p, { manual: true, geo_source: 'manual' });
});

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

test('settings: bot replies, the model, a report without secrets', async () => {
  await desk.locator('#settingsBtn').click();
  const sw = panel(desk).getByRole('switch', { name: 'Reply when a reel is pinned' });
  assert.equal(await sw.isChecked(), true);
  await sw.click();
  await desk.waitForFunction(() => !document.querySelector<HTMLInputElement>('#panel [aria-label="Reply when a reel is pinned"]')?.checked);
  for (let i = 0; i < 50 && (await w.store(loadMap)).settings.pin_replies !== 'off'; i++) await desk.waitForTimeout(100);
  assert.equal((await w.store(loadMap)).settings.pin_replies, 'off');
  await desk.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await panel(desk).locator('summary', { hasText: 'Troubleshooting' }).click();
  await btn(desk, 'Copy report').click();
  await toast(desk, 'Report copied');
  const report = await desk.evaluate(() => navigator.clipboard.readText());
  assert.match(report, /server: up[\s\S]*Server log/);
  assert.ok(!report.includes(TOKEN) && !report.includes('sk-test'));
});

test('phone, computer out of reach: the same places and plan from the saved copy, nothing that cannot work', async () => {
  await desk.waitForTimeout(3500); // the computer copies its pins 3 s after a change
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
  await desk.locator('#planBtn').click();
  await btn(desk, /^Itinerary/).click();
  await see(desk, 'Ferry to town');
});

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

test('desktop app just started: the saved copy first, then the computer by itself', async () => {
  const p = await w.open({ host: 'late' });
  await toast(p, /Showing the saved copy/);
  await p.locator('#updateBtn').waitFor({ timeout: 20_000 });
  await p.locator('#counts').getByText(/\d places/).waitFor();
  assert.equal(await p.locator('#empty').isVisible(), false);
  assert.deepEqual((p as any).errors, []);
});

test('the computer copies the map around the pins to storage; the phone draws it, with coarser tiles away from them', async () => {
  const p = await w.open({ host: 'late' });
  const copied = () => p.evaluate(`(async () => {
    const s = state.mode === "sql" && !mapCopying ? await state.db.doc("map/tiles").get() : null;
    return !!s && s.exists && copyTiles(state.pins).every((k) => k in s.data().sizes);
  })()`);
  for (let i = 0; i < 90 && !(await copied()); i++) await p.waitForTimeout(1000);
  assert.ok(await copied());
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

test('claude.ai: "Show map on phone" off removes the copy, on makes it again', async () => {
  const p = await w.open({ host: 'late' });
  await p.locator('#updateBtn').waitFor({ timeout: 20_000 });
  await p.locator('#settingsBtn').click();
  const sw = panel(p).getByRole('switch', { name: 'Show map on phone' });
  await sw.click();
  await toast(p, 'The phone no longer shows your places.');
  const left = async () => Object.keys(Object.fromEntries((await w.store((s) => s.listKv('doc:'))).map((r) => [r.k, r.v]))).filter((k) => /^doc:(pins|tiles|map)\//.test(k));
  assert.deepEqual(await left(), ['doc:map/phone']);
  const off = await w.open({ phone: true });
  await off.getByText('Show map on phone is off').waitFor();
  assert.deepEqual((off as any).errors, []);
  await sw.click();
  for (let i = 0; i < 60 && (await left()).length < 6; i++) await p.waitForTimeout(500);
  await off.reload();
  await off.locator('#counts').getByText(/\d places/).waitFor({ state: 'attached' });
  assert.deepEqual((p as any).errors, []);
  await p.close();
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

test('desktop app, the server never answers: the saved copy, and what to check', async () => {
  const p = await w.open({ host: 'off' });
  await p.locator('#counts').getByText(/\d places/).waitFor();
  const advice = p.locator('.toast').getByText(/check that the clip2trip extension is on.*Showing the saved copy/);
  for (let i = 0; i < 8 && !(await advice.isVisible()); i++) { await p.clock.fastForward(17_000); await p.waitForTimeout(500); }
  assert.ok(await advice.isVisible());
  await p.close();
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

test('deleting the trip keeps the places; no script errors on the way', async () => {
  await btn(desk, 'Delete trip…').click();
  await panel(desk).locator('.confirm .btn.danger').click();
  await toast(desk, 'Trip deleted');
  await menu(desk, '#scopeBtn', 'Everyone');
  await desk.locator('#counts').getByText('3 places').waitFor();
  assert.deepEqual([(desk as any).errors, (phone as any).errors], [[], []]);
});
