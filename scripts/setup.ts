/**
 * Guided setup for the local app, step by step. Each step is checked first and skipped when it is
 * already done, so run it again any time something is missing.
 *   1 tools (Node, packages, yt-dlp)   2-3 Instagram, Telegram or both, and the login of each
 *     (Instagram: Meta app values + a 60-day bot login; Telegram: the token from @BotFather)
 *   4 you as the first person          5 the AI model that reads the reels (Claude in claude.ai, or your own: lib/llm)
 *   6 Claude: register the `clip2trip` server in the Claude desktop app; another model: `npm start` serves the map
 * Friends are not added here: they DM the bot, the bot asks their name, you press Accept in the map.
 *   npm run setup                 guided (asks before writing anything outside .env and the database)
 *   npm run setup -- --check      checks only, asks nothing, writes nothing
 *   npm run setup -- --channels   pick Instagram / Telegram again
 *   npm run setup -- --config <path to claude_desktop_config.json>
 * The Claude config is backed up next to itself (.bak) before it is changed.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { dbDir, ROOT, useRepoRoot } from '../lib/local/app.js';
import { tokenDaysLeft } from '../lib/local/bot-token.js';
import { chooseChannels, enabledChannels } from '../lib/local/channels/index.js';
import { GraphClient } from '../lib/local/instagram.js';
import { openStoreWaiting } from '../lib/local/store.js';
import { createPrompter, type SetupIo } from '../lib/local/prompt.js';
import { interactiveLogin, saveEnv } from '../lib/local/token.js';
import { appHome, downloadYtdlp, inSyncedFolder, onPath } from '../lib/local/install.js';
import { ytdlpBin, ytdlpVersion } from '../lib/local/ytdlp.js';
import { aiStep } from '../lib/llm/setup.js';
import { hasOldServer, setting, withServer } from '../lib/local/legacy.js';
import { errMsg } from '../lib/local/util.js';

useRepoRoot();
const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const SERVER = 'clip2trip';
const ok = (t: string) => console.log(`  ok    ${t}`);
const todo = (t: string) => console.log(`  TODO  ${t}`);
const say = (t: string) => console.log(`        ${t}`);

const rl = CHECK ? null : createPrompter();
const ask = async (q: string): Promise<string> => (rl ? rl.ask(q) : '');
const askSecret = async (q: string): Promise<string> => (rl ? rl.askSecret(q) : '');
const yes = async (q: string, def = true): Promise<boolean> => (rl ? rl.yes(q, def) : def);
const step = (n: number, title: string) => console.log(`\n${n}/6  ${title}`);

const io: SetupIo = { ask, askSecret, yes, ok, todo, say, save: saveEnv, check: CHECK };
const uses = (id: string) => enabledChannels().some((c) => c.id === id);

/** 2-3: how people reach the bot, then the login of each channel picked (Instagram: metaApp + botLogin below). */
async function channels(): Promise<boolean> {
  step(2, 'How people send places to the bot');
  await chooseChannels(io, args.includes('--channels'));
  if (uses('instagram') && !((await metaApp()) && (await botLogin()))) return false;
  for (const c of enabledChannels()) {
    if (!c.setup) continue;
    step(3, `${c.label} bot`);
    if (!(await c.setup(io))) return false;
  }
  return true;
}

/** Places the Claude desktop app keeps claude_desktop_config.json (newest layout first). */
function configCandidates(env = process.env, platform = process.platform, home = homedir()): string[] {
  const out: string[] = [];
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
    const roaming = env.APPDATA ?? join(home, 'AppData', 'Roaming');
    const sub = (dir: string, prefix: string) =>
      existsSync(dir) ? readdirSync(dir).filter((n) => n.toLowerCase().startsWith(prefix)).map((n) => join(dir, n)) : [];
    for (const d of sub(join(local, 'Claude-Data'), 'claude_')) out.push(join(d, 'claude_desktop_config.json'));
    for (const d of sub(join(local, 'Packages'), 'claude_')) out.push(join(d, 'LocalCache', 'Roaming', 'Claude', 'claude_desktop_config.json'));
    out.push(join(roaming, 'Claude', 'claude_desktop_config.json'));
  } else if (platform === 'darwin') {
    out.push(join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'));
  } else {
    out.push(join(env.XDG_CONFIG_HOME ?? join(home, '.config'), 'Claude', 'claude_desktop_config.json'));
  }
  return out;
}

