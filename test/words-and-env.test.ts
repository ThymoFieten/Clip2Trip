import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { homeDir, ROOT } from '../lib/local/app.js';
import { reloadToken, rememberEnv } from '../lib/local/bot-token.js';
import { saveEnv, saveToken } from '../lib/local/token.js';
import { setting } from '../lib/local/util.js';
import { commandWords } from '../lib/local/words.js';
import { tempDir } from './helpers/tmp.js';

test('command words: with or without dashes, and the value after one', () => {
  for (const args of [['config', 'C:\\x y\\claude.json', 'check'], ['--config', 'C:\\x y\\claude.json', '--check']]) {
    const w = commandWords(args);
    assert.deepEqual([w.has('check'), w.has('ai'), w.after('config'), w.after('page')], [true, false, 'C:\\x y\\claude.json', undefined]);
  }
  assert.equal(commandWords(['published']).after('published'), undefined);
});

test('settings: CLIP2TRIP_<name>, trimmed; an empty one counts as not set', () => {
  assert.equal(setting('CHANNELS', { CLIP2TRIP_CHANNELS: ' telegram ' }), 'telegram');
  assert.equal(setting('CHANNELS', { CLIP2TRIP_CHANNELS: ' ' }), undefined);
  assert.equal(homeDir({ CLIP2TRIP_HOME: ' C:\\new ' }), 'C:\\new');
  assert.equal(homeDir({}), ROOT);
});

/** A script run in an empty app folder: its exit code and what it printed. */
const run = (script: string, args: string[]) => {
  const home = tempDir('clip2trip-words-');
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(IG_|LLM_|CLIP2TRIP_|GROQ_|TELEGRAM_)/.test(k)));
  return new Promise<{ code: number; out: string }>((done) => execFile(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', 'tsx', `scripts/${script}.ts`, ...args],
    { cwd: ROOT, env: { ...clean, CLIP2TRIP_HOME: home, CLIP2TRIP_TRY_HOME: join(home, 'no-try'), YTDLP_PATH: process.execPath, APPDATA: home, LOCALAPPDATA: home, HOME: home, USERPROFILE: home } },
    (e, out, err) => done({ code: e ? Number(e.code) : 0, out: out + err })));
};

test('setup, ig-login and prepare-map do the same for a word as for a flag', async () => {
  const pairs = await Promise.all([['setup', 'check', /check only/], ['ig-login', 'refresh', /No IG_ACCESS_TOKEN/], ['prepare-map', 'published', /Give the version id/]].map(async ([script, word, says]) => ({
    script, says: says as RegExp, got: await Promise.all([word, `--${word}`].map((a) => run(script as string, [a as string]))) })));
  for (const { script, says, got } of pairs) {
    for (const r of got) assert.match(r.out, says, `${script}: ${r.out}`);
    assert.equal(got[0]!.code, got[1]!.code, script as string);
  }
});

test('.env: a login taken out of the file is gone from the running server; what came from elsewhere stays', () => {
  const file = join(tempDir('clip2trip-env-'), '.env'), before = { ...process.env };
  const keys = () => [process.env.TELEGRAM_BOT_TOKEN, process.env.IG_ACCESS_TOKEN, process.env.CLIP2TRIP_CHANNELS];
  try {
    process.env.CLIP2TRIP_CHANNELS = 'telegram'; // set outside the file
    process.env.TELEGRAM_BOT_TOKEN = 'old'; process.env.IG_ACCESS_TOKEN = 'ig'; // as the start of the server loaded them
    writeFileSync(file, 'TELEGRAM_BOT_TOKEN=old\nIG_ACCESS_TOKEN=ig\n');
    rememberEnv(file);
    writeFileSync(file, 'IG_ACCESS_TOKEN=\n');
    reloadToken(file);
    assert.deepEqual(keys(), [undefined, undefined, 'telegram']);
    writeFileSync(file, 'TELEGRAM_BOT_TOKEN=new\n');
    reloadToken(file);
    assert.deepEqual(keys(), ['new', undefined, 'telegram']);
    reloadToken(join(file, 'missing'));
    assert.deepEqual(keys(), ['new', undefined, 'telegram'], 'no file: everything stays');
  } finally { process.env = before; }
});

test('.env: only its owner can read it, also one that was open before', { skip: process.platform === 'win32' && 'Windows has no such file rights' }, () => {
  const file = join(tempDir('clip2trip-env-'), '.env'), before = { ...process.env };
  try {
    writeFileSync(file, 'A=1\n'); chmodSync(file, 0o644);
    saveEnv({ B: '2' }, file);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    chmodSync(file, 0o644);
    saveToken({ token: 't', expiresAt: new Date() }, file);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.match(readFileSync(file, 'utf8'), /^A=1\nB=2\nIG_ACCESS_TOKEN=t\n/);
  } finally { process.env = before; }
});
