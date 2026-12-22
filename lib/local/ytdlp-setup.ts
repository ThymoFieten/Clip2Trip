/**
 * yt-dlp for setup and the test copy (npm run try): required, so it is downloaded when it is missing (the official
 * build, checked against its release's checksum) into the app folder, and its absolute path goes into .env: the Claude
 * app starts the server with its own PATH, which often lacks a fresh install.
 */
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { appHome, downloadYtdlp, onPath } from './install.js';
import type { SetupIo } from './prompt.js';
import { errMsg } from './util.js';
import { ytdlpBin, ytdlpVersion } from './ytdlp.js';

type Io = Pick<SetupIo, 'ok' | 'todo' | 'say' | 'save' | 'check'>;

export async function ensureYtdlp(io: Io, dir = join(appHome(), 'bin'), download = downloadYtdlp): Promise<boolean> {
  let v = await ytdlpVersion();
  const bin = ytdlpBin();
  if (v && !isAbsolute(bin)) {
    const abs = onPath(bin);
    if (abs && !io.check) io.save({ YTDLP_PATH: abs });
  }
  if (v) return (io.ok(`yt-dlp ${v}`), true);
  if (io.check) return (io.todo('yt-dlp is missing (npm run setup downloads it)'), false);

  // Downloaded before, by the other of setup and the test copy (each has its own .env).
  const have = join(dir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  if (existsSync(have)) {
    io.save({ YTDLP_PATH: have });
    if ((v = await ytdlpVersion())) return (io.ok(`yt-dlp ${v}`), true);
  }
  try {
    io.say('Downloading yt-dlp, which reads the reels (from github.com/yt-dlp)…');
    const path = await download(dir);
    io.save({ YTDLP_PATH: path });
    if ((v = await ytdlpVersion())) return (io.ok(`yt-dlp ${v} downloaded and checked (${path}; updates itself weekly)`), true);
    io.todo(`yt-dlp was downloaded to ${path} but it does not run`);
  } catch (e) {
    io.todo(`yt-dlp could not be downloaded: ${errMsg(e)}`);
  }
  io.save({ YTDLP_PATH: '' }); // the one you install yourself must be found
  io.say(`Install it yourself, then start this again:  ${process.platform === 'win32' ? 'winget install yt-dlp' : process.platform === 'darwin' ? 'brew install yt-dlp' : 'pip install yt-dlp'}`);
  return false;
}
