/**
 * Publishing the map as a Claude artifact (docs/publish-artifact.md): the prompt that has Claude publish it the first time
 * (setup's last step), and for later versions what is live and what changed (npm run prepare-map). The page itself is
 * made in publish-page.ts.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A build of the map, and once it is live also which version of the artifact it is. */
export interface MapState {
  /** Of dist/map/index.html. The artifact's list_files gives the same number for the live page. */
  sha256: string;
  /** Of artifact/capabilities.json, whatever its line ends and spaces. */
  capabilities: string;
  /** PAGE_BUILD in map.html (artifact/src/store/problems.js). */
  build: string;
  version?: string;
  /** The commit it was built from; left out when artifact/ had changes that were not committed. */
  commit?: string;
  at?: string;
}

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const recordPath = (root: string) => join(root, 'data', 'map-published.json');

export function mapState(root: string, page: string): MapState {
  const html = readFileSync(page);
  return {
    sha256: sha256(html),
    capabilities: sha256(JSON.stringify(JSON.parse(readFileSync(join(root, 'artifact', 'capabilities.json'), 'utf8')))),
    build: /\bPAGE_BUILD ?= ?"([^"]+)"/.exec(html.toString('utf8'))?.[1] ?? '?',
  };
}

export function readPublished(root: string): MapState | null {
  try {
    return JSON.parse(readFileSync(recordPath(root), 'utf8')) as MapState;
  } catch {
    return null; // never published from here
  }
}

export function savePublished(root: string, state: MapState): void {
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(recordPath(root), `${JSON.stringify(state, null, 2)}\n`);
}

/** What `npm run prepare-map` says: written for the Claude session that publishes, so it needs few and small calls. */
export function planPublish(page: string, now: MapState, last: MapState | null): string[] {
  const out = [`Page: ${page}`, `  build ${now.build}, sha256 ${now.sha256}`];
  if (!last) {
    return [...out, 'No earlier publish is known on this computer. Read the live page before replacing it, and declare artifact/capabilities.json after publishing.',
      'Then: npm run prepare-map published <version id>'];
  }
  out.push(`Last published: version ${last.version}, build ${last.build}${last.commit ? `, commit ${last.commit}` : ''}`);
  const sameCaps = last.capabilities === now.capabilities;
  if (last.sha256 === now.sha256) return [...out, sameCaps ? 'Nothing to publish: this page is the live one.' : 'The page is the live one; only the capabilities changed: declare artifact/capabilities.json.'];
  if (last.build === now.build) out.push('Careful: PAGE_BUILD is still that of the live page. Count it up in artifact/src/store/problems.js, run npm run build-page, then this again.');
  if (last.commit) out.push(`What changed since: git diff ${last.commit} -- artifact`);
  return [...out,
    '1. list_files on the map. index.html must have this sha256, else someone changed the live page: stop and look at that first.',
    `   ${last.sha256}`,
    '2. publish_files with this page as index.html and the version list_files gave as base_version.',
    sameCaps ? '   The capabilities did not change: nothing to declare or read back.' : '   Then declare artifact/capabilities.json: it changed.',
    '3. npm run prepare-map published <the new version id>'];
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
