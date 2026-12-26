import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { gatherReels, QUICK_REELS, readWords } from '../bench/main.js';
import { benchmark, DEFAULT_STAGES, newCalls } from '../bench/plan.js';
import { add, questionsText, reelQuestions, tripQuestions } from '../bench/questions.js';
import { KEYS } from '../bench/reel-keys.js';
import { REEL_TASKS } from '../bench/reel-tasks.js';
import { TRIPS } from '../bench/trips.js';
import { reelsVerdict, tripsVerdict, type SetupFacts } from '../bench/verdict.js';
import { type Note, Watch } from '../bench/watch.js';
import { LlmError, RED_JPEG, type Provider } from '../lib/llm/index.js';
import { ROOT } from '../lib/local/app.js';
import { loadSeeds, SEED_REELS } from '../lib/local/sample-reels.js';
import { chatAnswer, fakeEndpoint, type Reply } from './helpers/fake-llm.js';
import { parisAnswer } from './helpers/paris-model.js';
import { tempDir } from './helpers/tmp.js';

// npm run test-model: how much it asks, what it says about a setup, and that it stays away from the real one.
const media = (caption: string, via = 'yt-dlp', frames = 6) => ({ frames: Array(frames).fill(RED_JPEG), caption, transcript: null, via: via as 'yt-dlp', warnings: [] });

test('words: quick, full, one job, some trips; a typo stops before anything is asked', () => {
  const plan = (...a: string[]) => { const w = readWords(a); return [w.reels, w.trips.map((t) => t.id).join()]; };
  assert.deepEqual(plan(), [3, 'par']);
  assert.deepEqual(plan('full'), [10, 'nz,bike,bak,gen,frd']);
  assert.deepEqual(plan('reels'), [3, '']);
  assert.deepEqual(plan('trips', '--full'), [0, 'nz,bike,bak,gen,frd']);
  assert.deepEqual(plan('only', 'nz,par'), [0, 'nz,par']);
  assert.deepEqual(plan('all')[1], TRIPS.map((t) => t.id).join());
  assert.deepEqual(readWords(['stage', 'days,rework', 'parallel', '4']).stages, ['days', 'rework']);
  for (const bad of [['ful'], ['only', 'atlantis'], ['stage', 'nights'], ['only'], ['parallel', 'x']]) assert.throws(() => readWords(bad), /not a word|no trip|no part|needs/, bad.join(' '));
});

test('words: what is held back only comes with "all", "held" and "against"', () => {
  const plan = (...a: string[]) => { const w = readWords(a); return [w.reels, w.tasks.filter((t) => !t.held).length, w.tasks.filter((t) => t.held).length, w.trips.filter((t) => t.held).length, w.trips.length]; };
  const open = REEL_TASKS.filter((t) => !t.held).length, held = REEL_TASKS.filter((t) => t.held).length, trips = TRIPS.filter((t) => t.held).length, core = TRIPS.filter((t) => t.core).length;
  assert.ok(open >= 8 && held >= 4 && trips >= 2);
  assert.deepEqual(plan(), [3, 0, 0, 0, 1]);
  assert.deepEqual(plan('full'), [10, open, 0, 0, core]);
  assert.deepEqual(plan('held'), [0, 0, held, trips, trips]);
  assert.deepEqual(plan('all'), [10, open, held, trips, TRIPS.length]);
  assert.deepEqual(plan('against', 'main'), [0, open, held, trips, core + trips]);
  assert.deepEqual(plan('against', 'main', 'reels'), [0, open, held, 0, 0]);
  assert.deepEqual(plan('against', 'main', 'only', 'par'), [0, 0, 0, 0, 1]);
  for (const bad of [['runs', '3'], ['against', 'main', 'runs', '0'], ['against']]) assert.throws(() => readWords(bad), /needs|goes with/, bad.join(' '));
});

