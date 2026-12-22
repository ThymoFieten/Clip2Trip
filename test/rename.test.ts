// An install made under the old name (ReelsBot) keeps working: lib/local/legacy.ts and its users.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dbDir, homeDir, ROOT } from '../lib/local/app.js';
import { reloadToken } from '../lib/local/bot-token.js';
import { appHome } from '../lib/local/install.js';
import { hasOldServer, setting, withServer } from '../lib/local/legacy.js';

test('settings: the new name wins, the old one still works, an empty new one does not hide it', () => {
  assert.equal(setting('DB', { REELS_DB: 'old' }), 'old');
  assert.equal(setting('DB', { REELS_DB: 'old', CLIP2TRIP_DB: 'new' }), 'new');
  assert.equal(setting('CHANNELS', { REELSBOT_CHANNELS: 'telegram', CLIP2TRIP_CHANNELS: ' ' }), 'telegram');
  assert.equal(setting('PORT', {}), undefined);
  assert.equal(homeDir({ REELSBOT_HOME: 'C:\\old' }), 'C:\\old', 'a config written before the rename');
  assert.equal(homeDir({ REELSBOT_HOME: 'C:\\old', CLIP2TRIP_HOME: ' C:\\new ' }), 'C:\\new');
  assert.equal(homeDir({}), ROOT);
  const before = { ...process.env };
  delete process.env.CLIP2TRIP_DB;
  process.env.REELS_DB = 'elsewhere';
  assert.equal(dbDir(), 'elsewhere');
  process.env = before;
});

test('.env written before the rename is re-read for the channels too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clip2trip-env-'));
  const before = { ...process.env };
  delete process.env.CLIP2TRIP_CHANNELS;
  writeFileSync(join(dir, '.env'), 'REELSBOT_CHANNELS=telegram\n');
  reloadToken(join(dir, '.env'));
  assert.equal(setting('CHANNELS'), 'telegram');
  process.env = before;
  rmSync(dir, { recursive: true, force: true });
});

test('app folder: an install keeps its old folder until the new one exists', () => {
  const local = mkdtempSync(join(tmpdir(), 'clip2trip-home-'));
  const home = () => appHome({ LOCALAPPDATA: local }, 'win32', local);
  assert.equal(home(), join(local, 'Clip2Trip'), 'a fresh install');
  mkdirSync(join(local, 'ReelsBot'));
  assert.equal(home(), join(local, 'ReelsBot'), 'data stays where it is');
  mkdirSync(join(local, 'Clip2Trip'));
  assert.equal(home(), join(local, 'Clip2Trip'));
  rmSync(local, { recursive: true, force: true });
});

test('Claude config: the old server entry is replaced, other servers stay', () => {
  const config = { theme: 'x', mcpServers: { reelsbot: { command: 'a' }, other: { command: 'b' } } };
  assert.ok(hasOldServer(config));
  const next = withServer(config, 'clip2trip', { command: 'c' });
  assert.deepEqual(next, { theme: 'x', mcpServers: { other: { command: 'b' }, clip2trip: { command: 'c' } } });
  assert.ok(!hasOldServer(next));
  assert.deepEqual(withServer({}, 'clip2trip', 1), { mcpServers: { clip2trip: 1 } });
});

test('map: choices saved in the browser before the rename move over once', () => {
  const page = readFileSync(join(ROOT, 'artifact/map.html'), 'utf8').replace(/\r\n/g, '\n');
  const start = page.indexOf('// Choices this browser saved before the rename');
  const code = page.slice(start, page.indexOf('/* storage blocked */ }', start) + '/* storage blocked */ }'.length);
  const store = new Map([['nzreels.person', 'all'], ['nzreels.view', 'old'], ['clip2trip.view', 'new']]);
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  new Function('localStorage', code)(localStorage);
  assert.deepEqual(Object.fromEntries(store), { 'clip2trip.person': 'all', 'clip2trip.view': 'new' });
});
