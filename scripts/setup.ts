/**
 * Guided setup for the local app, step by step. Each step is checked first and skipped when it is
 * already done, so run it again any time something is missing.
 *   1 Tools: Node, packages, yt-dlp (downloaded when missing)
 *   2 The bot: Instagram, Telegram or both, and the login of each (Instagram: one token from the Meta app, or for a
 *     Meta app from before 2026 its values + a 60-day bot login; Telegram: the token from @BotFather)
 *   3 You, as the first person on the map
 *   4 AI model that reads the reels: Claude in claude.ai, or your own (lib/llm)
 *   5 The map. Claude: connect the `clip2trip` server to the Claude desktop app and publish the map from there;
 *     another model: `npm start` serves it
 * Friends are not added here: they DM the bot, the bot asks their name, you press Accept in the map.
 *   npm run setup                 guided
 *   npm run setup -- --check      checks every step, asks nothing, writes nothing
 *   npm run setup -- --channels   pick Instagram / Telegram again
 *   npm run setup -- --page       only write the page to publish (dist/map/index.html), for a new version of your map
 *   npm run setup -- --config <path to claude_desktop_config.json>
 * The Claude config is backed up next to itself (.bak) before it is changed.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { dbDir, ROOT, useRepoRoot } from '../lib/local/app.js';
import { autostartFile, autostartOn, turnOnAutostart } from '../lib/local/autostart.js';
import { tokenDaysLeft } from '../lib/local/bot-token.js';
import { chooseChannels, enabledChannels } from '../lib/local/channels/index.js';
import { claudeRunning, extensionFolder, findConfig } from '../lib/local/claude-app.js';
import { botAccount, GraphClient, isPageToken } from '../lib/local/instagram.js';
import { askPageLogin, pageEnv, PAGE_PERMISSIONS } from '../lib/local/page-login.js';
import { openStoreWaiting } from '../lib/local/store.js';
import { createPrompter, type SetupIo } from '../lib/local/prompt.js';
import { artifactLink, copyText, publishPrompt, writePublishPage } from '../lib/local/publish.js';
import { interactiveLogin, saveEnv } from '../lib/local/token.js';
import { appHome, inSyncedFolder } from '../lib/local/install.js';
import { ensureYtdlp } from '../lib/local/ytdlp-setup.js';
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
const yes = async (q: string, def = true, ended = false): Promise<boolean> => (rl ? rl.yes(q, def, ended) : def);
const step = (n: number, title: string) => console.log(`\n${n}/5  ${title}`);
/** A part of a step: the bot step has one or more per channel. */
const part = (title: string) => console.log(`\n     ${title}`);

const io: SetupIo = { ask, askSecret, yes, ok, todo, say, save: saveEnv, check: CHECK };
const uses = (id: string) => enabledChannels().some((c) => c.id === id);

