import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { compare, compareTable, sheets } from '../bench/reels.js';
import { createProvider, readLlmConfig, RED_JPEG } from '../lib/llm/index.js';
import { memStore } from './helpers/mem-store.js';
import { fillStore, loadSeeds, SEED_REELS } from '../lib/local/sample-reels.js';
import { chatAnswer, fakeEndpoint } from './helpers/fake-llm.js';
import { tempDir } from './helpers/tmp.js';

const media = (caption: string | null, n = 6) => async () => ({ frames: Array(n).fill(RED_JPEG), caption, transcript: null, via: 'yt-dlp' as const, warnings: [] });
const tmp = () => tempDir('reels-try-');
const place = (o: object) => ({ place_name: 'Roys Peak', search: 'Roys Peak', country: 'NZ', lat: -44.69, lng: 169.05, category: 'hike', precision: 'exact', source: 'caption', quote: 'Roys Peak', ...o });
const osm = (name: string) => [{ name, names: [name], display: name, lat: -44.694, lng: 169.045, type: 'natural/peak', cc: 'nz', src: 'nominatim' as const }];

test('seeds are downloaded once, a failed one is skipped, and reset puts every reel back', async () => {
  const dir = tmp();
  let calls = 0;
  const get = async (url: string) => {
    calls++;
    if (url.endsWith('bad')) throw new Error('gone');
    return media('📍 Roys Peak')();
  };
  const list = [{ url: 'https://x.test/a', tests: 'a' }, { url: 'https://x.test/bad', tests: 'b' }];
  const first = await loadSeeds(dir, get, () => {}, list);
  assert.equal(first.length, 1);
  await loadSeeds(dir, get, () => {}, list);
  assert.equal(calls, 3, 'only the failed one is tried again');

  const s = await memStore();
  assert.equal(await fillStore(s, first), 1);
  assert.equal(await fillStore(s, first), 0, 'a second start adds nothing');
  await s.execute(`update reels set status = 'placed'`);
  assert.equal(await fillStore(s, first, true), 1);
  const [r] = await s.execute(`select status, caption, (select count(*)::int from reel_frames) as n from reels`);
  assert.deepEqual([r!.status, r!.caption, r!.n], ['new', '📍 Roys Peak', 6]);
});

test('contact sheets: as many as the model takes, all frames on them', async () => {
  const grids: [number, number][] = [[2, 2], [3, 2], [3, 3], [4, 3], [4, 4]];
  const frames = Array.from({ length: 10 }, (_, idx) => ({ idx, b64: RED_JPEG }));
  const out = await sheets(frames, 4, grids);
  assert.equal(out.length, 3);
  assert.ok(out.every((b) => b[0] === 0xff && b[1] === 0xd8));
  assert.equal((await sheets(frames, 0, grids)).length, 0);
});

test('compare: the page\'s own prompt and checks decide; bigger model only without evidence; stops at the daily quota', async () => {
  const reel = (caption: string) => ({ url: `https://x.test/${caption}`, tests: 't', caption, transcript: null, frames: Array(5).fill(RED_JPEG), via: 'yt-dlp' });
  const ep = await fakeEndpoint((q) => {
    const parts = q.body.messages.at(-1).content;
    const text = typeof parts === 'string' ? parts : parts.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('');
    if (text.includes('Quota reel')) return { status: 402, json: { error: { message: 'insufficient credits' } } };
    if (text.includes('Hike Roys Peak')) return { json: chatAnswer(JSON.stringify({ places: [place({})] }), 'stop', q.body.model) };
    return { json: chatAnswer(JSON.stringify({ places: [place({ source: 'caption', quote: 'invented words' })] }), 'stop', q.body.model) };
  });
  const provider = createProvider(readLlmConfig({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url + '/v1', LLM_MODEL: 'big', LLM_MODEL_QUICK: 'small', LLM_API_KEY: 'k', LLM_VISION: 'yes' } as any))!;
  const { rows, stopped } = await compare([reel('Hike Roys Peak'), reel('So pretty'), reel('Quota reel'), reel('Never read')], provider, { geocode: async () => osm('Roys Peak') }).finally(() => ep.close());
  assert.equal(rows.length, 3, 'nothing after the quota is gone');
  assert.match(stopped!, /quota_exhausted/);
  assert.deepEqual([rows[0]!.status, rows[0]!.found, rows[0]!.evidenced, rows[0]!.osm, rows[0]!.models], ['placed', 1, 1, 1, ['small']]);
  assert.deepEqual([rows[1]!.status, rows[1]!.evidenced, rows[1]!.models], ['unplaced', 0, ['small', 'big']]);
  assert.match(rows[1]!.note, /Only recognised from the images/);
  assert.equal(rows[2]!.status, 'failed');
  assert.ok(ep.seen[0]!.body.messages[0].content.some((p: any) => p.type === 'image_url'), 'contact sheets were sent');
  const t = compareTable(rows, 'Fake');
  assert.match(t, /1 of 3 reels placed, 1 failed/);
  assert.ok(!t.includes('Bearer'));
});

