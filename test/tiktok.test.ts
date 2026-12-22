import { fetchPhotoPost, parsePhotoPost, postPage } from '../lib/local/tiktok.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InboxApi } from '../lib/local/channels/instagram.js';
import { pollOnce } from '../lib/local/fetcher.js';
import { type ApiMessage } from '../lib/local/inbox.js';
import { parseReelLink } from '../lib/local/links.js';
import { loadMap } from '../lib/local/map-api.js';
import { memStore } from './helpers/mem-store.js';
import { BASE, slice } from './helpers/map-page.js';

// TikTok has no DM API we can use (docs/tiktok-research.md), so a TikTok reaches the map as a link pasted into the
// Instagram bot chat: TikTok's Share → Copy link, then paste. These tests follow that path from the DM to the card.

const BOT = '17841400000000001';
const T0 = Date.parse('2026-12-16T10:00:00Z');
const msg = (id: string, from: string, message: string): ApiMessage => ({
  id, created_time: new Date(T0).toISOString().replace('.000Z', '+0000'), from: { id: from, username: `user${from}` }, message,
});

test('parseReelLink: every TikTok link form "Copy link" and the browser give', () => {
  const long = { source: 'tiktok', url: 'https://www.tiktok.com/@nz.trips/video/7234567890123456789', key: 'tiktok:7234567890123456789', kind: 'video' };
  assert.deepEqual(parseReelLink('https://www.tiktok.com/@nz.trips/video/7234567890123456789?is_from_webapp=1&sender_device=pc'), long);
  assert.deepEqual(parseReelLink('https://m.tiktok.com/@nz.trips/video/7234567890123456789'), long);
  assert.deepEqual(parseReelLink('https://www.tiktok.com/t/ZT8abc-12/'), {
    source: 'tiktok', url: 'https://www.tiktok.com/t/ZT8abc-12/', key: 'tiktok:short:ZT8abc-12', kind: 'video',
  });
  assert.equal(parseReelLink('https://vm.tiktok.com/ZMabc123/')?.key, 'tiktok:short:ZMabc123');
  assert.equal(parseReelLink('https://vt.tiktok.com/ZSabc123/')?.url, 'https://vt.tiktok.com/ZSabc123/');
  // Photo carousels: a post, like an Instagram /p/ link.
  assert.deepEqual(parseReelLink('https://www.tiktok.com/@nz.trips/photo/7334567890123456789?lang=en'), {
    source: 'tiktok', url: 'https://www.tiktok.com/@nz.trips/photo/7334567890123456789', key: 'tiktok:7334567890123456789', kind: 'post',
  });
  for (const u of ['https://www.tiktok.com/@nz.trips', 'https://www.tiktok.com/', 'https://www.tiktok.com/t/', 'https://www.tiktok.com/@x/video/abc', 'https://nottiktok.com/t/ZT8abc/']) {
    assert.equal(parseReelLink(u), null, u);
  }
});

test('pollOnce → loadMap: a pasted TikTok becomes a reel row with source tiktok, ready for the media step', async () => {
  const store = await memStore();
  await store.addUser('Robin', null, '3');
  const api: InboxApi = {
    me: async () => ({ ids: [BOT], username: 'bot' }),
    conversations: async () => [{ id: 'c1', updated_time: 'v1' }],
    messages: async () => ({ cut: false, list: [
      msg('m2', '3', 'https://www.tiktok.com/@nz.trips/photo/7334567890123456789'),
      msg('m1', '3', 'https://www.tiktok.com/t/ZT8abc12/'),
    ] }),
    send: async () => {},
  };
  const r = await pollOnce(api, store, { now: () => T0, log: () => {} });
  assert.equal(r.reels, 2);
  const video = (await store.getReelByMid('m1'))!;
  assert.deepEqual([video.source, video.kind, video.status, video.permalink], ['tiktok', 'ig_reel', 'processing', 'https://www.tiktok.com/t/ZT8abc12/']);
  assert.equal((await store.getReelByMid('m2'))!.kind, 'ig_post');
  const m: any = await loadMap(store);
  assert.deepEqual(m.reels.map((x: any) => x.source).sort(), ['tiktok', 'tiktok'], 'the map gets the platform');
});

// The page's copy of the link rules and the platform name on the card (artifact/map.html).
function page() {
  const code = BASE + 'const state = {};' +
    slice('// Where a reel was posted', 'function normPin') + '; return { igLink, sourceOf, platformName, reelNoun };';
  return new Function(code)();
}

