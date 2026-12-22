/** The login of new Meta apps: one pasted token becomes the token of the bot's Facebook Page. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { botAccount, GraphClient, isPageToken } from '../lib/local/instagram.js';
import { toDm } from '../lib/local/inbox.js';
import { askPageLogin, PAGE_PERMISSIONS, pageEnv, pageLogins } from '../lib/local/page-login.js';

const USER = `EA${'u'.repeat(80)}`, PAGE = `EA${'p'.repeat(80)}`;
const DATA_UNTIL = Date.parse('2027-03-22T00:00:00Z') / 1000;

interface World { perms?: string[]; pages?: unknown[]; expires?: number; messagesOff?: boolean }
function meta(w: World = {}) {
  const urls: string[] = [];
  const fake = async (url: string, init?: RequestInit) => {
    urls.push(url);
    const u = new URL(url), auth = new Headers(init?.headers).get('authorization');
    assert.equal(u.host, 'graph.facebook.com');
    const path = u.pathname.replace(/^\/v[\d.]+\//, '');
    if (path === 'me/permissions') return Response.json({ data: (w.perms ?? PAGE_PERMISSIONS).map((permission) => ({ permission, status: 'granted' })) });
    if (path === 'me/accounts') return Response.json({ data: w.pages ?? [{ id: '10', name: 'Bot page', access_token: PAGE, instagram_business_account: { id: '1784', username: 'my_bot' } }, { id: '11', name: 'Other', access_token: 'x' }] });
    if (path === 'debug_token') return Response.json({ data: { expires_at: w.expires ?? 0, data_access_expires_at: DATA_UNTIL } });
    if (path === 'me/conversations') {
      assert.equal(auth, `Bearer ${PAGE}`, 'messages are read with the Page token');
      return w.messagesOff ? Response.json({ error: { code: 200, message: 'disabled' } }, { status: 403 }) : Response.json({ data: [] });
    }
    if (path === 'me') return Response.json({ id: '10', instagram_business_account: { id: '1784', username: 'my_bot' } });
    return Response.json({ error: { code: 100, message: `unknown ${path}` } }, { status: 400 });
  };
  return { fake, urls };
}
const io = (answers: string[]) => ({ said: [] as string[], ask: async () => answers.shift() ?? '', askSecret: async () => answers.shift() ?? '', say(t: string) { this.said.push(t); } });

test('a pasted token becomes the lasting token of the Page that has the bot', async () => {
  const login = await askPageLogin(io([` ${USER} `]), meta().fake);
  assert.equal(login?.token, PAGE);
  assert.equal(login?.username, 'my_bot');
  assert.deepEqual(pageEnv(login!), { IG_ACCESS_TOKEN: PAGE, IG_TOKEN_EXPIRES: '2027-03-22T00:00:00.000Z' });
  assert.equal(await askPageLogin(io(['']), meta().fake), null, 'only Enter stops');
});

test('each mistake at Meta says what to do, without the token', async () => {
  const says = async (w: World, re: RegExp, pasted = USER) =>
    assert.rejects(askPageLogin(io([pasted]), meta(w).fake), (e: Error) => re.test(e.message) && !e.message.includes(USER) && !e.message.includes(PAGE));
  await says({}, /not a whole Meta token/, 'IGAAxyz');
  await says({}, /not a whole Meta token/, `${USER} ${USER}`);
  await says({ perms: ['instagram_basic'] }, /lacks: instagram_manage_messages, pages_show_list/);
  await says({ pages: [] }, /No Facebook Page/);
  await says({ pages: [{ id: '11', name: 'Other', access_token: 'x' }] }, /"Other" has no Instagram account/);
  await says({ expires: 1800000000 }, /Extend Access Token/);
  await says({ messagesOff: true }, /Allow access to messages/);
});

test('several bots on one Facebook account: the owner picks', async () => {
  const pages = ['a_bot', 'b_bot'].map((username, i) => ({ id: String(i), name: username, access_token: PAGE, instagram_business_account: { id: `17${i}`, username } }));
  assert.equal((await pageLogins(USER, meta({ pages }).fake)).length, 2);
  assert.equal((await askPageLogin(io([USER, '2']), meta({ pages }).fake))?.username, 'b_bot');
  await assert.rejects(askPageLogin(io([USER, '7']), meta({ pages }).fake), /No bot picked/);
});

test('the token itself decides which Meta server is asked, and who the bot is', async () => {
  assert.equal(isPageToken(PAGE), true);
  assert.equal(isPageToken('IGAAx'), false);
  assert.equal(isPageToken(undefined), false);
  assert.deepEqual(await botAccount(new GraphClient(PAGE, { minIntervalMs: 0, fetchImpl: meta().fake })), { ids: ['1784'], username: 'my_bot' });
  let asked = '';
  const old = async (url: string) => { asked = url; return Response.json({ id: '5', user_id: '1784', username: 'my_bot' }); };
  assert.deepEqual(await botAccount(new GraphClient('IGAAx', { minIntervalMs: 0, fetchImpl: old })), { ids: ['1784', '5'], username: 'my_bot' });
  assert.match(asked, /^https:\/\/graph\.instagram\.com\/v25\.0\/me\?/);
});

test('the bot knows its own messages by name too', () => {
  const m = { id: 'm', created_time: '2026-12-23T00:00:00+0000', from: { id: '999', username: 'my_bot' }, message: 'hi' };
  assert.equal(toDm(m, new Set(['1784']), 'my_bot').kind, 'echo');
  assert.equal(toDm(m, new Set(['1784'])).kind, 'note');
});

test('a Page token is never refreshed; its renewal date only warns', async () => {
  const { botToken, tokenWarning } = await import('../lib/local/bot-token.js');
  const keep = { t: process.env.IG_ACCESS_TOKEN, e: process.env.IG_TOKEN_EXPIRES }, cwd = process.cwd();
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  process.chdir(mkdtempSync(join(tmpdir(), 'c2t-page-'))); // no .env here
  try {
    process.env.IG_ACCESS_TOKEN = PAGE;
    process.env.IG_TOKEN_EXPIRES = '2020-01-01T00:00:00Z';
    assert.equal(await botToken(() => assert.fail('nothing to refresh')), PAGE);
    assert.match(tokenWarning()!, /90 days, and that date has passed.*npm run ig-login/);
    process.env.IG_TOKEN_EXPIRES = '2027-01-05T13:00:00Z';
    assert.match(tokenWarning(Date.parse('2026-12-31T12:00:00Z'))!, /is in 5 days/);
    assert.equal(tokenWarning(Date.parse('2026-12-01T12:00:00Z')), null);
  } finally {
    process.chdir(cwd);
    for (const [k, v] of [['IG_ACCESS_TOKEN', keep.t], ['IG_TOKEN_EXPIRES', keep.e]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
