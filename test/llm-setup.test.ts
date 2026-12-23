import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aiStep, type AiSetupIo } from '../lib/llm/setup.js';
import { chatAnswer, fakeEndpoint } from './helpers/fake-llm.js';

// npm run setup, the AI model step (lib/llm/setup.ts): choosing the model, the tiny image test, the .env lines it writes.
function io(answers: string[], env: NodeJS.ProcessEnv = {}, check = false) {
  const out: string[] = [], saved: Record<string, string> = {};
  const next = async () => answers.shift() ?? '';
  const x: AiSetupIo = {
    ask: next,
    askSecret: next,
    yes: async (_q, def = true) => { const a = (await next()).toLowerCase(); return a ? a === 'y' : def; },
    ok: (t) => out.push('ok ' + t), todo: (t) => out.push('TODO ' + t), say: (t) => out.push(t),
    save: (v) => Object.assign(saved, v),
    env, check,
  };
  return { x, out, saved };
}

const ollama = () =>
  fakeEndpoint((s) => {
    if (s.path === '/api/tags') return { json: { models: [{ name: 'llama3.1:latest' }, { name: 'qwen2.5vl:3b' }] } };
    if (s.path === '/api/show') return { json: { capabilities: ['completion', 'vision'] } };
    const img = !!s.body.messages[0].images;
    return { json: { model: s.body.model, message: { content: img ? '{"colour":"red"}' : '{"ok":true}' }, done_reason: 'stop' } };
  });

test('Ollama: lists the pulled models, suggests the vision one, tests it, writes .env', async () => {
  const ep = await ollama();
  const t = io(['4', ep.url, '']); // Ollama, its address, Enter = the suggested model
  const r = await aiStep(t.x);
  assert.deepEqual(r, { done: true, provider: 'ollama' });
  assert.deepEqual(t.saved, { LLM_PROVIDER: 'ollama', LLM_BASE_URL: ep.url, LLM_API_KEY: '', LLM_MODEL: 'qwen2.5vl:3b', LLM_MODEL_QUICK: '', LLM_VISION: 'yes' });
  assert.ok(t.out.some((l) => /reads images/.test(l)), t.out.join('\n'));
  const chat = ep.seen.find((s) => s.path === '/api/chat')!;
  assert.ok(chat.body.messages[0].images?.length === 1, 'the test sent the image');
  await ep.close();
});

test('Claude in claude.ai is choice 1 and the default; nothing to test', async () => {
  const t = io(['']);
  assert.deepEqual(await aiStep(t.x), { done: true, provider: 'claude' });
  assert.deepEqual(t.saved, { LLM_PROVIDER: 'claude' });
});

test('every kind of model is in the first list: a ChatGPT plan, this computer, other keys', async () => {
  const t = io(['']);
  await aiStep(t.x);
  const list = t.out.filter((l) => /^ {2}\d\. /.test(l)).join('\n');
  for (const w of ['Claude plan', 'Gemini', 'ChatGPT', 'Ollama', 'Anthropic', 'OpenRouter', 'LM Studio']) assert.ok(list.includes(w), w);
});

test('a paid endpoint needs a key; a text-only model is saved as LLM_VISION=no', async () => {
  const none = io(['6', '', '']);
  assert.equal((await aiStep(none.x)).done, false);
  assert.ok(none.out.some((l) => l.startsWith('TODO no key')));
  assert.deepEqual(none.saved, {});

  const ep = await fakeEndpoint((s) => {
    if (s.path.endsWith('/models')) return { json: { data: [{ id: 'gpt-x' }] } };
    if (JSON.stringify(s.body).includes('image_url')) return { status: 400, json: { error: { message: 'image input not supported for this model' } } };
    return { json: chatAnswer('{"ok":true}') };
  });
  const t = io(['6', ep.url + '/v1', 'sk-abcdefghijklmnopqrstuvwxyz', 'gpt-x']);
  assert.deepEqual(await aiStep(t.x), { done: true, provider: 'openai' });
  assert.equal(t.saved.LLM_VISION, 'no');
  assert.equal(t.saved.LLM_API_KEY, 'sk-abcdefghijklmnopqrstuvwxyz', 'into .env, nowhere else');
  assert.ok(!t.out.join('\n').includes('sk-abcdefghijklmnopqrstuvwxyz'), 'never printed');
  assert.equal(ep.seen.find((s) => s.path === '/v1/models')!.headers.authorization, 'Bearer sk-abcdefghijklmnopqrstuvwxyz');
  await ep.close();
});