/** 2: how people reach the bot, then the login of each channel picked (Instagram: pageLogin below, or metaApp + botLogin). */
async function channels(): Promise<boolean> {
  step(2, 'The bot people send reels to');
  await chooseChannels(io, args.includes('--channels'));
  if (uses('instagram') && !(oldMetaApp() ? (await metaApp()) && (await botLogin()) : await pageLogin())) return false;
  for (const c of enabledChannels()) {
    if (!c.setup) continue;
    part(`${c.label} bot`);
    if (!(await c.setup(io))) return false;
  }
  return true;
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
  if (!(await ensureYtdlp(io))) good = false;
  folders();
  return good;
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

/** A Meta app from before Meta closed "API setup with Instagram login" for new apps: its values or its token are in .env. */
function oldMetaApp(): boolean {
  const t = process.env.IG_ACCESS_TOKEN?.trim();
  return t ? !isPageToken(t) : !!process.env.IG_APP_ID?.trim();
}

const PAGE_STEPS = [
  'a. Make an Instagram account for the bot and switch it to a professional account. Keep it public.',
  'b. Make a Facebook Page and link the bot\'s Instagram account to it.',
  'c. https://developers.facebook.com/apps → Create app. Use case: "Manage messaging & content on Instagram".',
  '   Business portfolio: the one of the Page. No need to publish the app.',
  'd. Use cases → Customize → API setup with Facebook login → Add required messaging permissions.',
  'e. https://developers.facebook.com/tools/explorer → pick your app, tick these permissions, Generate Access Token:',
  `   ${PAGE_PERMISSIONS.join(', ')}`,
  'f. https://developers.facebook.com/tools/debug/accesstoken → paste it, Debug, then Extend Access Token at the bottom.',
  '   Copy the new token: that is the one setup asks for.',
  'With pictures: docs/meta-setup.md',
];

/** The bot's login of a new Meta app: one token, turned into the token of the bot's Facebook Page. */
async function pageLogin(): Promise<boolean> {
  part('Instagram: the bot\'s login (lets it read its DMs)');
  if (process.env.IG_ACCESS_TOKEN?.trim()) {
    try {
      const me = await botAccount(new GraphClient(process.env.IG_ACCESS_TOKEN.trim()));
      const left = tokenDaysLeft();
      ok(`logged in as @${me.username ?? '?'}${left !== null ? ` (log in again within ${left} days)` : ''}`);
      return true;
    } catch (e) {
      todo(`the saved token does not work: ${errMsg(e)}`);
      if (CHECK) return false;
    }
  } else if (CHECK) return (todo('no bot login yet (run npm run setup without --check)'), false);
  for (const l of PAGE_STEPS) say(l);
  console.log('');
  for (let left = 5; ; left--) {
    try {
      const login = await askPageLogin(io);
      if (!login) return (todo('not logged in as the bot yet; run npm run setup again to go on here'), false);
      saveEnv(pageEnv(login));
      ok(`logged in as @${login.username}, through the Page "${login.page}"; saved to .env`);
      return true;
    } catch (e) {
      say(`That did not work: ${errMsg(e)}`);
      if (left <= 1) return (todo('not logged in as the bot yet; run npm run setup again to go on here'), false);
    }
  }
}

// ---- Only for a Meta app from before 2026 ("API setup with Instagram login") ----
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
  'More about each step: docs/meta-setup.md, "An older Meta app"',
];

const META_VALUES = [
  ['IG_APP_ID', 'Instagram app ID (step c page; not the Facebook app ID)'],
  ['IG_APP_SECRET', 'Instagram app secret (same page, click Show)'],
  ['IG_REDIRECT_URI', `the redirect address from step e (Enter = ${DEFAULT_REDIRECT})`],
] as const;

/** The Meta app's ID, secret and redirect address in .env. */
async function metaApp(): Promise<boolean> {
  part('Instagram: the Meta app (lets the bot read its DMs)');
  const missing = META_VALUES.filter(([k]) => !process.env[k]?.trim());
  if (!missing.length) return (ok('app ID, secret and redirect address in .env'), true);
  if (CHECK) return (todo(`missing in .env: ${missing.map(([k]) => k).join(', ')} (run npm run setup without --check)`), false);
  for (const l of META_STEPS) say(l);
  console.log('');
  if (!(await metaValues(missing))) return false;
  ok('saved to .env');
  return true;
}

/** Asks for each value until it can be right; an empty answer stops. */
async function metaValues(want: readonly (readonly [string, string])[]): Promise<boolean> {
  for (const [k, label] of want) {
    for (;;) {
      const secret = k === 'IG_APP_SECRET';
      const v = (await (secret ? askSecret : ask)(`        ${label}${secret ? ' (hidden while you paste)' : ''}: `)) || (k === 'IG_REDIRECT_URI' ? DEFAULT_REDIRECT : '');
      if (!v) return (todo(`no ${k} given; run npm run setup again when you have it`), false);
      const wrong = k === 'IG_APP_ID' && !/^\d+$/.test(v) ? 'The app ID is only digits.' : k === 'IG_REDIRECT_URI' && !/^https:\/\//.test(v) ? 'The redirect address must start with https://' : '';
      if (wrong) say(`${wrong} Try again (only Enter = ${k === 'IG_REDIRECT_URI' ? DEFAULT_REDIRECT : 'stop'}).`);
      else {
        saveEnv({ [k]: v });
        break;
      }
    }
  }
  return true;
}