test('the number of questions said before the start fits what is really asked, and what setup says', async () => {
  const quick = add(reelQuestions(3), await tripQuestions(TRIPS.filter((t) => t.id === 'par'), DEFAULT_STAGES));
  assert.match(readFileSync(join(ROOT, 'scripts/setup.ts'), 'utf8'), new RegExp(`plans a trip: ${questionsText(quick)} questions`));
  const par = TRIPS.filter((t) => t.id === 'par'), range = await tripQuestions(par, DEFAULT_STAGES), asked = async (answer: (p: string) => object) => {
    const calls = newCalls();
    await benchmark(par, DEFAULT_STAGES, { sample: async (p) => ({ text: JSON.stringify(answer(p)) }), backend: null, calls });
    return calls.n;
  };
  assert.equal(await asked(parisAnswer), range.min);
  // Every day comes back with an overlap, so each is asked once more.
  const clash = { items: [{ start_time: '10:00', minutes: 120, title: 'A' }, { start_time: '11:00', minutes: 120, title: 'B' }], travel: [] };
  const most = await asked((p) => (/You plan day/.test(p) ? clash : parisAnswer(p)));
  assert.ok(most > range.min && most <= range.max, `${most} of ${range.min}-${range.max}`);
});

// ---------- The verdict ----------
const facts: SetupFacts = { kind: 'key', sees: true, maxTokens: 4096, timeoutS: 180, maxImages: 4, change: 'npm run setup ai', file: '.env' };
const note = (o: Partial<Note> = {}): Note => ({ job: 'reels', model: 'm', images: 4, seconds: 1, truncated: false, json: true, prompt: '', answer: '', ...o });
const reel = (ok: boolean, o: object = {}) => ({ url: 'u', tests: 'five 📍 places', status: ok ? 'placed' : 'unplaced', found: 0, evidenced: 0, osm: 0, places: [], seconds: 1, calls: 1, images: 4, models: [], note: '', key: { found: 0, missed: ok ? [] : ['Kaikoura'], invented: [], misplaced: [], critical: [], ok }, ...o });
const reels = (notes: Note[], ok = [true, false, false], f: Partial<SetupFacts> = {}, missing = 0) => { const v = reelsVerdict({ rows: ok.map((x) => reel(x)), missing }, notes, { ...facts, ...f }); return { ...v, text: [v.line, ...v.more, ...v.todo].join('\n') }; };

test('verdict: a broken setup is named, with what to change, and the model is not blamed', () => {
  const three = (o: Partial<Note>) => [note(o), note(o), note()];
  const cases: [string, Note[], RegExp, Partial<SetupFacts>?][] = [
    ['key', [note({ code: 'provider_auth', message: 'refused the key (401)' })], /key was refused[\s\S]*npm run setup ai/],
    ['no sign-in', [note({ code: 'provider_auth' })], /claude auth login/, { kind: 'claude' }],
    ['model name', [note({ code: 'provider_config', message: 'not found' })], /model m or its address is not right/],
    ['timeout', [note({ code: 'timeout' }), note({ code: 'timeout' })], /no answer within 180 s, twice[\s\S]*LLM_TIMEOUT_S=600[\s\S]*faster model/],
    ['cut off', three({ truncated: true }), /2 of 3 answers were cut off[\s\S]*LLM_MAX_TOKENS=8192 in \.env/],
    ['cut off, higher', three({ truncated: true }), /LLM_MAX_TOKENS=32768/, { maxTokens: 16384 }],
    ['cut off at our own limit', three({ truncated: true, output: 4096 }), /LLM_MAX_TOKENS=8192/],
    ['cut off by the service', three({ truncated: true, output: 1000 }), /service stops this model at about 1000 tokens, and your setup allows 4096[\s\S]*higher limits, or choose another model/],
    ['empty', three({ code: 'empty_completion' }), /cut off[\s\S]*LLM_MAX_TOKENS/],
    ['cut off on a plan', three({ truncated: true }), /another model/, { kind: 'chatgpt' }],
    ['no JSON', three({ json: false }), /not in the form the map asks for \(JSON\)[\s\S]*another model/],
    ['no images', [note({ images: 0 })], /got no images[\s\S]*reads images/, { sees: false }],
    ['images refused', [note({ code: 'images_unavailable' }), note({ images: 0 })], /got no images/],
    ['nobody there', [note({ code: 'upstream_error', message: 'Could not reach 127.0.0.1' })], /gave no answer[\s\S]*program that runs the model started/, { kind: 'local' }],
  ];
  for (const [name, notes, says, f] of cases) {
    const v = reels(notes, undefined, f);
    assert.equal(v.kind, 'setup', name);
    assert.match(v.text, /^Your setup needs a change\./, name);
    assert.match(v.text, says, name);
    if (name === 'cut off by the service') assert.ok(!/LLM_MAX_TOKENS/.test(v.text), v.text);
    assert.ok(!/makes (many )?mistakes/.test(v.text), `${name}: ${v.text}`);
  }
});