test('compare: an answer that is no JSON is asked for once more, as Process does; twice is a failure', async () => {
  let n = 0, broken = 1;
  const p = { id: 'openai', name: 'x', models: { quick: 'm', default: 'm' }, capabilities: async () => ({ vision: false, maxImages: 0 }), chat: async () => ({ text: n++ < broken ? '{"places": [{"lng": 176.1拍}]}' : JSON.stringify({ places: [place({})] }), model: 'm', truncated: false }) } as any;
  const one = async () => (await compare([{ url: 'https://x.test/1', tests: 't', caption: 'Hike Roys Peak', transcript: null, frames: [], via: 'text' }], p, { geocode: async () => osm('Roys Peak') })).rows[0]!;
  const r = await one();
  assert.deepEqual([r.status, r.calls, /no JSON/.test(r.note)], ['placed', 2, true]);
  n = 0; broken = 9;
  const bad = await one();
  assert.deepEqual([bad.status, bad.calls], ['failed', 2]);
});

test('a model that takes fewer images, or smaller requests, gets fewer sheets instead of none', async () => {
  const counts: number[] = [];
  let limit = (n: number): object | null => (n > 3 ? { status: 400, json: { error: { message: 'Too many images provided.  This model supports up to 3 images' } } } : null);
  const ep = await fakeEndpoint((s) => {
    const n = s.body.messages[0].content.filter((p: any) => p.type === 'image_url').length;
    counts.push(n);
    return (limit(n) as any) ?? { json: chatAnswer(JSON.stringify({ places: [place({ source: 'on_screen' })] })) };
  });
  const reel = (i: number) => ({ url: `https://x/reel/${i}/`, tests: '', caption: 'look', transcript: null, frames: Array(20).fill(RED_JPEG), via: 'yt-dlp' });
  const run = async () => {
    counts.length = 0;
    const p = createProvider(readLlmConfig({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_MODEL: 'm', LLM_VISION: 'yes' }))!;
    return (await compare([reel(1), reel(2)], p, { geocode: async () => osm('Roys Peak') })).rows;
  };
  const a = await run();
  assert.deepEqual(counts, [4, 3, 3], 'the count is remembered for the next reel');
  assert.deepEqual(a.map((r) => [r.status, r.images, r.places[0]?.evidence]), [['placed', 3, 'on_screen'], ['placed', 3, 'on_screen']], 'frames still count as evidence');
  const tooLarge = { status: 413, json: { error: { message: 'Request too large: Limit 7000, Requested 7292' } } };
  limit = (n) => (n > 2 ? tooLarge : null);
  const b = await run();
  assert.equal(b[0]!.images, 2);
  assert.deepEqual(counts.slice(-1), [2]);
  limit = (n) => (n > 0 ? tooLarge : null);
  assert.equal((await run())[0]!.images, 0, 'not even one fits: text only');
  await ep.close();
});

