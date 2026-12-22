import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseReelLink, splitMessage } from '../lib/local/links.js';
import { GraphClient, GraphError } from '../lib/local/instagram.js';

test('parseReelLink: Instagram reel/post variants normalise to one key', () => {
  const want = { source: 'instagram', url: 'https://www.instagram.com/reel/DAbc123_-x/', key: 'instagram:DAbc123_-x', kind: 'reel' };
  for (const u of [
    'https://www.instagram.com/reel/DAbc123_-x/',
    'https://instagram.com/reels/DAbc123_-x?igsh=abc',
    'https://m.instagram.com/reel/DAbc123_-x/?utm_source=ig_web_copy_link',
    'https://www.instagram.com/someuser/reel/DAbc123_-x/',
    'https://www.instagram.com/tv/DAbc123_-x/',
    'https://www.instagram.com/reel/DAbc123_-x/.',
  ]) {
    assert.deepEqual(parseReelLink(u), want, u);
  }
  assert.equal(parseReelLink('https://www.instagram.com/p/CXyz9876/')?.kind, 'post');
  assert.equal(parseReelLink('https://www.instagram.com/p/CXyz9876/')?.url, 'https://www.instagram.com/p/CXyz9876/');
});

test('splitMessage: a post sent with "Copy link" (carousel, igsh, img_index) plus a note', () => {
  const s = splitMessage('beach day 2\nhttps://www.instagram.com/p/DPost123ab/?img_index=3&igsh=MTZ4b2x5');
  assert.deepEqual(s.links, [
    { source: 'instagram', url: 'https://www.instagram.com/p/DPost123ab/', key: 'instagram:DPost123ab', kind: 'post' },
  ]);
  assert.equal(s.note, 'beach day 2');
});

test('parseReelLink: profiles, stories, other sites and junk are not reels', () => {
  for (const u of [
    'https://www.instagram.com/someuser/',
    'https://www.instagram.com/stories/someuser/123/',
    'https://www.instagram.com/reel/',
    'https://evilinstagram.com/reel/DAbc123/',
    'https://maps.google.com/?q=Wanaka',
    'not a url',
  ]) {
    assert.equal(parseReelLink(u), null, u);
  }
});

test('parseReelLink: YouTube Shorts (TikTok: test/tiktok.test.ts)', () => {
  assert.equal(parseReelLink('https://youtube.com/shorts/dQw4w9WgXcQ?si=x')?.key, 'youtube:dQw4w9WgXcQ');
  assert.equal(parseReelLink('https://youtu.be/dQw4w9WgXcQ')?.url, 'https://www.youtube.com/shorts/dQw4w9WgXcQ');
  assert.equal(parseReelLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.key, 'youtube:dQw4w9WgXcQ');
  assert.equal(parseReelLink('https://www.youtube.com/@channel'), null);
});

test('splitMessage: links out, note kept, duplicates once, other URLs stay in the note', () => {
  const r = splitMessage('Go here day 3!\nhttps://www.instagram.com/reel/AAAAA1/ and https://instagram.com/reels/AAAAA1/\nhttps://maps.app.goo.gl/xyz');
  assert.deepEqual(r.links.map((l) => l.key), ['instagram:AAAAA1']);
  assert.equal(r.note, 'Go here day 3!\nand\nhttps://maps.app.goo.gl/xyz');
  assert.deepEqual(splitMessage('https://www.instagram.com/reel/BBBBB2/'), {
    links: [parseReelLink('https://www.instagram.com/reel/BBBBB2/')!],
    note: null,
  });
  assert.deepEqual(splitMessage('just a note'), { links: [], note: 'just a note' });
});

test('GraphClient: token in header not URL, Graph errors become GraphError', async () => {
  const seen: { url: string; auth: string | null }[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    seen.push({ url, auth: new Headers(init?.headers).get('authorization') });
    if (url.includes('/bad')) {
      return new Response(JSON.stringify({ error: { message: 'Tried accessing nonexisting field (shares)', code: 100 } }), { status: 400 });
    }
    return new Response(JSON.stringify({ id: '1' }), { status: 200 });
  };
  const g = new GraphClient('SECRET', { minIntervalMs: 0, fetchImpl, base: 'https://graph.example/v1' });
  assert.deepEqual(await g.get('me', { fields: 'id' }), { id: '1' });
  assert.equal(seen[0]!.url, 'https://graph.example/v1/me?fields=id');
  assert.equal(seen[0]!.auth, 'Bearer SECRET');
  await assert.rejects(g.get('bad'), (e: unknown) => e instanceof GraphError && e.code === 100 && e.status === 400);
  assert.ok(!seen.some((s) => s.url.includes('SECRET')));
});
