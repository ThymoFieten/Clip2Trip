import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LogRing } from '../lib/local/diag.js';
import { Store } from '../lib/local/store.js';
import { createClip2Trip, type Clip2Trip } from '../lib/local/tools.js';
import { createProvider, readLlmConfig, RED_JPEG } from '../lib/llm/index.js';
import { nearby, phoneAddresses } from '../lib/web/phone.js';
import { startWebServer, type WebServer } from '../lib/web/server.js';
import { chatAnswer, fakeEndpoint } from './helpers/fake-llm.js';
import { docStore } from '../lib/web/docs.js';
import { BASE, loadPage, seededPage, slice } from './helpers/map-page.js';
import { memStore } from './helpers/mem-store.js';
import { saveDay, saveTrip } from './helpers/plan-fixture.js';

// Standalone mode (npm start): the real web server (lib/web/server.ts) with the real Clip2Trip tools on a scratch
// database, a fake OpenAI-compatible model, and the browser runtime (artifact/runtime/standalone.js) run in Node.
// The last tests run the page's own reel reading (askClaude → validateAnswer → applyResult) through it and check the
// result is the same as with Claude in claude.ai.
const runtimeSrc = readFileSync(new URL('../artifact/runtime/standalone.js', import.meta.url), 'utf8');
const createStandalone = new Function(runtimeSrc + '; return createStandalone;')() as (cfg: any, f?: typeof fetch) => any;
const KEY = 'sk-test-abcdefghijklmnopqrstuvwxyz';

let tmp: string, bot: Clip2Trip, web: WebServer, ep: Awaited<ReturnType<typeof fakeEndpoint>>;
let answer: (s: any) => { status?: number; json?: unknown; delayMs?: number; headers?: Record<string, string> } = () => ({ json: chatAnswer('{}') });
const base = () => web.url.replace(/\/$/, '');
const rt = (o: object = {}) => createStandalone({ base: base(), token: web.token, ai: web.ai, pollMs: 0, ...o });

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'clip2trip-standalone-'));
  process.env.CLIP2TRIP_DB = join(tmp, 'pglite');
  process.env.CLIP2TRIP_MAP_CACHE = join(tmp, 'map-cache');
  const s = await Store.open(process.env.CLIP2TRIP_DB);
  await s.execute(`insert into reels (mid, kind, status, caption) values ('m1', 'ig_reel', 'new', 'Best hike 📍 Roys Peak Track')`);
  await s.close();
  ep = await fakeEndpoint((s) => answer(s));
  const provider = createProvider(readLlmConfig({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_API_KEY: KEY, LLM_MODEL: 'fake-vision', LLM_VISION: 'yes', LLM_MAX_IMAGES: '3' }));
  bot = createClip2Trip({ version: 'test', logRing: new LogRing(), runtime: 'test' });
  web = await startWebServer({ server: bot.server, shared: bot.shared, provider, port: 0, log: () => {} });
});
after(async () => {
  try {
    await web?.close();
    await bot?.shutdown();
    await ep?.close();
  } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); }
});

/** A raw request, to set headers fetch would not let us set (Host). */
function raw(path: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((ok, bad) => {
    const u = new URL(path, web.url);
    const r = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: o.method ?? 'GET', headers: o.headers }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => ok({ status: res.statusCode!, body: b }));
    });
    r.on('error', bad);
    r.end(o.body);
  });
}

test('the page: the map with the runtime in front, a fresh token, the model named but never its key', async () => {
  const r = await raw('/');
  assert.equal(r.status, 200);
  assert.ok(r.body.includes('function createStandalone') && r.body.includes('<title>Clip2Trip</title>'));
  assert.ok(r.body.indexOf('createStandalone') < r.body.indexOf('<title>Clip2Trip'), 'the runtime runs before the page script');
  assert.ok(r.body.includes(web.token));
  assert.ok(!r.body.includes(KEY), 'the key never reaches the page');
  assert.equal(web.ai!.label, 'OpenAI-compatible · fake-vision');
  assert.deepEqual(web.ai!.caps, { vision: true, maxImages: 3, maxImageBytes: 3_500_000, tools: false });
});

