/** The Claude desktop app on this computer, for setup: where its config is, whether it is installed, whether it runs. */
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Places the app keeps claude_desktop_config.json (newest layout first). */
export function configCandidates(env = process.env, platform = process.platform, home = homedir()): string[] {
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

/**
 * The config to change: the first that exists, else the first whose folder does (the app was opened, but nobody
 * changed its settings yet). null = the app was never opened here.
 */
export function findConfig(candidates = configCandidates()): string | null {
  return candidates.find((p) => existsSync(p)) ?? candidates.find((p) => existsSync(dirname(p))) ?? null;
}

/** The clip2trip extension (npm run build-mcpb), switched on in the app whose settings are in `configDir`; null = not there. */
export function extensionFolder(configDir: string): { folder: string | null } | null {
  const id = 'local.mcpb.clip2trip.clip2trip';
  if (!existsSync(join(configDir, 'Claude Extensions', id))) return null;
  try {
    const s = JSON.parse(readFileSync(join(configDir, 'Claude Extensions Settings', `${id}.json`), 'utf8'));
    return s.isEnabled === false ? null : { folder: s.userConfig?.clip2trip_folder ?? null };
  } catch {
    return { folder: null };
  }
}

/** Pure: is one of these program paths the desktop app? Claude Code's program is also called claude. */
export function isDesktopApp(paths: string[], platform = process.platform): boolean {
  const app = platform === 'win32' ? /\\(WindowsApps\\Claude_[^\\]+|AnthropicClaude)\\.*claude\.exe$/i : /\/Claude\.app\/Contents\/MacOS\/Claude$/;
  return paths.some((p) => app.test(p.trim()));
}

/** Is the desktop app running now? null = could not find out. */
export function claudeRunning(platform = process.platform): Promise<boolean | null> {
  const [cmd, args] =
    platform === 'win32' ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Process claude -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }; exit 0']]
    : ['ps', ['-axo', 'comm=']];
  if (platform !== 'win32' && platform !== 'darwin') return Promise.resolve(null);
  return new Promise((done) => {
    execFile(cmd as string, args as string[], { timeout: 15_000, windowsHide: true, maxBuffer: 4_000_000 }, (e, out) => done(e ? null : isDesktopApp(String(out).split(/\r?\n/), platform)));
  });
}

/** The app's settings with our server in them under `name`; everything else in there stays. */
export const withServer = <T extends Record<string, any>>(config: T, name: string, entry: unknown): T => ({ ...config, mcpServers: { ...config.mcpServers, [name]: entry } });