test('map: TikTok and Shorts links survive normReel, the card names the platform', () => {
  const { igLink, sourceOf, platformName, reelNoun } = page();
  for (const u of [
    'https://www.instagram.com/reel/DAbc123_-x/', 'https://www.instagram.com/p/CXyz9876/',
    'https://www.tiktok.com/@nz.trips/video/7234567890123456789', 'https://www.tiktok.com/@_/video/7234567890123456789',
    'https://www.tiktok.com/@nz.trips/photo/7334567890123456789', 'https://www.tiktok.com/t/ZT8abc-12/',
    'https://vm.tiktok.com/ZMabc123/', 'https://www.youtube.com/shorts/dQw4w9WgXcQ',
  ]) assert.equal(igLink(u), u, u);
  for (const u of ['http://www.tiktok.com/@x/video/1', 'https://www.tiktok.com/@x', 'https://evil.com/@x/video/1', 'javascript:alert(1)', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ']) {
    assert.equal(igLink(u), null, u);
  }
  const tt = { source: sourceOf({ source: 'tiktok', permalink: 'https://vm.tiktok.com/ZMabc123/' }), kind: 'ig_reel' };
  assert.deepEqual([tt.source, platformName(tt), reelNoun(tt)], ['tiktok', 'TikTok', 'video']);
  assert.equal(reelNoun({ source: 'tiktok', kind: 'ig_post' }), 'post');
  // Older rows have no source: the link decides, else Instagram.
  assert.equal(sourceOf({ source: null, permalink: 'https://www.tiktok.com/t/ZT8abc12/' }), 'tiktok');
  assert.equal(sourceOf({ source: null, permalink: 'https://www.instagram.com/reel/DAbc123_-x/' }), 'instagram');
  assert.equal(sourceOf({ source: 'myspace', permalink: null }), 'instagram');
  assert.equal(sourceOf({}), 'instagram', 'notes and rows from an older server have no source and no link');
  assert.deepEqual([platformName({ source: 'instagram' }), reelNoun({ source: 'instagram', kind: 'ig_reel' })], ['Instagram', 'reel']);
});

// ---- photo posts (lib/local/tiktok.ts) ------------------------------------------------------------------

const cdn = (n: string) => `https://p16-common-sign.tiktokcdn-eu.com/${n}.jpeg?x-signature=a%3D`;
const postHtml = (item: unknown) =>
  `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: item } } } })}</script></html>`;
const slide = (...urlList: unknown[]) => ({ imageURL: { urlList } });

test('postPage: photo and video links lead to the /video/ page that lists the slides', () => {
  assert.equal(postPage('https://www.tiktok.com/@a.b/photo/77?_r=1'), 'https://www.tiktok.com/@a.b/video/77');
  assert.equal(postPage('https://www.tiktok.com/@a.b/video/77'), 'https://www.tiktok.com/@a.b/video/77');
  for (const u of ['https://vm.tiktok.com/ZMabc123/', 'https://www.tiktok.com/@a.b', 'https://eviltiktok.com/@a/photo/77', 'nope']) assert.equal(postPage(u), null, u);
});

test('parsePhotoPost: slides in order, title + caption, only TikTok\'s own image servers', () => {
  const post = parsePhotoPost(postHtml({ desc: '📍 Sanur Beach', imagePost: { title: '8 things', images: [slide(cdn('1'), cdn('1b')), slide('http://127.0.0.1/x', cdn('2')), slide('https://evil.com/x.jpeg')] } }));
  assert.deepEqual(post, { caption: '8 things\n📍 Sanur Beach', slides: [[cdn('1'), cdn('1b')], [cdn('2')]] });
  assert.equal(parsePhotoPost(postHtml({ desc: 'a video' })), null);
  assert.equal(parsePhotoPost('<html>a captcha page</html>'), null);
  assert.equal(parsePhotoPost('<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">{broken</script>'), null);
});

test('fetchPhotoPost: follows a short link to the photo post, then reads its /video/ page', async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (u: string) => {
    asked.push(u);
    const r = new Response(postHtml({ desc: 'x', imagePost: { images: [slide(cdn('1'))] } }));
    Object.defineProperty(r, 'url', { value: u.includes('vm.') ? 'https://www.tiktok.com/@a.b/photo/77?_r=1' : u });
    return r;
  }) as typeof fetch;
  try {
    assert.deepEqual(await fetchPhotoPost('https://vm.tiktok.com/ZMabc123/'), { caption: 'x', slides: [[cdn('1')]] });
    assert.deepEqual(asked, ['https://vm.tiktok.com/ZMabc123/', 'https://www.tiktok.com/@a.b/video/77']);
  } finally {
    globalThis.fetch = real;
  }
});
