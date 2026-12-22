/** Start the map's server (npm start) when you sign in to Windows: one small file in the Startup folder. Delete it to stop that. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function autostartFile(env = process.env, platform = process.platform): string | null {
  return platform === 'win32' && env.APPDATA ? join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Clip2Trip.cmd') : null;
}

/** Pure: a minimised window that runs the server. `%` is doubled: a batch file would read %x% as a variable. */
export function autostartScript(root: string, node = process.execPath): string {
  const q = (p: string) => `"${p.replace(/%/g, '%%')}"`;
  return [
    '@echo off',
    'rem Starts the Clip2Trip map when you sign in. Delete this file to stop that.',
    'chcp 65001 >nul',
    `cd /d ${q(root)}`,
    `start "Clip2Trip" /min ${q(node)} --disable-warning=ExperimentalWarning --import tsx scripts/web.ts`,
    '',
  ].join('\r\n');
}

export const autostartOn = (file = autostartFile()): boolean => !!file && existsSync(file);

export function turnOnAutostart(root: string, file: string): void {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, autostartScript(root));
}