test('only this computer, only this page: Host, Origin, token and JSON are checked', async () => {
  const t = { 'x-clip2trip-token': web.token };
  assert.equal((await raw('/api/info', { headers: t })).status, 200);
  assert.equal((await raw('/api/info')).status, 403, 'no token');
  assert.equal((await raw('/api/info', { headers: { 'x-clip2trip-token': web.token.slice(1) } })).status, 403, 'wrong token');
  assert.equal((await raw('/api/info', { headers: { ...t, host: `evil.test:${new URL(web.url).port}` } })).status, 421, 'DNS rebinding');
  assert.equal((await raw('/', { headers: { host: 'evil.test' } })).status, 421, 'not even the page');
  assert.equal((await raw('/api/info', { headers: { ...t, origin: 'https://evil.test' } })).status, 403, 'another website');
  const body = JSON.stringify({ tool: 'load_map', args: {} });
  assert.equal((await raw('/api/tool', { method: 'POST', headers: { ...t, 'content-type': 'text/plain' }, body })).status, 415, 'a "simple" request');
  const info = JSON.parse((await raw('/api/info', { headers: t })).body);
  assert.ok(!JSON.stringify(info).includes(KEY));
});

test('phones: shut until switched on, then only with the key, only the map\'s tools, and shut again for good', async () => {
  const net: { kind: 'wifi'; address: string }[] = [{ kind: 'wifi', address: '127.0.0.1' }];
  const logs: string[] = [];
  const start = () => startWebServer({ server: createClip2Trip({ version: 'test', logRing: new LogRing(), runtime: 'test' }).server, shared: bot.shared, provider: null, port: 0, log: (l) => logs.push(l),
    phone: { port: 0, bind: '127.0.0.1', addresses: async () => net } });
  let home = await start();
  const ask = (url: string, o: RequestInit = {}) => fetch(new URL(url), { ...o, headers: { 'content-type': 'application/json', ...o.headers } });
  const turn = async (on: boolean) => (await ask(home.url + 'api/phone', { method: 'POST', headers: { 'x-clip2trip-token': home.token }, body: JSON.stringify({ on }) })).json();
  try {
    assert.deepEqual(await home.phone(), { on: false, links: [] });
    assert.equal((await ask(home.url + 'api/phone', { method: 'POST', body: '{"on":true}' })).status, 403, 'needs the page token');
    const { links } = await turn(true);
    const [door, key] = links[0].url.split('#k=');
    assert.ok(links[0].qr.size > 20 && links[0].qr.path.startsWith('M'));

    const stranger = await (await ask(door)).text();
    assert.ok(stranger.includes('/pair') && !stranger.includes('__CLIP2TRIP__') && !stranger.includes(home.token) && !stranger.includes(key));
    assert.equal((await ask(door + 'api/info', { headers: { 'x-clip2trip-token': home.token } })).status, 403, 'the computer\'s token is no use here');
    assert.equal((await ask(door + 'pair', { method: 'POST', body: JSON.stringify({ key: key.slice(1) + 'x' }) })).status, 403);
    const pair = await ask(door + 'pair', { method: 'POST', body: JSON.stringify({ key }) });
    const cookie = pair.headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly; SameSite=Lax/);
    const token = /"token":"([^"]+)"/.exec(await (await ask(door, { headers: { cookie } })).text())![1]!;
    const phone = { cookie, 'x-clip2trip-token': token };
    const tool = (name: string, headers: Record<string, string> = phone) => ask(door + 'api/tool', { method: 'POST', headers, body: JSON.stringify({ tool: name, args: {} }) });
    assert.equal((await tool('load_map')).status, 200);
    assert.equal((await tool('execute_sql')).status, 403, 'raw SQL never');
    assert.equal((await tool('load_map', { 'x-clip2trip-token': token })).status, 403, 'no cookie');
    assert.equal((await tool('load_map', { ...phone, origin: 'http://evil.test' })).status, 403);
    assert.equal((await ask(door + 'api/phone', { headers: phone })).status, 404, 'a phone cannot read the key or let others in');
    assert.equal((await raw(door, { headers: { host: 'evil.test' } })).status, 421, 'DNS rebinding');
    assert.equal((await ask(home.url + 'api/info', { headers: phone })).status, 403, 'nor use the computer\'s own address');

    await home.close(); // npm start again: the same phone, the same open tab
    home = await start();
    const again = (await home.phone()).links[0]!.url;
    assert.equal(again.split('#k=')[1], key);
    assert.equal((await ask(again.split('#')[0] + 'api/info', { headers: { ...phone, cookie: cookie.replace(/phone_\d+/, 'phone_' + new URL(again).port) } })).status, 200);

    await turn(false);
    await assert.rejects(ask(again.split('#')[0]!));
    assert.notEqual((await turn(true)).links[0].url.split('#k=')[1], key, 'phones have to scan again');
    await turn(false);
    assert.ok(!logs.join().includes(key), 'the key is never logged');
  } finally { await home.close(); }
});