test('an answer cut off at the length limit: the missing places are asked for', async () => {
  const names = ['Alpha Falls', 'Bravo Beach', 'Charlie Cafe', 'Delta Dunes', 'Echo Estuary'];
  const p5 = (n: string, o = {}) => place({ place_name: n, search: n, quote: n, ...o });
  const reel = { url: 'https://x/reel/9/', tests: '', caption: names.join(', '), transcript: null, frames: [], via: 'yt-dlp' };
  const run = async (answers: object[]) => {
    const prompts: string[] = [];
    const ep = await fakeEndpoint((s) => { prompts.push(s.body.messages[0].content.at(-1).text); return (answers[prompts.length - 1] as any) ?? { status: 500, json: {} }; });
    const p = createProvider(readLlmConfig({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_MODEL: 'm', LLM_VISION: 'no' }))!;
    const row = (await compare([reel], p, { geocode: async (q) => osm(q) })).rows[0]!;
    await ep.close();
    return { row, prompts, got: row.places.map((x) => x.name) };
  };
  const list = (...p: object[]) => JSON.stringify({ places: p });
  // Closed by the server, the last place half written (no quote): dropped and asked for again.
  const a = await run([
    { json: chatAnswer(list(p5(names[0]!), p5(names[1]!), { place_name: names[2] }), 'length') },
    { json: chatAnswer(list(p5(names[1]!), p5(names[2]!), p5(names[3]!), p5(names[4]!))) },
  ]);
  assert.deepEqual(a.got, names, 'all five, no double');
  assert.match(a.prompts[1]!, /ran out of room after these places: \["Alpha Falls","Bravo Beach"\]/);
  assert.equal(a.row.note, '');
  // Broken JSON: the whole places in it count.
  const b = await run([
    { json: chatAnswer(list(p5(names[0]!), p5(names[1]!)).slice(0, -2) + ', {"place_name": "Char', 'length') },
    { json: chatAnswer(list(p5(names[2]!))) },
  ]);
  assert.deepEqual(b.got, names.slice(0, 3));
  // The next question fails: what was read is kept, and the gap is reported.
  const c = await run([{ json: chatAnswer(list(p5(names[0]!), p5(names[1]!)), 'length') }]);
  assert.deepEqual(c.got, names.slice(0, 2));
  assert.match(c.row.note, /places may be missing/);
  // A model that keeps repeating itself is not asked for ever.
  const same = { json: chatAnswer(list(p5(names[0]!), p5(names[1]!)), 'length') };
  assert.equal((await run([same, same, same, same, same])).prompts.length, 2);
});

/** The real script with its own home folder, and decoys of a real setup around it that it must not use. */
function startTry(home: string, words: string[], env: object, signal: AbortSignal, answers?: string[]) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/try.ts', ...words, 'noopen'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    signal, // a test that times out stops it too: it holds the database in the temp folder
    env: { ...process.env, CLIP2TRIP_TRY_HOME: home, CLIP2TRIP_TRY_PORT: '8797', IG_ACCESS_TOKEN: 'IGdecoytoken', LLM_PROVIDER: 'openai', LLM_API_KEY: 'sk-decoy', CLIP2TRIP_DB: join(home, 'REAL'), GROQ_API_KEY: 'gsk_decoy', YTDLP_PATH: process.execPath /* only asked for its --version; CI has no yt-dlp */, CLIP2TRIP_HOME: join(home, 'REALHOME'), ...env },
  });
  child.on('error', () => {}); // stopped by the signal
  child.stdin.end((answers ?? []).map((a) => a + '\n').join(''));
  let out = '';
  child.stdout.on('data', (b) => (out += b));
  child.stderr.on('data', (b) => (out += b));
  const done = new Promise<number | null>((r) => child.on('close', r));
  const ready = async () => { for (let i = 0; i < 300 && !/Stop with Ctrl/.test(out) && child.exitCode === null; i++) await new Promise((r) => setTimeout(r, 200)); };
  return { child, done, ready, text: () => out };
}

