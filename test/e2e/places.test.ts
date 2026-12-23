import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { writeFileSync } from 'node:fs';
import { loadMap } from '../../lib/local/map-api.js';
import { TOKEN } from '../helpers/fake-telegram.js';
import type { Page } from 'playwright-core';
import { btn, clicks, fits, KIM, menu, noErrors, openPlace, panel, pin, ROBIN, SAM, see, toast, worldWith } from './steps.js';
import type { World } from './world.js';

// From an empty map to places on it: the first reel, the inbox, finding and changing a place, the settings.
let w: World, desk: Page;
const test = clicks('places', () => w);
before(async () => {
  w = await worldWith('people');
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

test('no script errors on the way', async () => noErrors(w));