test('phones: the addresses offered, and who may connect', async () => {
  const ip = (address: string, internal = false) => [{ family: 'IPv4', address, internal }] as any;
  const nets = { Loopback: ip('127.0.0.1', true), 'vEthernet (WSL)': ip('172.20.0.1'), Tailscale: ip('100.101.102.103'), Ethernet: ip('10.0.0.4'), 'Wi-Fi': ip('192.168.1.5'), Public: ip('131.155.1.1'), Dead: ip('169.254.3.3') };
  assert.deepEqual((await phoneAddresses(nets, '192.168.1.5')).map((a) => a.kind + ' ' + a.address), ['wifi 192.168.1.5', 'wifi 10.0.0.4', 'tailscale 100.101.102.103']);
  assert.deepEqual(['127.0.0.1', '::ffff:192.168.1.9', '100.64.0.1', '100.128.0.1', '8.8.8.8', '172.32.0.1', undefined].map(nearby), [true, true, true, false, false, false, false]);
});

test('mcp: the same tools as host:clip2trip, answered the same way', async () => {
  const r = rt();
  const res = await r.mcp.callTool('host:clip2trip', 'load_map', {});
  const map = JSON.parse(res.content[0].text);
  assert.equal(map.reels.length, 1);
  assert.equal(map.reels[0].caption, 'Best hike 📍 Roys Peak Track');
  await assert.rejects(r.mcp.callTool('host:clip2trip', 'no_such_tool', {}), (e: any) => e.code === 'tool_error');
  await assert.rejects(r.mcp.callTool('host:clip2trip', 'save_changes', { changes: [{ type: 'nonsense' }] }), (e: any) => e.code === 'tool_error', 'zod still checks every change');
  const info = JSON.parse((await r.mcp.callTool('host:clip2trip', 'server_info', {})).content[0].text);
  assert.equal(info.runtime, 'test');
  assert.equal(info.ai.provider, 'claude', 'server_info describes .env (this test passes the provider directly)');
});

test('db: documents survive in the local store, collections list them, a second tab sees them', async () => {
  const a = rt(), b = rt();
  await a.db.doc('trips/t1').set({ id: 't1', name: 'NZ' });
  await a.db.doc('trips/t1/days/d1').set({ day_no: 1 });
  await a.db.doc('trips/t1').update({ name: 'New Zealand' });
  const trips = await b.db.collection('trips').get();
  assert.deepEqual(trips.docs.map((d: any) => d.data()), [{ id: 't1', name: 'New Zealand' }], 'only direct children');
  assert.equal((await b.db.collection('trips/t1/days').get()).size, 1);
  await assert.rejects(b.db.doc('trips/none').update({ x: 1 }), (e: any) => e.code === 'invalid_argument');
  // Live: a listener in one tab hears the other tab's write on its next poll.
  const c = rt({ pollMs: 30 });
  const seen: number[] = [];
  const stop = c.db.collection('trips').onSnapshot((snap: any) => seen.push(snap.size));
  await new Promise((r) => setTimeout(r, 80));
  await a.db.doc('trips/t2').set({ id: 't2' });
  for (let i = 0; i < 50 && seen.at(-1) !== 2; i++) await new Promise((r) => setTimeout(r, 20));
  stop();
  assert.deepEqual([seen[0], seen.at(-1)], [1, 2]);
  await a.db.doc('trips/t2').delete();
  assert.equal((await rt().db.collection('trips').get()).size, 1);
});

