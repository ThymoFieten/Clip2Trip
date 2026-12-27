import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { embedUrl, extractAudio, extractFrames, isInstagramPage, MAX_FRAMES, parseEmbedVideoUrl, parseOgImage, probe, runFfmpeg, splitJpegs } from '../lib/media.js';

let dir = '';
let withAudio = '';
let silent = '';

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'reels-media-test-'));
  withAudio = join(dir, 'a.mp4');
  silent = join(dir, 'b.mp4');
  const src = ['-f', 'lavfi', '-i', 'testsrc=duration=5:size=640x360:rate=25'];
  let r = await runFfmpeg([...src, '-f', 'lavfi', '-i', 'sine=duration=5', '-shortest', '-pix_fmt', 'yuv420p', '-y', withAudio], 60_000);
  assert.equal(r.code, 0, r.stderr);
  r = await runFfmpeg([...src, '-pix_fmt', 'yuv420p', '-y', silent], 60_000);
  assert.equal(r.code, 0, r.stderr);
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Width from the first SOFn marker of a JPEG. */
function jpegWidth(buf: Buffer): number {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return -1;
    const marker = buf[i + 1]!;
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return buf.readUInt16BE(i + 7);
    }
    i += 2 + len;
  }
  return -1;
}

test('probe reads duration and streams', async () => {
  const p = await probe(withAudio);
  assert.ok(p.durationSec && Math.abs(p.durationSec - 5) < 0.2, String(p.durationSec));
  assert.equal(p.hasAudio, true);
  assert.equal(p.hasVideo, true);
  assert.equal((await probe(silent)).hasAudio, false);
});

test('extractFrames: 1 per second, 480 wide', async () => {
  const frames = await extractFrames(withAudio);
  assert.ok(frames.length >= 5 && frames.length <= 6, String(frames.length));
  for (const b64 of frames) {
    const jpg = Buffer.from(b64, 'base64');
    assert.equal(jpg[0], 0xff);
    assert.equal(jpg[1], 0xd8);
    assert.equal(jpegWidth(jpg), 480);
  }
});

test('extractAudio: mp3 when audio present, null when not', async () => {
  const mp3 = await extractAudio(withAudio);
  assert.ok(mp3 && mp3.length > 1000);
  // ID3 tag or MPEG frame sync
  assert.ok(mp3.subarray(0, 3).toString() === 'ID3' || (mp3[0] === 0xff && (mp3[1]! & 0xe0) === 0xe0));
  assert.equal(await extractAudio(silent), null);
});

test('isInstagramPage: permalinks yes, CDN video no', () => {
  assert.equal(isInstagramPage('https://www.instagram.com/reel/DExampleBB2/'), true);
  assert.equal(isInstagramPage('https://instagram.com/p/abc123/'), true);
  assert.equal(isInstagramPage('https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1'), false);
  assert.equal(isInstagramPage('https://evil.com/reel/x'), false);
  assert.equal(isInstagramPage('not a url'), false);
});

test('parseOgImage: decodes entities, rejects non-https', () => {
  const html = '<meta property="og:image" content="https://scontent.cdninstagram.com/v/a.jpg?x=1&amp;y=2" />';
  assert.equal(parseOgImage(html), 'https://scontent.cdninstagram.com/v/a.jpg?x=1&y=2');
  // Once only: an escaped "&#x2F;" is that text, not a slash.
  assert.equal(parseOgImage('<meta property="og:image" content="https:&#x2F;&#x2F;a.example/x?q=&amp;#x2F;">'), 'https://a.example/x?q=&#x2F;');
  assert.equal(parseOgImage('<meta property="og:image" content="javascript:alert(1)">'), null);
  assert.equal(parseOgImage('<html></html>'), null);
});

test('embedUrl: reel and post pages, nothing else', () => {
  assert.equal(embedUrl('https://www.instagram.com/reel/DExampleAA1/'), 'https://www.instagram.com/reel/DExampleAA1/embed/captioned/');
  assert.equal(embedUrl('https://www.instagram.com/reels/DExampleAA1/?igsh=x'), 'https://www.instagram.com/reel/DExampleAA1/embed/captioned/');
  assert.equal(embedUrl('https://instagram.com/p/abc_1-2/'), 'https://www.instagram.com/p/abc_1-2/embed/captioned/');
  assert.equal(embedUrl('https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1'), null);
});

test('parseEmbedVideoUrl: unescapes the nested JSON string, only Instagram CDN https', () => {
  // Shape copied from a real embed page (2026-10-08), URL shortened.
  const html = String.raw`{\"count\":39399}},\"video_url\":\"https:\\\/\\\/scontent-ord5-1.cdninstagram.com\\\/o1\\\/v\\\/t2\\\/f2\\\/m86\\\/AQOu.mp4?_nc_cat=109\\u0026_nc_sid=5e9851\\u0026efg=eyJ9\\u00253D\",\"video_view_count\":1`;
  assert.equal(parseEmbedVideoUrl(html), 'https://scontent-ord5-1.cdninstagram.com/o1/v/t2/f2/m86/AQOu.mp4?_nc_cat=109&_nc_sid=5e9851&efg=eyJ9%3D');
  assert.equal(parseEmbedVideoUrl('{"video_url":"https://video.xx.fbcdn.net/v/a.mp4?x=1"}'), 'https://video.xx.fbcdn.net/v/a.mp4?x=1');
  assert.equal(parseEmbedVideoUrl('{"video_url":"https://evil.com/a.mp4"}'), null);
  assert.equal(parseEmbedVideoUrl('{"video_url":"http://scontent.cdninstagram.com/a.mp4"}'), null);
  assert.equal(parseEmbedVideoUrl('<html>Watch on Instagram</html>'), null);
});

test('extractFrames: long video is capped at MAX_FRAMES', async () => {
  const long = join(dir, 'long.mp4');
  const r = await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=duration=120:size=320x180:rate=5', '-pix_fmt', 'yuv420p', '-y', long], 120_000);
  assert.equal(r.code, 0, r.stderr);
  const frames = await extractFrames(long);
  assert.ok(frames.length >= MAX_FRAMES - 2 && frames.length <= MAX_FRAMES, String(frames.length));
});

test('splitJpegs: splits concatenated JPEGs, ignores junk', () => {
  const a = Buffer.from([0xff, 0xd8, 1, 2, 0xff, 0x00, 0xff, 0xd9]);
  const b = Buffer.from([0xff, 0xd8, 3, 0xff, 0xd9]);
  const parts = splitJpegs(Buffer.concat([Buffer.from([7]), a, b, Buffer.from([0xff, 0xd8, 9])]));
  assert.deepEqual(parts.map((p) => p.length), [a.length, b.length]);
});