test('another endpoint (Groq): shows the models that read images and suggests one that exists there', async () => {
  const data = [
    { id: 'whisper-large-v3', input_modalities: ['audio'] },
    { id: 'openai/gpt-oss-120b', input_modalities: ['text'] },
    { id: 'qwen/qwen3.8-27b', input_modalities: ['text', 'image'] },
  ];
  const ep = await fakeEndpoint((s) => (s.path.endsWith('/models') ? { json: { data } } : { json: chatAnswer('{"colour":"red"}') }));
  const t = io(['6', ep.url + '/v1', 'gsk_abcdefghijklmnopqrstuvwxyz', '']); // Enter = the suggested model
  assert.deepEqual(await aiStep(t.x), { done: true, provider: 'openai' });
  assert.equal(t.saved.LLM_MODEL, 'qwen/qwen3.8-27b');
  assert.equal(t.saved.LLM_VISION, 'yes');
  assert.ok(t.out.includes('Models there that read images: qwen/qwen3.8-27b'), t.out.join('\n'));
  await ep.close();
});

test('--check: tests what .env says, asks nothing, writes nothing', async () => {
  const ep = await ollama();
  const t = io([], { LLM_PROVIDER: 'ollama', LLM_BASE_URL: ep.url, LLM_MODEL: 'qwen2.5vl:3b' }, true);
  assert.deepEqual(await aiStep(t.x), { done: true, provider: 'ollama' });
  assert.deepEqual(t.saved, {});
  await ep.close();
  const down = io([], { LLM_PROVIDER: 'ollama', LLM_BASE_URL: 'http://127.0.0.1:9', LLM_MODEL: 'x' }, true);
  assert.equal((await aiStep(down.x)).done, false);
  assert.ok(down.out.some((l) => l.startsWith('TODO Ollama')));
});

test('the test copy (only Gemini): Enter never points at the real setup; a key refused at first is kept by default', async () => {
  let t = io(['']);
  assert.deepEqual(await aiStep(t.x, 'gemini'), { done: false, provider: 'gemini' });
  assert.deepEqual(t.saved, {});
  assert.match(t.out.join('\n'), /npm run try key/);
  assert.ok(!/npm run setup/.test(t.out.join('\n')));

  const refuse = (async () => new Response(JSON.stringify({ error: { code: 401, message: 'API key not valid' } }), { status: 401 })) as unknown as typeof fetch;
  t = io(['new-key', '']); // the key, then Enter at "save anyway?"
  t.x.fetch = refuse;
  assert.equal((await aiStep(t.x, 'gemini')).done, false);
  assert.equal(t.saved.LLM_API_KEY, 'new-key');
  assert.equal(t.saved.LLM_PROVIDER, 'gemini');
  assert.ok(!t.out.join('\n').includes('new-key'), 'the key is not printed');
});

test('a mistyped key is asked again on the spot; an answer that is no choice too', async () => {
  const f = (async (_u: any, init: any) => {
    const good = JSON.stringify(init.headers).includes('right-key');
    return good ? Response.json(chatAnswer('{"colour":"red"}')) : Response.json({ error: { code: 401, message: 'API key not valid' } }, { status: 401 });
  }) as unknown as typeof fetch;
  const t = io(['9', '2', 'wrong-key', '', '', 'right-key', '']); // no such number, Gemini, key, model, Enter = try again, key, model
  t.x.fetch = f;
  assert.deepEqual(await aiStep(t.x), { done: true, provider: 'gemini' });
  assert.equal(t.saved.LLM_API_KEY, 'right-key');
  assert.ok(t.out.includes('Type a number from 1 to 6.'), t.out.join('\n'));

  const stuck = io(['2', 'wrong-key', '', '', 'wrong-key', '', '', 'wrong-key', '']); // then the default answer: kept, the key may work in a minute
  stuck.x.fetch = f;
  assert.deepEqual(await aiStep(stuck.x), { done: false, provider: 'gemini', goOn: true });
  assert.equal(stuck.saved.LLM_API_KEY, 'wrong-key');
});
