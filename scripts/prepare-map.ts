/**
 * Get a new version of the published map ready, without anyone reading the whole page again (docs/publish-artifact.md).
 *   npm run prepare-map                       build dist/map/index.html; say what is live, what changed and what to do
 *   npm run prepare-map published <id>        after publishing: remember this version as the live one
 * The record of the last publish is data/map-published.json (this computer only).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from '../lib/local/app.js';
import { type MapState, mapState, planPublish, readPublished, savePublished } from '../lib/local/publish.js';
import { commandWords } from '../lib/local/words.js';
import { writePublishPage } from '../lib/local/publish-page.js';

function commit(): string | undefined {
  try {
    const git = (...a: string[]) => execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return git('status', '--porcelain', '--', 'artifact') ? undefined : git('rev-parse', '--short', 'HEAD');
  } catch {
    return undefined; // no git, or not a checkout
  }
}

const words = commandWords();
const page = join(ROOT, 'dist', 'map', 'index.html');
if (words.has('published')) {
  const version = words.after('published');
  if (!version || !/^[\w-]+$/.test(version)) throw new Error('Give the version id the publish answered with: npm run prepare-map published <id>');
  if (!existsSync(page)) throw new Error('There is no dist/map/index.html: run npm run prepare-map first');
  const now: MapState = { ...mapState(ROOT, page), version, commit: commit(), at: new Date().toISOString() };
  savePublished(ROOT, now);
  console.log(`Remembered: version ${version}, page ${now.build}, sha256 ${now.sha256}`);
} else {
  writePublishPage(ROOT);
  for (const line of planPublish(page, mapState(ROOT, page), readPublished(ROOT))) console.log(line);
}