/** A working bot token. */
async function botLogin(): Promise<boolean> {
  part('Instagram: log in as the bot');
  const check = async () => {
    const me = await botAccount(new GraphClient(process.env.IG_ACCESS_TOKEN!.trim()));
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
  for (let left = 4; ; left--) {
    try {
      await interactiveLogin(ask, (l) => console.log(l));
      await check();
      return true;
    } catch (e) {
      const why = errMsg(e);
      say(`That did not work: ${why}`);
      if (/role|tester|not authori[sz]ed|permission|insufficient/i.test(why)) for (const l of TESTER_HINT) say(l);
      if (left <= 1 || !(await yes('        Try the login again?', true))) return (todo('not logged in as the bot yet; run npm run setup again to go on here'), false);
      // They were saved before anything could test them, so this is where a mistyped one shows.
      if (await yes('        Enter the app ID, secret and redirect address again first?', /secret|client|platform app|redirect|app.?id/i.test(why))) {
        if (!(await metaValues(META_VALUES))) return false;
      }
    }
  }
}

/** 3: the owner as person 1. Everyone else joins by DMing the bot. */
async function you(): Promise<boolean> {
  step(3, 'You on the map');
  if (CHECK && !existsSync(dbDir())) return (todo('nobody on the map yet'), false); // opening it would make it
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
    for (const c of enabledChannels()) if (c.ready(process.env)) await c.linkOwner?.(io, store);
    const waiting = (await store.listJoinRequests()).filter((r) => r.status === 'new').length;
    say('Friends: they send the bot any DM, the bot asks their name, and you press Accept in the map\'s inbox.');
    if (waiting) say(`${waiting} ${waiting === 1 ? 'person is' : 'people are'} waiting for that now.`);
    return true;
  } finally {
    await store.close();
  }
}

/** 4: who reads the reels: Claude in claude.ai (default), or a model of your own (docs/ai-providers.md). */
async function aiModel() {
  step(4, 'AI model (reads the reels, plans the days)');
  return aiStep({ ...io, env: process.env });
}

/** 5 (another model than Claude): the map runs in your browser, served by this computer. */
async function standalone(): Promise<boolean> {
  step(5, 'The map');
  ok('it opens in your browser: `npm start` prints the address');
  say('On your phone too: in the map, Settings → Show map on phone.');
  const file = autostartFile();
  if (!file) return true;
  if (autostartOn(file)) ok(`starts by itself when you sign in to Windows (to stop that, delete ${file})`);
  else if (CHECK) say('It does not start by itself when you sign in to Windows (npm run setup can turn that on).');
  else if (await yes('        Start it by itself when you sign in to Windows? It then picks up what friends send without you.', false)) {
    turnOnAutostart(ROOT, file);
    ok(`it will, from the next sign-in: the map is then at http://127.0.0.1:${setting('PORT') ?? 8790} (to stop that, delete ${file})`);
  }
  return true;
}

/** 5 (Claude): the `clip2trip` entry in the Claude desktop app's config, the app restarted, the map published. */
async function viaClaudeApp(): Promise<boolean> {
  step(5, 'The map, in the Claude desktop app');
  return (await register()) && (await publish());
}

async function register(): Promise<boolean> {
  const i = args.indexOf('--config');
  const path = (i >= 0 ? args[i + 1] : undefined) ?? findConfig();
  if (!path) {
    todo('the Claude desktop app is not on this computer. Install it from https://claude.ai/download, open it once and sign in.');
    say('Then run npm run setup again. Rather not? Setup asks for another AI model when you answer "n" to keeping Claude.');
    return false;
  }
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
  // Installed as an extension: an entry here too would have the app run two servers.
  const ext = extensionFolder(dirname(path));
  if (ext && !have && !old) {
    if (ext.folder && resolve(ext.folder) !== resolve(process.cwd())) say(`Careful: the Clip2Trip extension uses another folder, ${ext.folder}`);
    return (ok('the Claude app has the Clip2Trip extension'), true);
  }
  if (!old && JSON.stringify(have) === JSON.stringify(want)) return (ok('the Claude app knows the Clip2Trip server'), true);
  if (CHECK) return (todo('the Claude app does not know the Clip2Trip server yet'), false);

  say(`The Claude app starts a small Clip2Trip server for the map. To ${have ? 'change' : 'add'} it, setup writes this in its settings file`);
  say(`(${path}; the old version is kept as .bak):`);
  console.log(JSON.stringify({ [SERVER]: want }, null, 2).replace(/^/gm, '          '));
  if (old) say('and removes the entry "reelsbot", this server under its old name');
  if (!(await yes('        Write this?', true))) return (todo('the Claude app does not know the Clip2Trip server yet'), false);
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) copyFileSync(path, `${path}.bak`);
  config = withServer(config, SERVER, want);
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
  ok('written');
  await restartClaude();
  return true;
}