test('db: an idle poll opens nothing; a change by another process is still seen', async () => {
  const client = rt({ pollMs: 20 });
  await client.db.doc('trips/t9').set({ id: 't9' });
  await client.db.collection('trips').get();
  await bot.shared.release();
  await client.db.collection('trips').get(); // after the close that followed the write: one fresh look
  await bot.shared.release();
  const lock = process.env.CLIP2TRIP_DB + '.lock';
  let opened = 0;
  const watch = setInterval(() => existsSync(lock) && opened++, 1);
  await new Promise((r) => setTimeout(r, 400));
  clearInterval(watch);
  assert.equal(opened, 0);
  const other = await Store.open(process.env.CLIP2TRIP_DB!);
  await other.execute(`update kv set v = '{"id":"t9","name":"X"}' where k = 'doc:trips/t9'; update kv set v = (v::int + 1)::text where k = 'doc_rev'`);
  await other.close();
  assert.equal((await client.db.doc('trips/t9').get()).data().name, 'X');
  await client.db.doc('trips/t9').delete();
});

test('db: writes at the same moment each get their own number; a write made from an old copy is refused', async () => {
  const store = docStore((fn, o) => bot.shared.use(fn, o), () => bot.shared.stamp());
  const before = (await store.read()).rev;
  const revs = await Promise.all([1, 2, 3].map((n) => store.write({ ops: [{ path: 'trips/t8', data: { n } }] })));
  assert.deepEqual(revs.map((r) => r.rev - before), [1, 2, 3]);
  assert.deepEqual(await store.write({ ops: [{ path: 'trips/t8', was: { n: 1 }, data: { n: 9 } }, { path: 'trips/t7', data: {} }] }), { rev: before + 3, conflict: 'trips/t8' });
  assert.deepEqual((await store.read()).docs!['trips/t8'], { n: 3 });
  assert.equal((await store.read()).docs!['trips/t7'], undefined, 'nothing of a refused write is saved');
  await store.write({ ops: [{ path: 'trips/t8', data: null }] });
});