test('verdict: mistakes are the model\'s only when the setup works; what could not be fetched is nobody\'s', () => {
  const ok = [note(), note(), note()];
  assert.match(reels(ok, [true, true, true]).text, /^Works\. 3 of 3 reels right\.$/);
  assert.match(reels(ok, [true, true, false]).text, /^Works, but this model makes mistakes\. 2 of 3 reels right\.\nfive 📍 places: missed Kaikoura$/);
  assert.match(reels(ok).text, /many mistakes\. 1 of 3[\s\S]*another model/);
  // Everything right in the end: a remark, not a broken setup.
  const cut = reels([note({ truncated: true }), note()], [true, true, true]);
  assert.equal(cut.kind, 'works');
  assert.match(cut.text, /1 of 2 answers was cut off[\s\S]*LLM_MAX_TOKENS/);
  assert.match(reels([note({ code: 'too_many_images', images: 4, maxImages: 2 }), note({ images: 2 }), note({ images: 2 })], [true, true, true]).text, /^Works\.[\s\S]*LLM_MAX_IMAGES=2 in \.env/);
  assert.match(reels([note(), note({ code: 'quota_exhausted' })], [true, false]).text, /^Not finished\. The limit or the credit is used up/);
  const none = reels([], []);
  assert.deepEqual([none.kind, /could not be downloaded\. That says nothing about the model/.test(none.line)], ['untested', true]);
  assert.match(reels([note({ code: 'refused', message: 'declined' }), note({ code: 'refused' })]).text, /refused to answer 2 questions/);
  assert.match(reels([]).text, /^Not finished\. The model was asked nothing/);
  assert.match(reels([note()], [true, true], {}, 1).text, /1 sample reel could not be downloaded, so that one is not counted/);

  const rows = (score: number, results: object[], error?: string) => [{ scenario: 'par', title: 'Paris', stages: [{ stage: 'days', score, results, calls: 1, seconds: 1, tokens: 1, notes: [], ...(error ? { error } : {}) }] }] as any;
  const check = (weight: number, score: number, id = 'x') => ({ id, text: 'Full days leave time to eat', weight, score, detail: 'day 2: no lunch' });
  const trips = (r: any, notes = [note({ job: 'trips' })], lookupsFailed = false) => { const v = tripsVerdict(r, notes, facts, { route: false, lookupsFailed }); return [v.line, ...v.more, ...v.todo].join('\n'); };
  assert.equal(trips(rows(1, [check(3, 1)])), 'Works. (Choosing a route is only in "full".)');
  assert.match(trips(rows(0.9, [check(2, 0.5)])), /^Works, with small mistakes[\s\S]*Full days leave time to eat → day 2: no lunch/);
  assert.match(trips(rows(0.4, [check(3, 0)])), /many mistakes in its plans[\s\S]*another model/);
  assert.match(trips(rows(1, [check(1, 0, 'real')]), undefined, true), /^Works\. \([^)]*\)$/, 'no OpenStreetMap: a place that was not found is no mistake');
  // One real mistake with OpenStreetMap away: only that one counts.
  const mixed = [check(3, 0.8), check(3, 0, 'real'), check(2, 0, 'found'), ...Array(5).fill(check(3, 1))];
  assert.match(trips(rows(0.3, mixed), undefined, true), /^Works, with small mistakes/);
  assert.match(trips(rows(0.3, mixed)), /many mistakes/);
  const often = (n: number, o: Partial<Note>) => [...Array(100 - n).fill(note({ job: 'trips' })), ...Array(n).fill(note({ job: 'trips', ...o }))];
  assert.match(trips(rows(0.9, [check(2, 0.5)]), often(2, { code: 'timeout' })), /^Works, with small mistakes[\s\S]*no answer within 180 s, twice/, 'two of a hundred: a remark');
  assert.match(trips(rows(0.9, [check(2, 0.5)]), [...often(2, { code: 'timeout' }), note({ job: 'trips', code: 'timeout', blocked: true })]), /^Your setup needs a change\. The model gave no answer/, 'the rest was not asked');
  assert.match(trips(rows(0.2, [check(3, 0)]), [note({ job: 'trips', code: 'request_too_large' }), note({ job: 'trips' })]), /question was too long for this model[\s\S]*longer questions/);
  for (const code of ['request_too_large', 'refused', 'cancelled', 'quota_exhausted', 'provider_config']) for (const blocked of [false, true]) assert.ok(!/mistakes/.test(trips(rows(0, []), [note({ job: 'trips', code, blocked })])), code);
  assert.match(trips(rows(0, [], 'timeout: x'), [note({ code: 'timeout' }), note({ code: 'timeout' })]), /^Your setup needs a change\. The model gave no answer within 180 s, twice/);
});