function serverEntry() {
  return {
    command: process.execPath, // absolute: the desktop app's PATH may not have node
    args: [join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), join(ROOT, 'scripts', 'mcp.ts')],
  };
}

/** 1: Node, packages, yt-dlp. False = stop here (nothing after works without them). */
async function tools(): Promise<boolean> {
  step(1, 'Tools');
  let good = true;
  const [major] = process.versions.node.split('.').map(Number);
  if (major! >= 22) ok(`Node ${process.versions.node}`);
  else (todo(`Node ${process.versions.node}: install Node 22 or newer from nodejs.org`), (good = false));
  if (existsSync(join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'))) ok('npm packages installed');
  else (todo('run `npm install` in the Clip2Trip folder'), (good = false));
  if (!(await ytdlp())) good = false;
  folders();
  return good;
}

/**
 * yt-dlp by its absolute path in .env (YTDLP_PATH): the Claude app starts the server with its own PATH, which often
 * lacks a fresh install. Missing: offer to download the official build (checksum-checked) into the app folder.
 */
async function ytdlp(): Promise<boolean> {
  let v = await ytdlpVersion();
  const bin = ytdlpBin();
  if (v && !isAbsolute(bin)) {
    const abs = onPath(bin);
    if (abs && !CHECK) saveEnv({ YTDLP_PATH: abs });
    if (abs) say(CHECK ? `yt-dlp found at ${abs} (setup saves this path so the Claude app finds it too)` : `saved its path to .env: ${abs}`);
  }
  if (v) return (ok(`yt-dlp ${v}`), true);
  const dir = join(appHome(), 'bin');
  if (CHECK) return (todo(`yt-dlp is missing (npm run setup can download it into ${dir})`), false);
  if (await yes(`        yt-dlp (reads the reels) is missing. Download it from github.com/yt-dlp into ${dir}?`, true)) {
    try {
      const path = await downloadYtdlp(dir);
      saveEnv({ YTDLP_PATH: path });
      v = await ytdlpVersion();
      if (v) return (ok(`yt-dlp ${v} downloaded and checked (${path}; updates itself weekly)`), true);
      todo(`downloaded to ${path} but it does not run`);
    } catch (e) {
      todo(`download failed: ${errMsg(e)}`);
    }
  }
  todo('install yt-dlp yourself, then run `npm run setup` again:');
  say(process.platform === 'win32' ? 'winget install yt-dlp' : process.platform === 'darwin' ? 'brew install yt-dlp' : 'pip install yt-dlp');
  return false;
}

/**
 * The live database must not sit in a OneDrive/Dropbox/iCloud folder (sync uploads half-written files). A fresh
 * install there goes to the app folder; an existing store is never moved here (the Claude app may have it open).
 */
function folders(): void {
  const db = resolve(dbDir());
  if (!inSyncedFolder(db)) return ok(`data folder: ${db}`);
  const fresh = !setting('DB') && !existsSync(db);
  const home = appHome();
  if (fresh && !CHECK) {
    saveEnv({ CLIP2TRIP_DB: join(home, 'pglite'), CLIP2TRIP_BACKUPS: join(home, 'backups'), CLIP2TRIP_MAP_CACHE: join(home, 'map-cache') });
    return ok(`data folder: ${join(home, 'pglite')} (outside the synced folder; set in .env)`);
  }
  if (fresh) return say(`the data folder would be in a synced folder; setup will put it in ${home} instead`);
  todo(`your data folder is in a synced folder (${db}). Sync can corrupt it. To move it (not urgent, nothing is lost):`);
  say('1. Quit the Claude app fully (tray icon → Quit).');
  say(`2. Move the folder ${db} to ${join(home, 'pglite')} (and data/backups to ${join(home, 'backups')}).`);
  say(`3. Add to .env:  CLIP2TRIP_DB=${join(home, 'pglite')}   CLIP2TRIP_BACKUPS=${join(home, 'backups')}`);
  say('4. Open the Claude app again.');
}

const DEFAULT_REDIRECT = 'https://localhost/';
const TESTER_HINT = [
  'The bot account needs a role in the app: App roles → Roles → add the bot as Instagram Tester, then, logged in',
  'as the bot, accept at https://www.instagram.com/accounts/manage_access → Tester invites, and try again.',
];
const META_STEPS = [
  'a. Make an Instagram account for the bot. Settings → Account type and tools → Switch to professional account. Keep it public.',
  'b. https://developers.facebook.com/apps → Create app. Use case: "Manage messaging & content on Instagram".',
  'c. Use cases → that use case → Customize → API setup with Instagram login.',
  'd. Generate access tokens → Add account → log in as the bot.',
  `e. Business login settings → OAuth redirect URIs: add ${DEFAULT_REDIRECT} and save. (It never has to load: after`,
  '   the login you paste the address from the browser bar here. If Meta refuses it, any https address works.)',
  'Details with pictures of where to click: docs/meta-setup.md',
];

/** 2: the Meta app's ID, secret and redirect address in .env. */
async function metaApp(): Promise<boolean> {
  step(2, 'Meta app (lets the bot read its DMs)');
  const want = [
    ['IG_APP_ID', 'Instagram app ID (step c page; not the Facebook app ID)'],
    ['IG_APP_SECRET', 'Instagram app secret (same page, click Show)'],
    ['IG_REDIRECT_URI', `the redirect address from step e (Enter = ${DEFAULT_REDIRECT})`],
  ] as const;
  const missing = want.filter(([k]) => !process.env[k]?.trim());
  if (!missing.length) return (ok('app ID, secret and redirect address in .env'), true);
  if (CHECK) return (todo(`missing in .env: ${missing.map(([k]) => k).join(', ')} (run npm run setup without --check)`), false);
  for (const l of META_STEPS) say(l);
  console.log('');
  for (const [k, label] of missing) {
    const v = (await (k === 'IG_APP_SECRET' ? askSecret : ask)(`        ${label}${k === 'IG_APP_SECRET' ? ' (hidden while you paste)' : ''}: `)) || (k === 'IG_REDIRECT_URI' ? DEFAULT_REDIRECT : '');
    if (!v) return (todo(`no ${k} given; run npm run setup again when you have it`), false);
    if (k === 'IG_REDIRECT_URI' && !/^https:\/\//.test(v)) return (todo('the redirect address must start with https://'), false);
    saveEnv({ [k]: v });
  }
  ok('saved to .env');
  return true;
}

/** 3: a working bot token. */
async function botLogin(): Promise<boolean> {
  step(3, 'Log in as the bot');
  const check = async () => {
    const me = await new GraphClient(process.env.IG_ACCESS_TOKEN!.trim()).get<{ username?: string }>('me', { fields: 'username' });
    const left = tokenDaysLeft();
    const d = left !== null ? ` (token: ${left} days left, renewed by every Update)` : '';
    ok(`logged in as @${me.username ?? '?'}${d}`);
  };
  if (process.env.IG_ACCESS_TOKEN?.trim()) {
    try {
      return (await check(), true);
    } catch (e) {
      todo(`the saved token does not work: ${errMsg(e)}`);
      if (CHECK) return false;
    }
  } else if (CHECK) return (todo('no bot token yet'), false);
  try {
    await interactiveLogin(ask, (l) => console.log(l));
    await check();
    return true;
  } catch (e) {
    todo(`${errMsg(e)} Run npm run setup again to retry.`);
    if (/role|tester|not authori[sz]ed|permission|insufficient/i.test(errMsg(e))) for (const l of TESTER_HINT) say(l);
    return false;
  }
}

/** 4: the owner as person 1. Everyone else joins by DMing the bot. */
async function you(): Promise<boolean> {
  step(4, 'You on the map');
  let store;
  try {
    store = await openStoreWaiting(dbDir(), 15_000);
  } catch (e) {
    return (todo(`database ${dbDir()}: ${errMsg(e)} (quit the Claude app and try again)`), false);
  }
  try {
    const users = await store.listUsers();
    if (users.length) ok(`${users.length} ${users.length === 1 ? 'person' : 'people'}: ${users.map((u) => u.name).join(', ')}`);
    else {
      if (CHECK) return (todo('nobody on the map yet'), false);
      const name = await ask('        Your first name (as shown on the map): ');
      const handle = uses('instagram') ? await ask('        Your own Instagram username (the account you will send reels from): ') : null;
      if (!name || handle === '') return (todo(`${handle === null ? 'name' : 'name and username'} needed; run npm run setup again`), false);
      const u = await store.addUser(name, handle);
      ok(`added ${u.name}${u.ig_username ? ` (@${u.ig_username})` : ''}`);
    }
    for (const c of enabledChannels()) await c.linkOwner?.(io, store);
    const waiting = (await store.listJoinRequests()).filter((r) => r.status === 'new').length;
    say('Friends: they send the bot any DM, the bot asks their name, and you press Accept in the map\'s inbox.');
    if (waiting) say(`${waiting} ${waiting === 1 ? 'person is' : 'people are'} waiting for that now.`);
    return true;
  } finally {
    await store.close();
  }
}

/** 5: who reads the reels: Claude in claude.ai (default), or a model of your own (docs/ai-providers.md). */
async function aiModel() {
  step(5, 'AI model (reads the reels, plans the days)');
  return aiStep({ ...io, env: process.env });
}

/** 6 (another model than Claude): the map runs in your browser, served by this computer. */
function standalone(): boolean {
  step(6, 'Open the map');
  ok('no Claude app needed: run `npm start` and open the address it prints');
  say('Keep it running while you use the map. On your phone too: in the map, Settings → Show map on phone.');
  return true;
}

/** 6 (Claude): the `clip2trip` entry in the Claude desktop app's config. */
async function register(): Promise<boolean> {
  step(6, 'Connect the Claude desktop app');
  const i = args.indexOf('--config');
  const given = i >= 0 ? args[i + 1] : undefined;
  const found = configCandidates().filter((p) => existsSync(p));
  const path = given ?? found[0] ?? configCandidates().at(-1)!;
  if (!given && found.length > 1) say(`several Claude configs found, using the first (another: --config <path>):\n          ${found.join('\n          ')}`);

  let config: Record<string, any> = {};
  if (existsSync(path)) {
    try {
      config = JSON.parse(readFileSync(path, 'utf8') || '{}');
    } catch {
      return (todo(`${path} is not valid JSON; fix or remove it first`), false);
    }
  }
  const want = serverEntry();
  const have = config.mcpServers?.[SERVER];
  const old = hasOldServer(config);
  if (!old && JSON.stringify(have) === JSON.stringify(want)) return (ok(`"${SERVER}" is registered (${path})`), true);

  say(`config: ${path}${existsSync(path) ? '' : ' (new file)'}`);
  say(`${have ? 'replace' : 'add'} under "mcpServers":`);
  console.log(JSON.stringify({ [SERVER]: want }, null, 2).replace(/^/gm, '          '));
  if (old) say('and remove the entry "reelsbot", this server under its old name');
  if (CHECK) return (todo('not registered yet'), false);
  if (!(await yes('        Write this?', false))) return (todo('not written'), false);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) copyFileSync(path, `${path}.bak`);
  config = withServer(config, SERVER, want);
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  ok(`written${existsSync(`${path}.bak`) ? ` (old version: ${path}.bak)` : ''}`);
  say('Now QUIT the Claude app fully (tray icon → Quit; closing the window is not enough) and open it again.');
  return true;
}

console.log(`Clip2Trip setup${CHECK ? ' (check only)' : ''}. Steps that are done are skipped; run it again any time.`);
let done = false;
let viaClaude = true;
try {
  if ((await tools()) && (await channels()) && (await you())) {
    const ai = await aiModel();
    viaClaude = ai.provider === 'claude';
    if (ai.done) done = viaClaude ? await register() : standalone();
  }
} finally {
  rl?.close();
}
console.log(
  done && !viaClaude
    ? '\nAll set. Run `npm start`, open the address it prints and press Update.\n' +
        'Send the bot a reel from your own account to try it; friends just DM the bot and you accept them in the inbox.'
    : done
    ? '\nAll set. Open the map in the Claude desktop app (docs/publish-artifact.md) and press Update.\n' +
        'Send the bot a reel from your own account to try it; friends just DM the bot and you accept them in the inbox.'
    : `\nNot finished: see the TODO line above, then run \`npm run setup${CHECK ? ' -- --check' : ''}\` again.`,
);