test('a plan edited on the computer and on a phone at once: both edits stay', async () => {
  const store = await memStore();
  await store.addUser('Sam', 'sam', '1');
  const trip = (await saveTrip(store, { name: 'NZ', countries: ['NZ'], members: ['Sam'], start_date: '2026-11-01', end_date: '2026-11-03' })).id as string;
  await saveDay(store, { trip_id: trip, day_no: 1, items: [{ start_time: '14:00', minutes: 60, title: 'Walk' }] });
  const pc = await seededPage(store, trip), phone = loadPage(store, trip);
  const a = rt().db, b = rt().db; // neither polls: both hold the copy from before the edits
  for (const [p, d] of pc.state.db.dump()) await a.doc(p).set(d);
  pc.state.db = a; phone.state.db = b;
  for (const x of [pc, phone]) { await x.page.loadTripsFromDb(); await x.page.loadPlan(); }
  await Promise.all([pc.page.patchTrip(trip, (t: any) => { t.fromPc = 1; }), phone.page.patchTrip(trip, (t: any) => { t.fromPhone = 1; })]);
  const doc = (await rt().db.doc('trips/' + trip).get()).data();
  assert.deepEqual([doc.fromPc, doc.fromPhone], [1, 1]);

  const day = pc.page.curPlan().days[0].day_no;
  const tip = (who: string) => (vs: any[]) => { vs[0].tips = who; };
  const r = await Promise.allSettled([pc.page.writeDay(pc.page.curPlan(), day, tip('pc')), phone.page.writeDay(phone.page.curPlan(), day, tip('phone'))]);
  assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected'], 'the same day: the later one is told, not lost in silence');
  assert.ok((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason.conflict);
});

test('sample: images go to the model as base64, the answer comes back like sample answers; errors keep their codes', async () => {
  answer = () => ({ json: chatAnswer('```json\n{"places": []}\n```', 'stop', 'fake-vision-2026') });
  const r = rt();
  assert.deepEqual(await r.sample.limits(), { images: { mediaTypes: ['image/jpeg'], maxCount: 3, maxInputBytes: 3_500_000 }, tools: false, singleModel: true });
  assert.deepEqual(r.sample.provider, { id: 'openai', label: 'OpenAI-compatible · fake-vision', name: 'fake-vision', models: { default: 'fake-vision', quick: 'fake-vision' }, problem: null });
  const texts: string[] = [];
  const blob = new Blob([Buffer.from(RED_JPEG, 'base64')], { type: 'image/jpeg' });
  const res = await r.sample('Which places?', { images: [blob], modelTier: 'quick', model: 'claude-haiku-5-5', onText: ({ text }: any) => texts.push(text) });
  assert.deepEqual(res, { text: '```json\n{"places": []}\n```', modelApplied: 'fake-vision-2026', modelTierApplied: 'quick', truncated: false });
  assert.deepEqual(texts, [res.text]);
  const sent = ep.seen.at(-1)!.body;
  assert.equal(sent.model, 'fake-vision', "the page's Claude model id is ignored");
  assert.equal(sent.messages[0].content[0].image_url.url, 'data:image/jpeg;base64,' + RED_JPEG);
  assert.equal(sent.messages[0].content[1].text, 'Which places?');

  answer = () => ({ status: 401, json: { error: { message: `Incorrect API key provided: ${KEY}` } } });
  await assert.rejects(r.sample('x', {}), (e: any) => e.code === 'provider_auth' && !e.message.includes(KEY));
  // Per-minute limits are waited out (here in ms), visibly, at most three times; the page must not wait again.
  const quick = rt({ waits: [5, 5, 5] });
  let calls = 0;
  answer = () => (++calls < 3 ? { status: 429, json: { error: 'slow down' }, headers: { 'retry-after': '0.02' } } : { json: chatAnswer('{"ok":1}') });
  const shown: string[] = [];
  assert.equal((await quick.sample('x', { onText: ({ text }: any) => shown.push(text) })).text, '{"ok":1}');
  assert.equal(calls, 3);
  assert.match(shown[0]!, /^Limit per minute reached\. Trying again in 1 s/);
  calls = 0;
  answer = () => (calls++, { status: 429, json: { error: 'slow down' } });
  await assert.rejects(quick.sample('x', {}), (e: any) => e.code === 'rate_limited' && e.waited === true);
  assert.equal(calls, 4, 'one call and three more');
  // A used-up day is not waited for.
  calls = 0;
  answer = () => (calls++, { status: 429, json: { error: { message: 'Rate limit exceeded: free-models-per-day' } } });
  await assert.rejects(quick.sample('x', {}), (e: any) => e.code === 'quota_exhausted');
  assert.equal(calls, 1);
  // Cancel during the wait ends it at once.
  answer = () => ({ status: 429, json: { error: 'slow down' }, headers: { 'retry-after': '30' } });
  const stopWait = new AbortController();
  setTimeout(() => stopWait.abort(), 60);
  await assert.rejects(quick.sample('x', { signal: stopWait.signal }), (e: any) => e.code === 'cancelled');
  const four = Array.from({ length: 4 }, () => blob);
  await assert.rejects(r.sample('x', { images: four }), (e: any) => e.code === 'too_many_images' && e.maxImages === 3, 'more sheets than the model takes');
  answer = () => ({ json: chatAnswer('{}'), delayMs: 500 });
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 50);
  await assert.rejects(r.sample('x', { signal: ctl.signal }), (e: any) => e.code === 'cancelled');
});

test('no model set up (LLM_PROVIDER=claude): the map opens, with no sample', async () => {
  const w = await startWebServer({ server: createClip2Trip({ version: 'test', logRing: new LogRing(), runtime: 'test' }).server, shared: bot.shared, provider: null, port: 0, log: () => {} });
  const r = createStandalone({ base: w.url.replace(/\/$/, ''), token: w.token, ai: w.ai, pollMs: 0 });
  assert.equal(r.sample, null, 'the page then says processing needs Claude');
  assert.ok(r.mcp && r.db);
  await w.close();
});