/** The app reads its settings file only when it starts, and closing its window does not stop it. */
async function restartClaude(): Promise<void> {
  const quit = process.platform === 'darwin' ? 'Quit the Claude app (Cmd+Q)' : 'Quit the Claude app: right-click its icon next to the clock → Quit. Closing the window is not enough';
  for (let i = 0; i < 5; i++) {
    const running = await claudeRunning();
    if (running === false) return ok('the Claude app is closed. Open it again now: it starts the server');
    if (running === null) return say(`${quit}. Then open it again.`);
    say(i ? 'It is still running. Quit it, and leave it closed until setup says so.' : `${quit}. Don't open it again yet.`);
    if (/^s/i.test(await ask('        Press Enter when you have done that (or type skip): '))) break;
  }
  say('The map works only after the Claude app was quit and opened again.');
}

/** The map as a page on the owner's claude.ai account. Claude publishes it; the link they paste back is how we know. */
async function publish(): Promise<boolean> {
  part('Publish the map (once)');
  const link = process.env.CLIP2TRIP_MAP_URL?.trim();
  if (link) return (ok(`your map: ${link}`), true);
  if (CHECK) return (todo('the map is not published yet, or setup does not know its link'), false);
  const prompt = publishPrompt(writePublishPage(ROOT), join(ROOT, 'artifact', 'capabilities.json'));
  const copied = await copyText(prompt);
  say(`1. In the Claude desktop app, open Code, start a new session and choose this folder: ${ROOT}`);
  say(`2. Paste this and send it${copied ? ' (it is on your clipboard already)' : ''}:`);
  console.log(`\n${prompt.replace(/^/gm, '          ')}\n`);
  say('3. Claude answers with a link. Published it before? Then paste that link.');
  for (let i = 0; i < 3; i++) {
    const a = await ask('        The link (Enter = later): ');
    if (!a) break;
    const url = artifactLink(a);
    if (url) {
      saveEnv({ CLIP2TRIP_MAP_URL: url });
      return (ok(`your map: ${url}`), true);
    }
    say('That is not a link to an artifact on claude.ai. It looks like https://claude.ai/artifact/…');
  }
  return (todo('publish the map as above, then run npm run setup again and paste its link'), false);
}

if (args.includes('--page')) {
  console.log(writePublishPage(ROOT));
  process.exit(0);
}
console.log(`Clip2Trip setup${CHECK ? ' (check only)' : ''}. Steps that are done are skipped; run it again any time.`);
let done = false;
let viaClaude = true;
try {
  // A check goes on past what is missing, to name all of it; setup itself stops there.
  let good = await tools();
  for (const next of [channels, you, async () => {
    const ai = await aiModel();
    viaClaude = ai.provider === 'claude';
    return ai.done;
  }, () => (viaClaude ? viaClaudeApp() : standalone())]) {
    if (good || CHECK) good = (await next()) && good;
  }
  done = good;
} finally {
  rl?.close();
}
const bot = enabledChannels().map((c) => c.label).join(' or ');
const daily = uses('telegram') ? (viaClaude ? '\nOpen the Claude app at least once a day: Telegram deletes what the bot has not picked up within 24 hours.' : '\nKeep npm start running, or start it at least once a day: Telegram deletes what the bot has not picked up within 24 hours.') : '';
console.log(
  !done
    ? `\nNot finished: see the TODO ${CHECK ? 'lines' : 'line'} above, then run \`npm run setup\`${CHECK ? '' : ' again. It goes on where you are now'}.`
    : `\nAll set. ${viaClaude ? 'Open your map in the Claude desktop app (under Artifacts).' : 'Run `npm start` and open the address it prints.'}\n` +
        `Then send the bot a reel on ${bot} and press Update in the map. No reel at hand? The map gives you one to try.\n` +
        `Friends just send the bot something, and you let them in from the map's inbox.${daily}`,
);
