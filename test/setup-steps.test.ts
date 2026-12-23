import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { aiStep } from '../lib/llm/setup.js';
import { ROOT } from '../lib/local/app.js';
import { autostartFile, autostartScript, turnOnAutostart } from '../lib/local/autostart.js';
import { extensionFolder, findConfig, isDesktopApp, withServer } from '../lib/local/claude-app.js';
import { artifactLink, copyText, type MapState, planPublish, publishPrompt } from '../lib/local/publish.js';
import { slimPage, writePublishPage } from '../lib/local/publish-page.js';
import { createPrompter } from '../lib/local/prompt.js';
import { ensureYtdlp } from '../lib/local/ytdlp-setup.js';
import { chatAnswer } from './helpers/fake-llm.js';
import { manifest } from '../scripts/build-mcpb.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'c2t-setup-'));

test('publishing: the capabilities file asks for exactly the tools the server has, and what the page uses', () => {
  const cap = JSON.parse(readFileSync(join(ROOT, 'artifact/capabilities.json'), 'utf8'));
  assert.equal(cap.mcp.servers.length, 1);
  assert.equal(cap.mcp.servers[0].server, 'host:clip2trip');
  assert.deepEqual([...cap.mcp.servers[0].tools].sort(), manifest('1.0.0').tools.map((t) => t.name).sort());
  const html = readFileSync(join(ROOT, 'artifact/map.html'), 'utf8');
  const used = new Set([...html.matchAll(/\buse\("([a-z]+)"\)/g)].map((m) => m[1]));
  assert.deepEqual(Object.keys(cap).sort(), [...used].sort());
  assert.deepEqual(cap.sample, { images: true }, 'without it Claude reads the text only');
  assert.deepEqual(cap.db.rules.find((r: any) => r.path === ''), { path: '', read: 'view', write: 'owner' });
});

test('publishing: a whole page with its character set, and a prompt with both paths', () => {
  const root = tmp();
  try {
    mkdirSync(join(root, 'artifact'));
    writeFileSync(join(root, 'artifact/map.html'), '<title>Clip2Trip</title>\n<p>Café</p>');
    const page = writePublishPage(root);
    const html = readFileSync(page, 'utf8');
    assert.match(html, /^<!doctype html><html><head><meta charset=utf8>[\s\S]*<title>Clip2Trip<\/title>\n<p>Café<\/p>\n<\/body><\/html>$/);
    const p = publishPrompt(page, join(root, 'capabilities.json'));
    assert.ok(p.includes(page) && p.includes(join(root, 'capabilities.json')) && /private/.test(p));
  } finally { rmSync(root, { recursive: true, force: true }); }
  assert.equal(artifactLink('Here it is: https://claude.ai/artifact/AbC123xyz.'), 'https://claude.ai/artifact/AbC123xyz');
  assert.equal(artifactLink('https://example.com/artifact/AbC123xyz'), null);
});

test('publishing: the page loses comments and spaces, not words, names or letters', () => {
  const out = slimPage('<style>\n/* c */\na { b: c; }\n</style>\r\n<p>  x </p>\n<script src="https://x.y/z.js"></script>\n<script>\n// note\nconst longName = "伏見 📍 // kept", t = `a\n  b`;\n</script>');
  assert.equal(out, '<style>a{b:c}\n</style>\n<p>  x </p>\n<script src="https://x.y/z.js"></script>\n<script>const longName="伏見 📍 // kept",t=`a\n  b`;\n</script>');
  const map = readFileSync(join(ROOT, 'artifact/map.html'), 'utf8'), slim = slimPage(map);
  assert.ok(slim.length < map.length * 0.8, `${slim.length} of ${map.length}`);
  assert.ok(Math.max(...slim.split('\n').map((l) => l.length)) < 3000, 'no line too long to show');
});

test('publishing a new version: what must be live, what changed, and nothing to do when it is the same', () => {
  const last: MapState = { sha256: 'aaa', capabilities: 'c1', build: '1', version: 'v7', commit: 'abc1234' };
  const say = (now: Partial<MapState>, was: MapState | null = last) => planPublish('p.html', { ...last, sha256: 'bbb', build: '2', ...now }, was).join('\n');
  assert.match(say({}), /version v7[\s\S]*git diff abc1234[\s\S]*\n +aaa\n[\s\S]*nothing to declare/);
  assert.doesNotMatch(say({}), /Careful/);
  assert.match(say({ build: '1' }), /Careful: PAGE_BUILD/);
  assert.match(say({ capabilities: 'c2' }), /declare artifact\/capabilities\.json: it changed/);
  assert.match(say({ sha256: 'aaa', build: '1' }), /Nothing to publish/);
  assert.match(say({}, null), /Read the live page before replacing it/);
});

test('no clipboard program: says so, does not fail', async () => {
  assert.equal(await copyText('x', [['clip2trip-no-such-program', []]]), false);
});