test('no API key yet: the map opens, says what to do (in the words of the command that started it), and no call goes out', async () => {
  const provider = createProvider(readLlmConfig({ LLM_PROVIDER: 'gemini' }));
  const w = await startWebServer({ server: createClip2Trip({ version: 'test', logRing: new LogRing(), runtime: 'test' }).server, shared: bot.shared, provider, port: 0, log: () => {}, keyHint: 'Run npm run try -- --key.' });
  const r = createStandalone({ base: w.url.replace(/\/$/, ''), token: w.token, ai: w.ai, pollMs: 0 });
  assert.equal(r.sample.provider.name, 'Gemini');
  assert.equal(r.sample.provider.problem, 'Gemini needs an API key and none is set yet. Run npm run try -- --key.');
  await assert.rejects(r.sample('x', {}), (e: any) => e.code === 'no_key');
  await w.close();
});

// ---- what the page says: the active model's name, and the old words with Claude in claude.ai.
test('texts: Claude in claude.ai reads as before; another model is named everywhere', () => {
  const page = (sample: any) => new Function('state', slice('function sampleCopy(code)', 'const HIDE_CODES') + slice('function draftCopy(e)', '// Start (or redo') .replace('clip(', 'String(') + '; return { sampleCopy, draftCopy, aiName, aiLabel, aiProblem };')({ sample });
  const claude = page({}), gemini = page({ provider: { id: 'gemini', name: 'Gemini', label: 'Gemini · gemini-helium', problem: null } });
  assert.equal(claude.sampleCopy('rate_limited'), 'Claude usage limit reached for now. The current reel went back to the queue; try again later.');
  assert.match(claude.draftCopy({ code: 'rate_limited' }), /^Your Claude plan's usage limit is reached/);
  assert.equal(claude.aiProblem(), null);
  assert.match(gemini.sampleCopy('quota_exhausted'), /^Gemini's quota is used up.*midnight Pacific/);
  assert.match(gemini.draftCopy({ code: 'quota_exhausted' }), /Everything you saved stays/);
  for (const code of ['rate_limited', 'quota_exhausted', 'provider_auth', 'no_key', 'other']) {
    assert.doesNotMatch(gemini.sampleCopy(code), /Claude/);
    assert.doesNotMatch(gemini.draftCopy({ code }), /Claude/);
  }
});

// ---- the page's reel reading, through each runtime: the same structured result ----------------------------------

const pageCode =
  BASE + 'const QUICK_MODEL = "claude-haiku-5-5";' +
  'const COUNTRIES = { NZ: 1 }; const countryAt = () => "NZ"; const inCountry = () => true; const countryName = (c) => c;' +
  'const senderName = () => "Tom"; const renderJob = () => {};' +
  // The real one draws contact sheets on a canvas: here one sheet per call, when the model takes images.
  'const framesToSheets = async (frames, lim) => (lim && lim.maxCount && frames.length ? [env.sheet] : []);' +
  slice('// Where a reel was posted', 'function normPin(') +
  slice('function buildPrompt(reel', '// Pack frames into contact sheets') +
  slice('function nameKey(', 'function distanceKm(') +
  slice('// The answer as JSON (same tolerant', '// A short hiccup') +
  slice('// ---------- Geo match', '// ---------- end geo match') +
  slice('// ---------- Evidence', '// ---------- end evidence') +
  slice('function validateResult(r)', '// ---------- Geo match') +
  '; return { askClaude, validateAnswer, applyResult };';

async function readReel(sample: any) {
  const saved: any[] = [];
  const state: any = { sample, sampleLimits: await sample.limits(), imagesOff: false };
  const env = {
    sheet: new Blob([Buffer.from(RED_JPEG, 'base64')], { type: 'image/jpeg' }),
    locateAll: async (list: any[]) => list.map((f) => ({ ...f, geo_source: 'osm' })),
    opInsertPins: async (_r: any, pins: any[], status: string, reason: string | null) => void saved.push({ status, reason, pins: pins.map((p) => ({ name: p.place_name, evidence: p.evidence, quote: p.evidence_quote, country: p.country, category: p.category })) }),
    opSetStatus: async (_r: any, status: string, reason: string | null) => void saved.push({ status, reason, pins: [] }),
  };
  const page = new Function('state', 'env', 'locateAll', 'opInsertPins', 'opSetStatus', pageCode)(state, env, env.locateAll, env.opInsertPins, env.opSetStatus);
  const reel = { id: 'r1', kind: 'ig_reel', caption: 'Best hike in Wanaka!\n📍 Roys Peak Track, Wanaka', note: null, transcript: 'then we drove to Blue Pools' };
  const job: any = { stats: { haiku: 0, full: 0, placed: 0, places: 0, unplaced: 0 } };
  const raw = await page.askClaude(reel, [{ idx: 0, b64: RED_JPEG }, { idx: 1, b64: RED_JPEG }], job, 'quick');
  await page.applyResult(reel, raw, job);
  return { saved, job };
}
const places = {
  places: [
    { place_name: 'Roys Peak', search: 'Roys Peak Track', country: 'NZ', lat: -44.6, lng: 169.05, category: 'hike', precision: 'exact', source: 'tag', quote: '📍 Roys Peak Track' },
    { place_name: 'Blue Pools', search: 'Blue Pools Track', country: 'NZ', lat: -44.16, lng: 169.27, category: 'hike', precision: 'exact', source: 'voiceover', quote: 'Blue Pools' },
    { place_name: 'Lake Wanaka', search: 'Lake Wanaka', country: 'NZ', lat: -44.5, lng: 169.1, category: 'viewpoint', precision: 'area', source: 'on_screen', quote: 'LAKE WANAKA' },
    { place_name: 'Mount Aspiring', search: 'Mount Aspiring', country: 'NZ', lat: -44.38, lng: 168.73, category: 'viewpoint', precision: 'area', source: 'caption', quote: 'an invented quote' },
  ],
};

test('reading a reel: a fake Claude and an OpenAI-compatible model with the same answer give the same pins', async () => {
  const claude = Object.assign(async () => ({ text: JSON.stringify(places), modelApplied: 'claude-haiku-5-5', modelTierApplied: 'quick' }), {
    limits: async () => ({ images: { mediaTypes: ['image/jpeg'], maxCount: 4, maxInputBytes: 5e6 }, tools: true }),
  });
  const viaClaude = await readReel(claude);
  // Small models like to wrap JSON in a code fence and talk around it; the page reads it the same.
  answer = () => ({ json: chatAnswer('Sure! Here it is:\n```json\n' + JSON.stringify(places, null, 2) + '\n```') });
  const viaModel = await readReel(rt().sample);
  assert.deepEqual(viaModel.saved, viaClaude.saved);
  const pins = viaModel.saved[0].pins;
  assert.equal(viaModel.saved[0].status, 'placed');
  assert.deepEqual(pins.map((p: any) => [p.name, p.evidence]), [['Roys Peak', 'tag'], ['Blue Pools', 'voiceover'], ['Lake Wanaka', 'on_screen']], 'the invented quote is not pinned');
  const sent = ep.seen.at(-1)!.body.messages[0].content;
  assert.equal(sent.filter((p: any) => p.type === 'image_url').length, 1, 'the contact sheet went along');
  assert.match(sent.at(-1).text, /1 image is attached|images? (is|are) attached/);
});

test('a text-only model: no frames sent, the prompt says so, and "on screen" claims are not believed', async () => {
  const text = createProvider(readLlmConfig({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_MODEL: 'text-only', LLM_VISION: 'no' }));
  const w = await startWebServer({ server: createClip2Trip({ version: 'test', logRing: new LogRing(), runtime: 'test' }).server, shared: bot.shared, provider: text, port: 0, log: () => {} });
  answer = () => ({ json: chatAnswer(JSON.stringify(places)) });
  const r = createStandalone({ base: w.url.replace(/\/$/, ''), token: w.token, ai: w.ai, pollMs: 0 });
  assert.equal((await r.sample.limits()).images, null);
  const { saved, job } = await readReel(r.sample);
  assert.equal(job.hadImages, false);
  const sent = ep.seen.at(-1)!.body.messages[0].content;
  assert.equal(sent.length, 1, 'text only');
  assert.match(sent[0].text, /No video frames are available; use the text only/);
  assert.deepEqual(saved[0].pins.map((p: any) => [p.name, p.evidence]), [['Roys Peak', 'tag'], ['Blue Pools', 'voiceover']], 'unseen "on screen" text and the invented quote are left out');
  await w.close();
});
