import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { appHome, downloadYtdlp, inSyncedFolder, sumFor, ytdlpAsset } from '../lib/local/install.js';

test('install: synced folders are recognised', () => {
  assert.ok(inSyncedFolder('D:\\OneDrive - Some University\\Personal projects\\Clip2Trip\\data\\pglite'));
  assert.ok(inSyncedFolder('C:\\Users\\me\\OneDrive\\Clip2Trip'));
  assert.ok(inSyncedFolder('/Users/me/Dropbox/Clip2Trip/data/pglite'));
  assert.ok(inSyncedFolder('/Users/me/Library/Mobile Documents/com~apple~CloudDocs/Clip2Trip'));
  assert.ok(!inSyncedFolder('C:\\Users\\me\\AppData\\Local\\Clip2Trip\\pglite'));
  assert.ok(!inSyncedFolder('/home/me/code/onedrive-tools/Clip2Trip'), 'a folder merely named like it is fine');
});

test('install: app folder per platform, outside sync', () => {
  assert.equal(appHome({ LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\H'), join('C:\\L', 'Clip2Trip'));
  assert.equal(appHome({}, 'darwin', '/Users/me'), join('/Users/me', 'Library', 'Application Support', 'Clip2Trip'));
  assert.equal(appHome({}, 'linux', '/home/me'), join('/home/me', '.local', 'share', 'clip2trip'));
});

test('install: yt-dlp release file and checksum lookup', () => {
  assert.equal(ytdlpAsset('win32', 'x64'), 'yt-dlp.exe');
  assert.equal(ytdlpAsset('linux', 'arm64'), 'yt-dlp_linux_aarch64');
  assert.equal(ytdlpAsset('freebsd' as any, 'x64'), null);
  const sums = `${'a'.repeat(64)}  yt-dlp\n${'b'.repeat(64)}  yt-dlp.exe\n`;
  assert.equal(sumFor(sums, 'yt-dlp.exe'), 'b'.repeat(64));
  assert.equal(sumFor(sums, 'yt-dlp_macos'), null);
});

test('install: the download is kept only when its checksum matches', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rb-ytdlp-'));
  const asset = ytdlpAsset()!;
  const body = Buffer.from('fake yt-dlp');
  const hash = createHash('sha256').update(body).digest('hex');
  const fake = (sum: string) => (async (url: string) =>
    url.endsWith('SHA2-256SUMS') ? new Response(`${sum}  ${asset}\n`) : new Response(body)) as unknown as typeof fetch;
  try {
    await assert.rejects(downloadYtdlp(dir, fake('0'.repeat(64))), /checksum/);
    assert.equal(existsSync(join(dir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')), false);
    const path = await downloadYtdlp(dir, fake(hash));
    assert.equal(readFileSync(path, 'utf8'), 'fake yt-dlp');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