test('npm run try: own folder and settings, nothing of the real setup, starts without a key', { timeout: 90_000 }, async (t) => {
  const home = tmp();
  await loadSeeds(join(home, 'seed'), media('📍 Roys Peak', 1), () => {});
  const start = (env: object) => startTry(home, ['nokey'], env, t.signal);
  const p = start({});
  try {
    await p.ready();
    assert.match(p.text(), /Clip2Trip map: http:\/\/127\.0\.0\.1:8797/);
    assert.match(p.text(), /No AI model chosen yet[\s\S]*The AI model needs an API key[^\n]*npm run try provider/);
    assert.ok(!/Gemini|npm run setup ai|Other models: npm run setup/.test(p.text()), 'no favourite, and not the real setup');
    const html = await (await fetch('http://127.0.0.1:8797/')).text();
    const token = html.match(/"token":\s*"([^"]+)"/)![1]!;
    const tool = async (name: string) => (await fetch('http://127.0.0.1:8797/api/tool', { method: 'POST', headers: { 'content-type': 'application/json', 'x-clip2trip-token': token, origin: 'http://127.0.0.1:8797' }, body: JSON.stringify({ tool: name, args: {} }) })).text();
    const info = await tool('server_info');
    assert.match(info, /bot_login[^a-z]*false/, 'no Instagram login');
    assert.ok(!/decoy/.test(info + html + p.text()), 'no real key or token anywhere');
    const pull = await tool('pull');
    assert.match(pull, /no Instagram account, on purpose/, 'Update has no account to read');
    assert.ok(!existsSync(join(home, 'REAL')) && !existsSync(join(home, 'REALHOME')), 'the real folders are not used');
    assert.ok(readdirSync(join(home, 'data')).includes('pglite'));
  } finally {
    p.child.kill();
    await p.done;
  }
  // A token pasted into the test folder is refused.
  writeFileSync(join(home, '.env'), 'IG_ACCESS_TOKEN=IGx\n');
  const q = start({});
  assert.equal(await q.done, 1);
  assert.match(q.text(), /Remove IG_ACCESS_TOKEN/);
  assert.equal(readFileSync(join(home, '.env'), 'utf8'), 'IG_ACCESS_TOKEN=IGx\n');
});

test('npm run try provider: every model but a Claude plan, no favourite on Enter, any model name, saved in the test folder', { timeout: 90_000 }, async (t) => {
  const home = tmp();
  await loadSeeds(join(home, 'seed'), media('📍 Roys Peak', 1), () => {});
  const ep = await fakeEndpoint((s) => (s.path.endsWith('/models') ? { json: { data: [{ id: 'first-vision' }, { id: 'my-model' }] } } : { json: chatAnswer('{"colour":"red"}') }));
  // Enter = no choice; 5 = another service; its address, no key (it is on this computer), the model.
  const p = startTry(home, ['provider'], {}, t.signal, ['', '5', ep.url + '/v1', '', 'my-model']);
  try {
    await p.ready();
    const list = p.text().split('\n').filter((l) => /^ +\d\. /.test(l));
    assert.deepEqual(list.map((l) => l.trim().slice(0, 2)), ['1.', '2.', '3.', '4.', '5.'], p.text());
    for (const [i, w] of ['Gemini', 'ChatGPT', 'Ollama', 'Anthropic API key', 'OpenRouter'].entries()) assert.ok(list[i]!.includes(w), w);
    assert.match(p.text(), /A Claude plan is not in this list: it only works in a map of your own/);
    assert.match(p.text(), /Choose 1-5: \n[\s\S]*Type a number from 1 to 5\./);
    assert.match(p.text(), /AI: .*my-model, reads frames/);
    const env = readFileSync(join(home, '.env'), 'utf8');
    assert.match(env, /LLM_PROVIDER=.*openai[\s\S]*my-model/);
    assert.ok(ep.seen.some((s) => s.body?.model === 'my-model'), 'tested with the image');
  } finally {
    p.child.kill();
    await p.done;
    await ep.close();
  }
  // Nobody there to answer: it stops asking and the map opens without a model.
  const home2 = tmp();
  await loadSeeds(join(home2, 'seed'), media('📍 Roys Peak', 1), () => {});
  const q = startTry(home2, ['provider'], {}, t.signal);
  try {
    await q.ready();
    assert.match(q.text(), /no AI model chosen; run npm run try provider again[\s\S]*No AI model chosen yet[\s\S]*Stop with Ctrl/);
    assert.ok(!existsSync(join(home2, '.env')) || !/LLM_/.test(readFileSync(join(home2, '.env'), 'utf8')), 'nothing saved');
  } finally {
    q.child.kill();
    await q.done;
  }
});

test('the seed list has no doubles', () => {
  assert.equal(new Set(SEED_REELS.map((r) => r.url)).size, SEED_REELS.length);
});
