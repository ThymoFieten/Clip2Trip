/**
 * Publishing the map as a Claude artifact (setup's last step, docs/publish-artifact.md): the page as one complete HTML
 * file, and the prompt that has Claude publish it with the capabilities in artifact/capabilities.json.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** What claude.ai needs around map.html, which starts at its <title>: the character set above all. */
const HEAD =
  '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  '<style>:root{color-scheme:light;box-sizing:border-box;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}' +
  'html{scroll-padding-top:env(safe-area-inset-top,0px)}body{margin:0;padding:0;font:14px -apple-system,BlinkMacSystemFont,sans-serif;background:#fff;color:#000}' +
  'img{max-width:100%}[hidden]:not([hidden=until-found i]){display:none!important}</style></head><body>\n';

export const publishPage = (map: string): string => `${HEAD}${map}\n</body></html>`;

/** Writes dist/map/index.html and returns its path. */
export function writePublishPage(root: string): string {
  const dir = join(root, 'dist', 'map');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'index.html');
  writeFileSync(path, publishPage(readFileSync(join(root, 'artifact', 'map.html'), 'utf8')));
  return path;
}

/** For a Claude Code session in the Clip2Trip folder: only there can Claude publish a file from disk instead of retyping it. */
export function publishPrompt(page: string, capabilities: string): string {
  return [
    'Publish my Clip2Trip map as a new, private artifact on claude.ai. It is a finished page from this open-source project, so publish it unchanged.',
    '',
    `1. Publish this file from disk as index.html, with the title "Clip2Trip" and the icon "map": ${page}`,
    '   Use the artifacts tool that takes files from disk (publish_files). Do not retype or edit the page.',
    `2. Then declare the capabilities in this file for that artifact, exactly as they are, nothing added or left out: ${capabilities}`,
    '3. Read the declaration back and check that it matches the file.',
    '4. Give me the link of the artifact.',
  ].join('\n');
}

/** An artifact's address on claude.ai, cleaned up; null when it is something else. */
export function artifactLink(text: string): string | null {
  const m = /https:\/\/claude\.ai\/(?:public\/)?artifacts?\/[\w-]+/.exec(text);
  return m ? m[0] : null;
}

/** The programs that put text on the clipboard, first one that works wins. */
export function clipboardCommands(platform = process.platform): [string, string[]][] {
  if (platform === 'win32') return [['clip.exe', []]];
  if (platform === 'darwin') return [['pbcopy', []]];
  return [['wl-copy', []], ['xclip', ['-selection', 'clipboard']]];
}

/** True when the text is on the clipboard; false (never an error) when this computer has no way to put it there. */
export async function copyText(text: string, commands = clipboardCommands()): Promise<boolean> {
  for (const [cmd, args] of commands) {
    const ok = await new Promise<boolean>((done) => {
      const p = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      p.on('error', () => done(false));
      p.on('close', (code) => done(code === 0));
      p.stdin.on('error', () => {});
      // clip.exe reads other letters than a-z right only as UTF-16 with its mark in front.
      p.stdin.end(cmd === 'clip.exe' ? Buffer.from('\ufeff' + text, 'utf16le') : text);
    });
    if (ok) return true;
  }
  return false;
}
