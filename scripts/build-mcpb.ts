/**
 * npm run build-mcpb: the local MCP server as a Claude desktop extension (dist/clip2trip.mcpb).
 * Double-clicking the file installs the `clip2trip` server in the Claude app, instead of setup's last step
 * (editing claude_desktop_config.json). The owner picks the Clip2Trip folder at install (its .env and data/
 * stay there: the server reads CLIP2TRIP_HOME). The other setup steps (yt-dlp, Meta values, bot login) are
 * still `npm run setup`.
 *
 * Built in a temp folder from an explicit file list, never from the repo root (.env and data/ must not end
 * up in the bundle): esbuild bundles our own code only (npm packages stay external: PGlite loads its
 * wasm next to its module, ffmpeg-static points at its binary), then production node_modules are
 * installed next to it and `mcpb pack` zips the folder.
 *
 * Version: the release version, i.e. package.json on origin/main (or this folder's own, when that is higher). `npm run build-mcpb -- --version 1.2.3` sets it by hand, e.g. for a release PR not yet merged.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { ROOT } from '../lib/local/app.js';

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

const SEMVER = /^\d+\.\d+\.\d+$/;
const newer = (a: string, b: string) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
};
/** --version wins; else the higher of main's (the last release) and this checkout's package.json version. */
export function pickVersion(flag: string | undefined, onMain: string | null, own: string): string {
  if (flag !== undefined) {
    if (!SEMVER.test(flag)) throw new Error(`--version needs x.y.z, got "${flag}"`);
    return flag;
  }
  return onMain && SEMVER.test(onMain) && newer(onMain, own) ? onMain : own;
}
function mainVersion(): string | null {
  try {
    execFileSync('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: ROOT, stdio: 'ignore', timeout: 30_000 });
  } catch { /* offline: use what was fetched last */ }
  try {
    return JSON.parse(execFileSync('git', ['show', 'origin/main:package.json'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).version ?? null;
  } catch { return null; } // no git or no origin/main (a downloaded copy): this folder's package.json
}

// What the install screen lists. The developer SQL tools (CLIP2TRIP_SQL_TOOLS=1) are not part of the extension.
const TOOLS: Record<string, string> = {
  load_map: 'Read your saved places, reels and people for the map',
  reel_frames: 'Read the video frames of a reel, for Claude to look at',
  save_changes: 'Save edits from the map (pins placed, moved, renamed or deleted; reel status; join requests)',
  pull: 'Fetch new DMs sent to your Instagram bot and download their videos',
  geocode: 'Look a place up on OpenStreetMap',
  suggest_places: 'Suggest places while you type a name (OpenStreetMap)',
  travel_time: 'Travel times between stops (OpenStreetMap routing, public transport timetables)',
  route_line: 'The road shape of a route, to draw it on the map',
  map_files: 'Street map pieces from OpenFreeMap, kept on this computer',
  server_info: "This server's version, settings and newest log lines (no tokens), for a problem report",
};
export const DEV_TOOLS = ['query', 'execute_sql'];

export function manifest(version: string) {
  return {
    manifest_version: '0.3',
    name: 'clip2trip',
    // The desktop app names an extension's server after display_name, and the map asks for host:clip2trip.
    display_name: 'clip2trip',
    version,
    description: 'The local server the Clip2Trip map talks to: reads the bot\'s Instagram DMs and keeps your places on this computer.',
    author: { name: 'Clip2Trip' },
    repository: { type: 'git', url: 'https://github.com/ThymoFieten/clip2trip' },
    license: 'MIT',
    icon: 'icon.png',
    server: {
      type: 'node',
      // Built for this computer's platform only (ffmpeg-static installs one binary).
      entry_point: 'server/bin/mcp.js',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/server/bin/mcp.js'],
        env: { CLIP2TRIP_HOME: '${user_config.clip2trip_folder}', CLIP2TRIP_EXTENSION: '1' },
      },
    },
    tools: Object.entries(TOOLS).map(([name, description]) => ({ name, description })),
    user_config: {
      clip2trip_folder: {
        type: 'directory',
        title: 'Clip2Trip folder',
        description: 'The folder where you ran `npm run setup` (it holds .env with the bot login and the data folder).',
        required: true,
      },
    },
    compatibility: { platforms: [process.platform as 'win32' | 'darwin' | 'linux'], runtimes: { node: '>=22' } },
  };
}

async function main() {
  const i = process.argv.indexOf('--version');
  const version = pickVersion(i >= 0 ? process.argv[i + 1] ?? '' : undefined, mainVersion(), pkg.version);
  const stage = mkdtempSync(join(tmpdir(), 'clip2trip-mcpb-'));
  try {
    await build({
      entryPoints: [join(ROOT, 'scripts/mcp.ts')],
      outfile: join(stage, 'server/bin/mcp.js'),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      packages: 'external',
      define: { __CLIP2TRIP_VERSION__: JSON.stringify(version) },
      logLevel: 'warning',
    });
    writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest(version), null, 2));
    writeFileSync(
      join(stage, 'package.json'),
      JSON.stringify({ name: 'clip2trip-extension', version, private: true, type: 'module', dependencies: pkg.dependencies }, null, 2),
    );
    cpSync(join(ROOT, 'package-lock.json'), join(stage, 'package-lock.json'));
    cpSync(join(ROOT, 'LICENSE'), join(stage, 'LICENSE'));
    cpSync(join(ROOT, 'docs/brand/icon.png'), join(stage, 'icon.png'));
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npm, ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: stage, stdio: 'inherit', shell: process.platform === 'win32' });
    const out = resolve(ROOT, 'dist/clip2trip.mcpb');
    mkdirSync(join(ROOT, 'dist'), { recursive: true });
    // Fetched when needed, not a devDependency: packages behind it have open security warnings, which every install of
    // Clip2Trip then showed. Run in the temp folder with plain names: npm needs a shell on Windows.
    execFileSync(npm, ['exec', '--yes', '--package=@anthropic-ai/mcpb@2.1.2', '--', 'mcpb', 'pack', '.', 'clip2trip.mcpb'], { cwd: stage, stdio: 'inherit', shell: process.platform === 'win32' });
    copyFileSync(join(stage, 'clip2trip.mcpb'), out);
    console.log(`\nBuilt ${out} (version ${version}). Install: double-click it (or Claude app → Settings → Extensions), pick the Clip2Trip folder.`);
    console.log('Remove any "clip2trip" or "reelsbot" entry from claude_desktop_config.json (and the old reelsbot extension), or the app runs two servers.');
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await main();