test('the Claude app: found by its folder before it has settings; Claude Code is not the app', () => {
  const dir = tmp();
  try {
    const a = join(dir, 'a', 'claude_desktop_config.json'), b = join(dir, 'b', 'claude_desktop_config.json');
    assert.equal(findConfig([a, b]), null, 'never opened here');
    mkdirSync(join(dir, 'a'));
    assert.equal(findConfig([a, b]), a);
    mkdirSync(join(dir, 'b'));
    writeFileSync(b, '{}');
    assert.equal(findConfig([a, b]), b, 'a real settings file wins');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.ok(isDesktopApp(['C:\\Program Files\\WindowsApps\\Claude_1.2.3_x64__abc\\app\\Claude.exe'], 'win32'));
  assert.ok(isDesktopApp(['C:\\Users\\me\\AppData\\Local\\AnthropicClaude\\app-1.2.3\\claude.exe'], 'win32'));
  assert.ok(!isDesktopApp(['C:\\Users\\me\\AppData\\Local\\Claude-Data\\claude_abc\\claude-code\\2.1.0\\claude.exe', 'C:\\Users\\me\\.local\\bin\\claude.exe', ''], 'win32'));
  assert.ok(isDesktopApp(['/Applications/Claude.app/Contents/MacOS/Claude'], 'darwin'));
  assert.ok(!isDesktopApp(['/usr/local/bin/claude'], 'darwin'));
});

test('start with Windows: one file in the Startup folder, Windows only', () => {
  const dir = tmp();
  try {
    assert.equal(autostartFile({ APPDATA: dir }, 'darwin'), null);
    const file = autostartFile({ APPDATA: dir }, 'win32')!;
    turnOnAutostart('C:\\100% mine\\Clip2Trip', file);
    assert.match(readFileSync(file, 'utf8'), /cd \/d "C:\\100%% mine\\Clip2Trip"\r\n/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.match(autostartScript('C:\\x', 'C:\\Program Files\\nodejs\\node.exe'), /start "Clip2Trip" \/min "C:\\Program Files\\nodejs\\node\.exe" .*scripts\/web\.ts/);
});

test('yt-dlp is required: downloaded when missing, one downloaded before is used, a failure stops', async () => {
  const dir = tmp(), before = process.env.YTDLP_PATH;
  const exe = join(dir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  const run = async (download: any, check = false) => {
    process.env.YTDLP_PATH = join(dir, 'missing');
    const out: string[] = [], saved: Record<string, string> = {};
    const good = await ensureYtdlp({ ok: (t) => out.push('ok ' + t), todo: (t) => out.push('TODO ' + t), say: (t) => out.push(t), save: (v) => { Object.assign(saved, v); Object.assign(process.env, v); }, check }, dir, download);
    return { good, out: out.join('\n'), saved };
  };
  try {
    let r = await run(async () => assert.fail('a check downloads nothing'), true);
    assert.deepEqual([r.good, r.saved], [false, {}]);
    r = await run(async () => { throw new Error('offline'); });
    assert.equal(r.good, false);
    assert.match(r.out, /TODO .*offline[\s\S]*Install it yourself/);
    assert.equal(r.saved.YTDLP_PATH, '');
    r = await run(async () => process.execPath); // answers --version
    assert.deepEqual([r.good, r.saved.YTDLP_PATH], [true, process.execPath]);
    assert.ok(!existsSync(exe));
  } finally {
    if (before === undefined) delete process.env.YTDLP_PATH; else process.env.YTDLP_PATH = before;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the server installed as an extension is seen, switched off is not', () => {
  const dir = tmp(), id = 'local.mcpb.clip2trip.clip2trip';
  try {
    assert.equal(extensionFolder(dir), null);
    mkdirSync(join(dir, 'Claude Extensions', id), { recursive: true });
    mkdirSync(join(dir, 'Claude Extensions Settings'));
    const save = (v: object) => writeFileSync(join(dir, 'Claude Extensions Settings', `${id}.json`), JSON.stringify(v));
    save({ isEnabled: true, userConfig: { clip2trip_folder: '/x' } });
    assert.deepEqual(extensionFolder(dir), { folder: '/x' });
    save({ isEnabled: false });
    assert.equal(extensionFolder(dir), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('nobody at the keyboard: setup keeps the AI model that works', async () => {
  const input = new PassThrough(), saved: object[] = [];
  const p = createPrompter(input, new PassThrough(), false);
  input.end();
  await new Promise((r) => setTimeout(r, 20));
  const r = await aiStep({
    ask: p.ask, askSecret: p.askSecret, yes: p.yes, ok: () => {}, todo: () => {}, say: () => {}, save: (v) => saved.push(v), check: false,
    env: { LLM_PROVIDER: 'gemini', LLM_API_KEY: 'k', LLM_MODEL: 'm' },
    fetch: (async () => Response.json(chatAnswer('{"colour":"red"}'))) as unknown as typeof fetch,
  });
  assert.deepEqual([r, saved], [{ done: true, provider: 'gemini' }, []]);
});

test('the Claude app: our server is added or replaced in its settings, everything else stays', () => {
  const config = { theme: 'x', mcpServers: { clip2trip: { command: 'a' }, other: { command: 'b' } } };
  assert.deepEqual(withServer(config, 'clip2trip', { command: 'c' }), { theme: 'x', mcpServers: { clip2trip: { command: 'c' }, other: { command: 'b' } } });
  assert.deepEqual(withServer({}, 'clip2trip', 1), { mcpServers: { clip2trip: 1 } });
});