test('watching: a refused key stops at the first question, two timeouts end that job only, the bigger model can have its own quota', async () => {
  let code: string | null = 'provider_auth';
  const asked: string[] = [];
  const p = { id: 'openai', label: 'x', name: 'x', models: { quick: 'small', default: 'big' }, chat: async (r: any) => { asked.push(r.tier); if (code && (code !== 'quota_exhausted' || r.tier === 'default')) throw new LlmError(code as any, 'no'); return { text: '{}', model: 'm', truncated: false }; } } as unknown as Provider;
  const ask = async (w: Provider, tier = 'quick') => w.chat({ tier: tier as 'quick', messages: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }] }).then(() => 'ok', (e) => e.code);
  let w = new Watch(), q = w.wrap(p);
  assert.deepEqual([await ask(q), await ask(q), asked.length, w.notes.length, !!w.stopped], ['provider_auth', 'provider_auth', 1, 1, true]);
  code = 'timeout'; w = new Watch(); q = w.wrap(p); asked.length = 0;
  for (let i = 0; i < 5; i++) await ask(q);
  assert.deepEqual([asked.length, w.stopped], [2, null]);
  code = null; w.start('trips');
  assert.equal(await ask(q), 'ok', 'the other job gets its chance');
  code = 'quota_exhausted'; w = new Watch(); q = w.wrap(p);
  assert.deepEqual([await ask(q, 'default'), await ask(q), w.stopped], ['quota_exhausted', 'ok', null]);
});

test('sample reels: one that is gone, or only a cover picture, is replaced by another of the ten; every one has a key', async () => {
  const got = await gatherReels(tempDir('reels-gather-'), 3, async (url) => { if (url === QUICK_REELS[0]) throw new Error('gone'); return url === QUICK_REELS[1] ? media('x', 'cover', 1) : media('x'); }, () => {});
  assert.equal(got.length, 3);
  assert.ok(!got.some((r) => r.url === QUICK_REELS[0] || r.url === QUICK_REELS[1]));
  assert.deepEqual(SEED_REELS.map((r) => r.url).filter((u) => !KEYS[u]), []);
  assert.ok(QUICK_REELS.every((u) => KEYS[u]) && SEED_REELS.length === Object.keys(KEYS).length);
});

