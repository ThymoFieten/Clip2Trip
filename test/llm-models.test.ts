import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kindOf, type ListedModel, listModels, newerModel, newestModels, suggestModel } from '../lib/llm/models.js';
import { aiStep, type AiSetupIo } from '../lib/llm/setup.js';
import { chatAnswer } from './helpers/fake-llm.js';

// The providers' own model lists (lib/llm/models.ts), and what setup and its check do with them. Made-up lists in the
// shape of each provider's documentation; nothing here goes over the internet.
const L = (...ids: string[]): ListedModel[] => ids.map((id) => ({ id, sees: true }));
const ids = (l: ListedModel[]) => l.map((m) => m.id);

const GEMINI = ['gemini-helium', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-4-pro-preview', 'gemini-flash-latest', 'mystery-1'];
const gemini = (names: string[]) => ({
  models: [
    ...names.map((n) => ({ name: 'models/' + n, supportedGenerationMethods: ['generateContent', 'countTokens'] })),
    { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3.5-flash-image', supportedGenerationMethods: ['generateContent'] },
  ],
});
const claude = (id: string, more = {}) => ({ type: 'model', id, lifecycle: 'active', retires_at: null, capabilities: { image_input: { supported: true } }, ...more });

/** A provider: its list, and an answer to every question except for the models that are gone. */
function net(list: unknown, gone: string[] = []) {
  const seen: { url: string; headers: any; model?: string }[] = [];
  const f = (async (u: any, init: any) => {
    const url = String(u), body = init.body ? JSON.parse(init.body) : null;
    seen.push({ url, headers: init.headers, model: body?.model });
    if (!body) return list ? Response.json(list) : new Response('nope', { status: 500 });
    if (gone.includes(body.model)) return Response.json({ error: { message: `model ${body.model} is not found` } }, { status: 404 });
    return Response.json(url.includes('anthropic') ? { model: body.model, content: [{ type: 'text', text: '{"colour":"red"}' }], stop_reason: 'end_turn' } : chatAnswer('{"colour":"red"}', 'stop', body.model));
  }) as unknown as typeof fetch;
  return { f, seen };
}
async function run(answers: string[], f: typeof fetch, env: NodeJS.ProcessEnv = {}, check = false) {
  const out: string[] = [], saved: Record<string, string> = {}, asked: string[] = [];
  const next = async (q: string) => (asked.push(q), answers.shift() ?? '');
  const io: AiSetupIo = {
    ask: next, askSecret: next,
    yes: async (q, def = true) => { const a = await next(q); return a ? a === 'y' : def; },
    ok: (t) => out.push('ok ' + t), todo: (t) => out.push('TODO ' + t), say: (t) => out.push(t),
    save: (v) => Object.assign(saved, v), env, check, fetch: f,
  };
  const r = await aiStep(io);
  return { r, out: out.join('\n'), saved, asked };
}

test('the kind and version of a model are read from its name; an unknown name is no kind', () => {
  assert.deepEqual(kindOf('anthropic', 'claude-sonnet-5-6'), { kind: 'sonnet', version: 5006 });
  assert.deepEqual(kindOf('anthropic', 'claude-haiku-4-5-20251001'), { kind: 'haiku', version: 4005 });
  assert.deepEqual(kindOf('anthropic', 'claude-opus-6-20270101'), { kind: 'opus', version: 6000 });
  assert.deepEqual(kindOf('openai', 'gpt-5.5-mini-2026-04-23'), { kind: 'mini', version: 5005 });
  assert.deepEqual(kindOf('gemini', 'gemini-3.5-flash-lite'), { kind: 'flash-lite', version: 3005 });
  for (const [p, id] of [['gemini', 'gemini-4-pro-preview'], ['gemini', 'gemini-flash-latest'], ['anthropic', 'claude-3-5-sonnet-20241022'], ['openai', 'o3']] as const) assert.equal(kindOf(p, id), null, id);
});

test('newest per kind: no old generations, nothing that is going away or cannot see', () => {
  assert.deepEqual(ids(newestModels('gemini', L(...GEMINI))), ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-helium']);
  assert.deepEqual(ids(newestModels('openai', L('gpt-4-turbo', 'gpt-5.5', 'gpt-6-luna', 'gpt-6-luna-2026-09-01', 'gpt-6', 'o3'))), ['gpt-6', 'gpt-6-luna']);
  const list: ListedModel[] = [{ id: 'claude-sonnet-5-10', sees: true }, { id: 'claude-sonnet-5-9', sees: true }, { id: 'claude-opus-7', sees: false }, { id: 'claude-haiku-5-5', sees: true, ends: '' }];
  assert.deepEqual(ids(newestModels('anthropic', list)), ['claude-sonnet-5-10']);
  assert.equal(newerModel('anthropic', list, 'claude-sonnet-5-9'), 'claude-sonnet-5-10', '10 comes after 9');
  assert.equal(newerModel('anthropic', list, 'claude-sonnet-5-10'), null);
  assert.equal(newerModel('gemini', L(...GEMINI), 'my-own'), null);
});

test('the suggestion stays the default while it exists, else the newest of its kind', () => {
  assert.equal(suggestModel('anthropic', L('claude-sonnet-5-6', 'claude-sonnet-5-5-20260601'), 'claude-sonnet-5-5'), 'claude-sonnet-5-5');
  assert.equal(suggestModel('anthropic', L('claude-opus-7', 'claude-sonnet-5-6'), 'claude-sonnet-5-5'), 'claude-sonnet-5-6');
  assert.equal(suggestModel('gemini', L('gemini-5-pro', 'x'), 'gemini-helium'), 'gemini-5-pro');
  assert.equal(suggestModel('gemini', L('x'), 'gemini-helium'), 'gemini-helium', 'nothing known: no guess');
});

test('each list is asked with the key in a header, never in the address; other services are not asked', async () => {
  const KEY = 'secret-key';
  const g = net(gemini(GEMINI));
  assert.deepEqual(ids((await listModels({ provider: 'gemini', baseUrl: 'https://g.test/v1beta/openai', apiKey: KEY }, g.f))!), GEMINI, 'no embedding or picture models');
  assert.equal(g.seen[0]!.url, 'https://g.test/v1beta/models?pageSize=1000');
  assert.equal(g.seen[0]!.headers['x-goog-api-key'], KEY);

  const a = net({ data: [claude('claude-a-1', { lifecycle: 'deprecated', retires_at: '2027-03-01T00:00:00Z' }), claude('claude-b-1', { capabilities: { image_input: { supported: false } } })] });
  assert.deepEqual(await listModels({ provider: 'anthropic', baseUrl: 'https://a.test', apiKey: KEY }, a.f), [{ id: 'claude-a-1', sees: true, ends: '2027-03-01' }, { id: 'claude-b-1', sees: false }]);

  const o = net({ data: [{ id: 'gpt-6', shutdown_date: null }, { id: 'gpt-5', shutdown_date: '2027-01-01' }, { id: 'whisper-1' }] });
  assert.deepEqual(await listModels({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: KEY }, o.f), [{ id: 'gpt-6', sees: true }, { id: 'gpt-5', sees: true, ends: '2027-01-01' }]);
  for (const s of [...g.seen, ...a.seen, ...o.seen]) assert.ok(!s.url.includes(KEY));

  const other = net({ data: [{ id: 'gpt-6' }] });
  assert.equal(await listModels({ provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1', apiKey: KEY }, other.f), null);
  assert.equal(other.seen.length, 0);
  assert.equal(await listModels({ provider: 'gemini', baseUrl: 'https://g.test/openai', apiKey: KEY }, net(null).f), null, 'an error is no list');
});

test('setup: Enter keeps the suggestion with its quick model; the whole list on request; a number or a name', async () => {
  let x = await run(['2', 'key', ''], net(gemini(GEMINI)).f);
  assert.deepEqual([x.r.done, x.saved.LLM_MODEL, x.saved.LLM_MODEL_QUICK], [true, 'gemini-helium', 'gemini-3.5-flash-lite']);
  assert.match(x.out, / 1\. gemini-helium {3}\(suggested, with gemini-3\.5-flash-lite[^\n]*\n +2\. gemini-3\.6-flash\n +3\. gemini-3\.5-flash-lite\n +4\. Show all\n.*pricing/);
  assert.ok(!x.out.includes('mystery-1'));
  x = await run(['2', 'key', '4', '9', '2'], net(gemini(GEMINI)).f);
  assert.match(x.out, /All models: .*mystery-1[\s\S]*There is no 9/);
  assert.deepEqual([x.saved.LLM_MODEL, x.saved.LLM_MODEL_QUICK], ['gemini-3.6-flash', '']);
  x = await run(['2', 'key', 'mystery-1'], net(gemini(GEMINI)).f);
  assert.equal(x.saved.LLM_MODEL, 'mystery-1');
});

test('setup: a newer Sonnet keeps Haiku for the first read; a default that is gone is not suggested', async () => {
  let x = await run(['5', 'key', '2'], net({ data: [claude('claude-sonnet-5-6'), claude('claude-sonnet-5-5'), claude('claude-haiku-5-5')] }).f);
  assert.deepEqual([x.saved.LLM_MODEL, x.saved.LLM_MODEL_QUICK], ['claude-sonnet-5-6', 'claude-haiku-5-5']);
  assert.match(x.out, /With claude-haiku-5-5 for the first read/);
  x = await run(['5', 'key', ''], net({ data: [claude('claude-sonnet-9'), claude('claude-haiku-9')] }).f);
  assert.deepEqual([x.saved.LLM_MODEL, x.saved.LLM_MODEL_QUICK], ['claude-sonnet-9', 'claude-haiku-9']);
  x = await run(['5', 'key', ''], net({ data: [claude('claude-opus-9'), claude('claude-sonnet-5-5')] }).f);
  assert.deepEqual([x.saved.LLM_MODEL, x.saved.LLM_MODEL_QUICK], ['claude-sonnet-5-5', 'claude-sonnet-5-5'], 'no Haiku there: not Opus instead');
});

test('setup: no list, then the question of before; a quick model that is gone does not come back by itself', async () => {
  const x = await run(['2', 'key', ''], net(null, ['gemini-3.5-flash-lite']).f);
  assert.ok(x.asked.some((q) => /Model \(Enter = gemini-helium, with/.test(q)));
  assert.deepEqual([x.saved.LLM_MODEL, x.saved.LLM_MODEL_QUICK], ['gemini-helium', 'gemini-helium']);
});

test('setup check: says what is newer, going away or gone, changes nothing, and is silent otherwise', async () => {
  const env = (model: string) => ({ LLM_PROVIDER: 'anthropic', LLM_API_KEY: 'k', LLM_MODEL: model, LLM_MODEL_QUICK: 'claude-haiku-5-5' });
  const list = { data: [claude('claude-sonnet-5-6'), claude('claude-sonnet-5-5'), claude('claude-haiku-5-5'), claude('claude-sonnet-4-5', { lifecycle: 'deprecated', retires_at: '2027-03-01T00:00:00Z' })] };
  let x = await run([], net(list).f, env('claude-sonnet-5-5'), true);
  assert.deepEqual([x.r.done, x.saved, x.asked], [true, {}, []]);
  assert.match(x.out, /newer model than claude-sonnet-5-5: claude-sonnet-5-6[\s\S]*npm run setup ai/);
  x = await run([], net(list).f, env('claude-sonnet-4-5'), true);
  assert.match(x.out, /claude-sonnet-4-5 is going away on 2027-03-01; claude-sonnet-5-6 is its successor/);
  x = await run([], net(list, ['claude-sonnet-3-9']).f, env('claude-sonnet-3-9'), true);
  assert.match(x.out, /claude-sonnet-3-9 is not in Anthropic API's list any more; claude-sonnet-5-6/);
  for (const [n, m] of [[net(list), 'claude-sonnet-5-6'], [net(list), 'claude-other-name'], [net(null), 'claude-sonnet-5-5']] as const) {
    x = await run([], n.f, env(m), true);
    assert.doesNotMatch(x.out, /newer|going away|any more|setup ai/, m);
  }
});
