import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { aiStep, type AiSetupIo } from '../lib/llm/setup.js';
import { ROOT } from '../lib/local/app.js';
import type { SetupIo } from '../lib/local/prompt.js';
import { askInstagramName, instagramName, linkOwnerInstagram } from '../lib/local/owner.js';
import { tryKey } from '../lib/local/try-home.js';
import { chatAnswer } from './helpers/fake-llm.js';
import { memStore } from './helpers/mem-store.js';

// npm run setup as a newcomer meets it: the real script in an empty folder, with typed answers and a fake internet.
const dir = mkdtempSync(join(tmpdir(), 'c2t-newcomer-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const TOKEN = '123456789:AAFakeFakeFakeFakeFakeFakeFakeFake_-0';
const net = join(dir, 'net.mjs');
writeFileSync(net, `globalThis.fetch = async (u) => {
  u = String(u.url ?? u);
  if (u.includes('api.telegram.org')) return Response.json({ ok: true, result: u.includes('getMe') ? { id: 123456789, username: 'trip_test_bot' } : u.includes('getUpdates') ? [] : {} });
  return Response.json(${JSON.stringify(chatAnswer('{"colour":"red"}'))});
};`);

function setup(name: string, answers: string[], args: string[] = [], env: Record<string, string> = {}) {
  const home = join(dir, name);
  mkdirSync(home, { recursive: true });
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(IG_|LLM_|CLIP2TRIP_|GROQ_|TELEGRAM_)/.test(k)));
  const child = spawn(process.execPath, ['--import', 'tsx', '--import', pathToFileURL(net).href, 'scripts/setup.ts', ...args], {
    cwd: ROOT,
    env: { ...clean, CLIP2TRIP_HOME: home, CLIP2TRIP_TRY_HOME: join(dir, 'no-try'), YTDLP_PATH: process.execPath, APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local'), HOME: home, USERPROFILE: home, ...env },
  });
  let out = '';
  child.stdout.on('data', (b) => (out += b));
  child.stderr.on('data', (b) => (out += b));
  child.stdin.end(answers.join('\n') + '\n');
  return new Promise<{ out: string; env: string; home: string }>((r) => child.on('close', () => r({ out, home, env: existsSync(join(home, '.env')) ? readFileSync(join(home, '.env'), 'utf8') : '' })));
}

test('setup: Instagram not ready does not hold up Telegram, the name and the map', { timeout: 60_000 }, async () => {
  const r = await setup('both', ['2', 'gemini-key', '', '', '3', '', TOKEN, 'Robin', '@Robin.ig', '', 's', 'n']);
  assert.match(r.out, /2\/5 {2}AI model[\s\S]*3\/5 {2}The bot[\s\S]*TODO {2}not logged in as the bot yet[\s\S]*Telegram bot @trip_test_bot[\s\S]*added Robin \(@robin\.ig\)[\s\S]*5\/5 {2}The map/);
  assert.match(r.out, /With a paid key that costs money[\s\S]*Test it now\? \[y\/N\] \n[\s\S]*Later: npm run test-model/, 'Enter is no');
  assert.match(r.out, /Not finished: see the TODO/);
  assert.match(r.env, /CLIP2TRIP_CHANNELS=.*instagram,telegram/);
  assert.match(r.out, /Allow access to messages[\s\S]*Everyone[\s\S]*Not "Unified login"/);
});

test('setup: Claude without its desktop app is said before the bot; "other" chooses again', { timeout: 60_000 }, async () => {
  const r = await setup('claude', ['1', 'other', '2', 'gemini-key', '', '', '', '', '']);
  assert.match(r.out, /paid Claude plan[\s\S]*Careful: the Claude desktop app is not on this computer[\s\S]*3\/5/);
  assert.match(r.env, /LLM_PROVIDER=.*gemini/);
  assert.match(r.out, /Type 1, 2 or 3\.[\s\S]*TODO {2}no choice made/);
  assert.ok(!/Make an Instagram account/.test(r.out), 'no choice is not Instagram');
  assert.ok(!/CLIP2TRIP_CHANNELS/.test(r.env));
});

test('setup --check: an empty install has chosen nothing, and publishing is on the list', { timeout: 60_000 }, async () => {
  const config = join(dir, 'app', 'claude_desktop_config.json');
  mkdirSync(join(dir, 'app'));
  const [empty, claude] = await Promise.all([
    setup('empty', [], ['--check', '--config', config]),
    setup('chosen', [], ['--check', '--config', config], { LLM_PROVIDER: 'claude' }),
  ]);
  assert.match(empty.out, /TODO {2}not chosen yet: the AI model[\s\S]*TODO {2}not chosen yet: Instagram, Telegram or both[\s\S]*5\/5[\s\S]*TODO .*publish/);
  assert.ok(!/ok .*(Instagram|Claude)/.test(empty.out), empty.out);
  assert.equal(empty.env, '');
  assert.match(claude.out, /does not know the Clip2Trip server yet[\s\S]*TODO {2}the map is not published yet/);
});

test('old Node or no npm install: a plain sentence instead of a stack trace', () => {
  const problem = createRequire(import.meta.url)('../scripts/check.cjs') as (v: string, root: string) => string | null;
  assert.match(problem('18.19.0', ROOT)!, /needs Node 22/);
  assert.match(problem('22.1.0', dir)!, /npm install/);
  assert.equal(problem('22.1.0', ROOT), null);
});

function fake(answers: string[]) {
  const out: string[] = [], saved: Record<string, string> = {};
  const next = async () => answers.shift() ?? '';
  const io: SetupIo = { ask: next, askSecret: next, yes: async (_q, d = true) => { const a = await next(); return a ? a === 'y' : d; }, ok: (t) => out.push('ok ' + t), todo: (t) => out.push('TODO ' + t), say: (t) => out.push(t), save: (v) => Object.assign(saved, v), check: false };
  return { io, out, saved };
}

test('the owner\'s Instagram username: read back, a link works, the bot\'s own is refused', async () => {
  assert.equal(instagramName('https://www.instagram.com/Robin.ig/?hl=en'), 'robin.ig');
  assert.equal(instagramName('Robin de Vries'), null);
  const f = fake(['trip.bot', 'robn.ig', 'n', 'robin.ig', 'y']);
  assert.equal(await askInstagramName(f.io, 'Trip.Bot'), 'robin.ig');
  assert.match(f.out.join('\n'), /@trip\.bot is the bot/);
});

test('Instagram added after Telegram: the owner is asked once, then their reels are theirs', async () => {
  const s = await memStore();
  const me = await s.addUser('Robin', null);
  await linkOwnerInstagram(fake(['robin.ig', 'y']).io, s);
  assert.equal((await s.userForSender('42', 'robin.ig'))?.id, me.id);
  await linkOwnerInstagram(fake([]).io, s); // known now: nothing to ask
  assert.equal(await s.setInstagramName((await s.addUser('Tom', null)).id, 'robin.ig'), false, 'somebody else\'s');
});

test('the AI model: a working one is not asked about, a refused new key is kept and setup goes on, the trial\'s key is offered', async () => {
  const run = (answers: string[], env: NodeJS.ProcessEnv, good: boolean, more: Partial<AiSetupIo> = {}, change = false) => {
    const f = fake(answers);
    const fetch = (async () => good ? Response.json(chatAnswer('{"colour":"red"}')) : new Response(JSON.stringify({ error: { code: 401, message: 'API key not valid' } }), { status: 401 })) as unknown as typeof globalThis.fetch;
    return aiStep({ ...f.io, env, fetch, ...more }, undefined, change).then((r) => ({ r, ...f }));
  };
  const saved = { LLM_PROVIDER: 'gemini', LLM_API_KEY: 'k', LLM_MODEL: 'm' };
  let x = await run(['1'], saved, true);
  assert.deepEqual([x.r, x.saved], [{ done: true, provider: 'gemini' }, {}]);
  x = await run(['1'], saved, true, {}, true);
  assert.deepEqual(x.saved, { LLM_PROVIDER: 'claude' }, '--ai asks again');
  x = await run(['2', 'new-key', '', 'n', ''], {}, false);
  assert.deepEqual([x.r, x.saved.LLM_API_KEY], [{ done: false, provider: 'gemini', goOn: true }, 'new-key']);
  const home = join(dir, 'trial');
  mkdirSync(home);
  writeFileSync(join(home, '.env'), 'LLM_PROVIDER=gemini\nLLM_API_KEY=trial-key\n');
  x = await run(['2', '', ''], {}, true, { knownKey: (id) => tryKey(id, home) });
  assert.equal(x.saved.LLM_API_KEY, 'trial-key');
  assert.ok(!x.out.join('\n').includes('trial-key'), 'never printed');
  assert.equal(tryKey('openai', home), null);
});
