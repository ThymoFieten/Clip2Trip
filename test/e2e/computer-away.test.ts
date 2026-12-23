import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { clicks, mapCopied, noErrors, openAndCopy, panel, toast, worldWith } from './steps.js';
import type { World } from './world.js';

// claude.ai while the computer is not there (yet): the saved copy, and switching that off and on.
let w: World;
const test = clicks('computer-away', () => w);
before(async () => {
  w = await worldWith('trip');
  await (await openAndCopy(w)).close();
});
after(() => w?.close());

test('desktop app just started: the saved copy first, then the computer by itself', async () => {
  const p = await w.open({ host: 'late' });
  await toast(p, /Showing the saved copy/);
  await p.locator('#updateBtn').waitFor({ timeout: 20_000 });
  await p.locator('#counts').getByText(/\d places/).waitFor();
  assert.equal(await p.locator('#empty').isVisible(), false);
  assert.deepEqual((p as any).errors, []);
});

test('desktop app, the server never answers: the saved copy, and what to check', async () => {
  const p = await w.open({ host: 'off' });
  await p.locator('#counts').getByText(/\d places/).waitFor();
  const advice = p.locator('.toast').getByText(/check that the clip2trip extension is on.*Showing the saved copy/);
  for (let i = 0; i < 8 && !(await advice.isVisible()); i++) { await p.clock.fastForward(17_000); await p.waitForTimeout(500); }
  assert.ok(await advice.isVisible());
  await p.close();
});

test('claude.ai: "Show map on phone" off removes the copy, on makes it again', async () => {
  const p = await w.open({ host: 'late' });
  await p.locator('#updateBtn').waitFor({ timeout: 20_000 });
  await mapCopied(p); // so that nothing is still being copied when it goes off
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

test('no script errors on the way', async () => noErrors(w));