test('the app does not use bench/: only npm run test-model and the tests do', () => {
  const files = ['lib', 'scripts', 'artifact/src', 'artifact/tools'].flatMap((d) => readdirSync(join(ROOT, d), { recursive: true }).map((f) => join(d, String(f)))).filter((f) => /\.(ts|js|mjs|cjs)$/.test(f));
  assert.ok(files.length > 100);
  assert.deepEqual(files.filter((f) => /(from|import\()\s*['"][^'"]*\bbench\//.test(readFileSync(join(ROOT, f), 'utf8'))).map((f) => f.replaceAll('\\', '/')), ['scripts/test-model.ts']);
});

// ---------- The real script ----------
const SECRET = 'sk-only-in-the-real-env';
/** The command as a user starts it, with a real setup beside it whose files must stay as they are. */
async function run(words: string[], reply: Reply, o: { env?: string; answers?: string; tryEnv?: string } = {}) {
  const home = tempDir('test-model-home-'), dir = tempDir('test-model-try-'), ep = await fakeEndpoint(reply);
  const names = ['Milford Sound', 'Mount Cook', 'Wanaka', 'Queenstown', 'Kaikoura'], captions = [names.map((n) => `📍 ${n}`).join('\n'), 'temples you must see', 'a secret temple'];
  for (const [i, url] of QUICK_REELS.entries()) await loadSeeds(join(dir, 'seed'), async () => media(captions[i]!), () => {}, [{ url, tests: 't' }]);
  const env = o.env ?? `LLM_PROVIDER=openai\nLLM_BASE_URL=${ep.url}/v1\nLLM_API_KEY=${SECRET}\nLLM_MODEL=my-model\nLLM_VISION=yes\nIG_ACCESS_TOKEN=IGreal\nCLIP2TRIP_DB=${join(home, 'REALDB').replaceAll('\\', '/')}\n`;
  writeFileSync(join(home, '.env'), env);
  if (o.tryEnv) writeFileSync(join(dir, '.env'), o.tryEnv.replace('{url}', ep.url));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(IG_|LLM_|CLIP2TRIP_|GROQ_|TELEGRAM_)/.test(k)));
  const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/test-model.ts', ...words], { cwd: ROOT, env: { ...clean, CLIP2TRIP_HOME: home, CLIP2TRIP_TRY_HOME: dir, YTDLP_PATH: process.execPath } });
  child.stdin.end(o.answers ?? '');
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (b) => (out += b));
  const code = await new Promise((r) => child.on('close', r));
  await ep.close();
  assert.equal(readFileSync(join(home, '.env'), 'utf8'), env, 'the real settings are only read');
  assert.deepEqual(readdirSync(home), ['.env'], 'nothing is written in the real folder');
  const results = existsSync(join(dir, 'results')) ? readdirSync(join(dir, 'results')) : [];
  for (const f of results) assert.ok(!readFileSync(join(dir, 'results', f), 'utf8').includes(SECRET), 'no key in the results');
  assert.ok(!out.includes(SECRET));
  return { out, code, seen: ep.seen, dir, results };
}
const textOf = (s: { body: any }) => { const c = s.body.messages.at(-1).content; return typeof c === 'string' ? c : c.filter((p: any) => p.type === 'text').map((p: any) => p.text).join(''); };
const NZ: Record<string, [number, number]> = { 'Milford Sound': [-44.65, 167.9], 'Mount Cook': [-43.6, 170.14], Wanaka: [-44.69, 169.14], Queenstown: [-45.03, 168.66], Kaikoura: [-42.4, 173.68], Yokokuji: [34.914, 135.653] };
const place = (name: string, country: string, source: string) => ({ place_name: name, search: name, country, lat: NZ[name]?.[0] ?? 35, lng: NZ[name]?.[1] ?? 135.7, category: 'viewpoint', precision: 'exact', source, quote: name });
const good: Reply = (s) => {
  const t = textOf(s);
  const answer = t.includes('Milford Sound') ? { places: ['Milford Sound', 'Mount Cook', 'Wanaka', 'Queenstown', 'Kaikoura'].map((n) => place(n, 'NZ', 'caption')) }
    : t.includes('temples you must see') ? { places: ['Kinkaku-ji', 'Ginkaku-ji', 'Tofuku-ji'].map((n) => place(n, 'JP', 'on_screen')) } : t.includes('a secret temple') ? { places: [place('Yokokuji', 'JP', 'on_screen')] } : parisAnswer(t);
  return { json: chatAnswer(JSON.stringify(answer)) };
};

test('npm run test-model: a good model, end to end; the real setup is only read', { timeout: 90_000 }, async () => {
  const r = await run(['offline'], good, { answers: 'y\n' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /^Testing: .*my-model \(from npm run setup\)\nAbout 10 to 25 questions\. It runs on your own computer, so they cost nothing\.\nStart\? \[y\/N\] y/);
  assert.match(r.out, /\nReads reels {3}Works\. 3 of 3 reels right\.\n/);
  assert.match(r.out, /\nPlans trips {3}Works\. \(Choosing a route is only in "full"\.\)/, r.out);
  assert.match(r.out, /stay on this computer\.\nDetails: .*results.*\.md\n$/);
  assert.equal(r.seen.length, 10);
  assert.deepEqual(r.results.map((f) => f.replace(/^test-[\d-]+-my-model/, '')).sort(), ['-calls.jsonl', '.json', '.md']);
  const again = await run(['replay', join(r.dir, 'results', r.results.find((f) => f.endsWith('.jsonl'))!), 'offline'], good);
  assert.match(again.out, /Replay of [\s\S]*Paris weekend by train/);
  assert.equal(again.seen.length, 0, 'a replay asks nothing');
});

test('npm run test-model against: both versions on the same tasks, in turns; a commit git does not know asks nothing', { timeout: 90_000 }, async () => {
  const [r, none] = await Promise.all([run(['against', 'HEAD', 'runs', '2', 'only', 'par', 'stage', 'days', 'offline', 'yes'], good), run(['against', 'no-such-commit', 'yes'], good)]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 of 4: old, par days: \d+%[\s\S]*4 of 4: /);
  assert.match(r.out, /# Old and new on the same tasks, 2 times each[\s\S]*Can't tell: that takes at least 5 open tasks/);
  assert.deepEqual(r.results.map((f) => f.replace(/^against-[\d-]+-my-model/, '')).sort(), ['-calls.jsonl', '.json', '.md']);
  assert.deepEqual([none.code, none.seen.length], [1, 0]);
  assert.match(none.out, /git knows no commit "no-such-commit"/);
});

test('npm run test-model: no means no; a wrong key costs one question; no model, no JSON', { timeout: 90_000 }, async () => {
  const [no, key, none, talk, sample, noKey] = await Promise.all([
    run([], good),
    run(['offline', 'yes'], () => ({ status: 401, json: { error: { message: 'bad key' } } })),
    run(['yes'], good, { env: '' }),
    run(['offline', 'yes'], () => ({ json: chatAnswer('Sure! Here are some lovely places.') })),
    run(['reels', 'offline', 'yes'], good, { env: '', tryEnv: 'LLM_PROVIDER=openai\nLLM_BASE_URL={url}/v1\nLLM_MODEL=sample-model\nLLM_VISION=yes\n' }),
    run(['yes'], good, { env: 'LLM_PROVIDER=gemini\n' }),
  ]);
  assert.deepEqual([noKey.code, /no API key yet[^\n]*npm run setup ai/.test(noKey.out), /Testing/.test(noKey.out)], [1, true, false], noKey.out);
  assert.deepEqual([no.code, no.seen.length, /Not started/.test(no.out)], [0, 0, true]);
  assert.equal(key.seen.length, 1);
  assert.match(key.out, /Reads reels {3}Your setup needs a change\. The key was refused[\s\S]*→ Enter the key again: npm run setup ai[\s\S]*Plans trips {3}Not tested, for the same reason/);
  assert.deepEqual([none.code, none.seen.length], [1, 0]);
  assert.match(none.out, /No AI model chosen yet/);
  assert.match(talk.out, /Reads reels {3}Your setup needs a change\. All \d answers were not in the form[\s\S]*Plans trips {3}Your setup needs a change\. All \d+ answers/);
  assert.match(sample.out, /sample-model \(from npm run try\)[\s\S]*Works\. 3 of 3/);
});

test('npm run test-model: a model whose name does not tell whether it reads images is shown one first', { timeout: 90_000 }, async () => {
  const colour = (seeing: boolean): Reply => (s, n) => (/What colour/.test(textOf(s)) ? { json: chatAnswer(seeing ? '{"colour": "red"}' : '{"colour": "blue"}') } : /"ok": true/.test(textOf(s)) ? { json: chatAnswer('{"ok": true}') } : good(s, n));
  const tryEnv = 'LLM_PROVIDER=openai\nLLM_BASE_URL={url}/v1\nLLM_MODEL=my-model\nLLM_VISION=', words = ['try', 'reels', 'offline', 'yes'];
  const [other, own, blind] = await Promise.all([
    run([...words, 'model', 'some-model'], colour(true), { env: '', tryEnv: tryEnv + 'no\n' }),
    run(words, colour(true), { env: '', tryEnv: tryEnv + '\n' }),
    run([...words, 'model', 'some-model'], colour(false), { env: '', tryEnv: tryEnv + 'yes\n' }),
  ]);
  const images = (r: typeof own) => r.seen.filter((s) => !/What colour/.test(textOf(s)) && JSON.stringify(s.body).includes('image_url')).length;
  assert.match(other.out, /Reads reels {3}Works\. 3 of 3 reels right\./);
  assert.ok(images(other) >= 3, 'another model gets the pictures');
  // With the settings as they are the map sends no pictures, so the test doesn't either, and says which setting to change.
  assert.equal(images(own), 0);
  assert.match(own.out, /settings don't say that it reads them[\s\S]*LLM_VISION=yes in the \.env in Clip2Trip-test/);
  assert.equal(images(blind), 0);
  assert.match(blind.out, /got no images[\s\S]*reads images/);
});

test('npm run test-model: the bigger model has no quota or does not exist: trips says that, not that the model makes mistakes', { timeout: 90_000 }, async () => {
  const two = (url: string) => `LLM_PROVIDER=openai\nLLM_BASE_URL=${url}/v1\nLLM_API_KEY=k\nLLM_MODEL=big\nLLM_MODEL_QUICK=small\nLLM_VISION=yes\n`;
  const only = (big: object): Reply => (s, n) => (s.body.model === 'big' ? big : /temples you must see/.test(textOf(s)) ? { json: chatAnswer('{"places": []}') } : (good as any)(s, n));
  const [quota, gone] = await Promise.all([
    run(['offline', 'yes', 'try'], only({ status: 402, json: { error: { message: 'no credit' } } }), { env: '', tryEnv: two('{url}') }),
    run(['offline', 'yes', 'try'], only({ status: 404, json: { error: { message: 'no such model' } } }), { env: '', tryEnv: two('{url}') }),
  ]);
  assert.match(quota.out, /Plans trips {3}Not finished\. The limit or the credit is used up/, quota.out);
  assert.match(gone.out, /Plans trips {3}Your setup needs a change\. The model big or its address is not right/, gone.out);
  for (const r of [quota, gone]) {
    assert.equal(r.seen.filter((s) => s.body.model === 'big').length, 1, 'asked once, on a reel');
    assert.ok(!/mistakes/.test(r.out.slice(r.out.indexOf('Plans trips'))), r.out);
  }
});

test('npm run try compare and npm run try plan name the new command and do nothing else', async () => {
  for (const word of ['compare', 'plan']) {
    const dir = join(tempDir('try-old-'), 'not-made');
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/try.ts', word], { cwd: ROOT, env: { ...process.env, CLIP2TRIP_TRY_HOME: dir } });
    let out = '';
    child.stdout.on('data', (b) => (out += b));
    await new Promise((r) => child.on('close', r));
    assert.match(out, new RegExp(`^"npm run try ${word}" is now "npm run test-model"[^\\n]*\\n$`));
    assert.ok(!existsSync(dir));
  }
});
