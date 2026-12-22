import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redact } from '../lib/local/diag.js';
import { describeLlm, readLlmConfig } from '../lib/llm/config.js';
import { createProvider, LlmError, patient, probe, RED_JPEG, type ChatRequest } from '../lib/llm/index.js';
import { isQuotaGone, retryWait } from '../lib/llm/http.js';
import { openaiProvider } from '../lib/llm/openai.js';
import { chatAnswer, fakeEndpoint } from './helpers/fake-llm.js';

// The AI layer (lib/llm): each wire format against a fake endpoint. What is checked: where the key goes (a header,
// never the body), how images are encoded, JSON mode, tiers → models, and what each HTTP error becomes for the map.
const KEY = 'sk-test-0123456789abcdefghijklmnop';
const reelReq = (o: Partial<ChatRequest> = {}): ChatRequest => ({
  tier: 'quick',
  json: true,
  messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/jpeg', data: RED_JPEG }, { type: 'text', text: 'Which places?' }] }],
  ...o,
});
const cfg = (env: Record<string, string>) => readLlmConfig(env);

test('config: Claude in claude.ai is the default; presets fill the rest; the key is never described', () => {
  assert.equal(readLlmConfig({}).provider, 'claude');
  assert.equal(createProvider(readLlmConfig({})), null, 'claude: no provider on this side');
  const o = cfg({ LLM_PROVIDER: 'ollama' });
  assert.equal(o.baseUrl, 'http://127.0.0.1:11434');
  assert.equal(o.maxImages, 2, 'small local models: fewer sheets');
  assert.equal(o.timeoutMs, 900_000, 'a CPU is slow');
  const a = cfg({ LLM_PROVIDER: 'anthropic', LLM_API_KEY: KEY });
  assert.deepEqual(a.models, { default: 'claude-sonnet-5-5', quick: 'claude-haiku-5-5' });
  const g = cfg({ LLM_PROVIDER: 'gemini', LLM_MODEL: 'gemini-x', LLM_BASE_URL: 'https://example.test/v1/' });
  assert.equal(g.baseUrl, 'https://example.test/v1', 'no trailing slash');
  assert.deepEqual(g.models, { default: 'gemini-x', quick: 'gemini-x' });
  assert.throws(() => readLlmConfig({ LLM_PROVIDER: 'gpt' }), /not one of/);
  const d = JSON.stringify(describeLlm({ LLM_PROVIDER: 'openai', LLM_API_KEY: KEY, LLM_MODEL: 'm' }));
  assert.ok(!d.includes(KEY) && d.includes('"key":true'), 'only whether there is a key');
});

test('OpenAI-compatible: bearer key, data-URL images, JSON mode, quick tier model, truncation', async () => {
  const ep = await fakeEndpoint(() => ({ json: chatAnswer('{"places":[]}', 'length') }));
  const p = createProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url + '/v1', LLM_API_KEY: KEY, LLM_MODEL: 'big', LLM_MODEL_QUICK: 'small' }))!;
  const r = await p.chat(reelReq());
  const s = ep.seen[0]!;
  assert.equal(s.path, '/v1/chat/completions');
  assert.equal(s.headers.authorization, `Bearer ${KEY}`);
  assert.ok(!JSON.stringify(s.body).includes(KEY), 'the key is not in the body');
  assert.equal(s.body.model, 'small', 'quick tier → LLM_MODEL_QUICK');
  assert.deepEqual(s.body.response_format, { type: 'json_object' });
  assert.equal(s.body.messages[0].content[0].image_url.url, 'data:image/jpeg;base64,' + RED_JPEG);
  assert.equal(r.text, '{"places":[]}');
  assert.equal(r.truncated, true);
  await ep.close();
});

test('OpenAI-compatible: a server that refuses response_format is asked again without it, and not again', async () => {
  const ep = await fakeEndpoint((s) => (s.body.response_format ? { status: 400, json: { error: { message: "'response_format' is not supported" } } } : { json: chatAnswer('{"a":1}') }));
  const p = createProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_MODEL: 'local' }))!;
  assert.equal((await p.chat(reelReq())).text, '{"a":1}');
  assert.equal((await p.chat(reelReq())).text, '{"a":1}');
  assert.deepEqual(ep.seen.map((s) => !!s.body.response_format), [true, false, false]);
  assert.equal(ep.seen[0]!.headers.authorization, undefined, 'no key: no header (LM Studio, vLLM)');
  await ep.close();
});

test('a schema goes as strict json_schema, except to Groq (its strict mode drops minus signs): plain JSON mode there', async () => {
  const schema = { name: 'p', schema: { type: 'object', properties: { lat: { type: 'number' } }, required: ['lat'], additionalProperties: false } };
  const formats: unknown[] = [];
  const fetchFn = (async (_u: string, init: { body: string }) => {
    formats.push(JSON.parse(init.body).response_format?.type);
    return new Response(JSON.stringify(chatAnswer('{"lat":-45.03}')), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  for (const base of ['https://api.openai.com/v1', 'https://api.groq.com/openai/v1']) {
    await openaiProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: base, LLM_MODEL: 'm', LLM_API_KEY: KEY }), fetchFn).chat(reelReq({ schema }));
  }
  assert.deepEqual(formats, ['json_schema', 'json_object']);
});

test('an endpoint that limits the answer (Groq free tier) is asked for a shorter one, and stays so', async () => {
  const ep = await fakeEndpoint((s) => (s.body.max_tokens > 1000
    ? { status: 413, json: { error: { message: 'Request too large for model `q` on output tokens per minute (OTPM): Limit 1000, Requested 1171.' } } }
    : { json: chatAnswer('{"a":1}') }));
  const p = createProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_MODEL: 'q' }))!;
  await p.chat(reelReq());
  await p.chat(reelReq());
  assert.deepEqual(ep.seen.map((s) => s.body.max_tokens), [4096, 1000, 1000]);
  await ep.close();
});

test('errors become the codes the map acts on; error text never carries the key', async () => {
  const cases: [number, unknown, string, Record<string, string>?][] = [
    [401, { error: { message: `Incorrect API key provided: ${KEY}` } }, 'provider_auth'],
    [429, { error: { message: 'quota' } }, 'rate_limited', { 'retry-after': '7' }],
    [404, { error: 'model "nope" not found' }, 'provider_config'],
    [400, { error: { message: 'this model does not support image input' } }, 'images_unavailable'],
    [400, { error: { message: 'Too many images provided.  This model supports up to 3 images' } }, 'too_many_images'],
    [413, { error: { message: 'Request too large for model `qwen/qwen3.8-27b` in organization `org_01abcdefghijklmnopqrstuv` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Requested 7292, please reduce your message size and try again.' } }, 'request_too_large'],
    [400, [{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }], 'provider_auth'],
    [402, { error: { message: 'Insufficient credits' } }, 'quota_exhausted'],
    [503, { error: { message: 'overloaded' } }, 'upstream_error'],
  ];
  for (const [status, json, code, headers] of cases) {
    const ep = await fakeEndpoint(() => ({ status, json, headers }));
    const p = createProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_API_KEY: KEY, LLM_MODEL: 'm' }))!;
    await assert.rejects(p.chat(reelReq({ json: false })), (e: LlmError) => {
      assert.equal(e.code, code, `${status} → ${code}`);
      assert.ok(!e.message.includes(KEY), 'key redacted');
      if (status === 429) assert.equal(e.retryAfterMs, 7000);
      assert.equal(e.maxImages, code === 'too_many_images' ? 3 : undefined);
      assert.ok(!e.message.includes('org_01'), 'the account id is not shown');
      return true;
    });
    await ep.close();
  }
  const dead = createProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: 'http://127.0.0.1:9', LLM_MODEL: 'm' }))!;
  await assert.rejects(dead.chat(reelReq()), (e: LlmError) => e.code === 'upstream_error');
});

test('limits: how long to wait, and a minute limit apart from a used-up day', () => {
  const H = (o: Record<string, string>) => new Headers(o);
  assert.equal(retryWait('', H({ 'retry-after': '2' })), 2000);
  assert.equal(retryWait('', H({ 'retry-after': 'Fri, 19 Dec 2026 10:00:30 GMT' }), Date.parse('2026-12-19T10:00:00Z')), 30_000);
  const gemini = (id: string) => JSON.stringify([{ error: { code: 429, message: 'You exceeded your current quota, please check your plan and billing details.', status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: id }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '34.5s' }] } }]);
  assert.equal(retryWait(gemini('x')), 34_500);
  assert.equal(retryWait('Please try again in 7m12.5s.'), 432_500);
  assert.equal(retryWait('Please try again in 820ms'), 820);
  assert.equal(retryWait('slow down'), undefined);
  assert.equal(retryWait('{"headers":{"X-RateLimit-Reset":"1000000060000"}}', null, 1_000_000_000_000), 60_000);
  assert.equal(isQuotaGone(gemini('GenerateRequestsPerMinutePerProjectPerModel-FreeTier')), false, 'same words as the daily one, only the id differs');
  assert.equal(isQuotaGone(gemini('GenerateRequestsPerDayPerProjectPerModel-FreeTier')), true);
  assert.equal(isQuotaGone('Rate limit reached for model x on tokens per minute (TPM): Limit 8000, Used 7000. Please try again in 12s'), false);
  assert.equal(isQuotaGone('Rate limit reached for model x on requests per day (RPD): Limit 100'), true);
  assert.equal(isQuotaGone('Rate limit exceeded: free-models-per-day'), true);
  assert.equal(isQuotaGone('{"error":{"code":"insufficient_quota"}}'), true);
  assert.equal(isQuotaGone('', H({ 'retry-after': '7200' })), true, 'two hours is not a minute limit');
});

test('patient(): waits as long as asked, gives up after three waits, never waits for a used-up day', async () => {
  const errs = [new LlmError('rate_limited', 'x', 429, 3000), new LlmError('rate_limited', 'x', 429)];
  const base = { id: 'openai', label: 'x', name: 'x', models: { default: 'm', quick: 'm' }, capabilities: async () => ({}) } as any;
  const waits: number[] = [];
  const opts = { sleep: async () => {}, onWait: (ms: number) => void waits.push(ms) };
  const p = patient({ ...base, chat: async () => { const e = errs.shift(); if (e) throw e; return { text: 'ok', model: 'm', truncated: false }; } }, opts);
  assert.equal((await p.chat(reelReq())).text, 'ok');
  assert.deepEqual(waits, [4000, 60_000]);
  let n = 0;
  await assert.rejects(patient({ ...base, chat: async () => { n++; throw new LlmError('rate_limited', 'x'); } }, opts).chat(reelReq()));
  assert.equal(n, 4);
  n = 0;
  await assert.rejects(patient({ ...base, chat: async () => { n++; throw new LlmError('quota_exhausted', 'x'); } }, opts).chat(reelReq()));
  assert.equal(n, 1);
});

test('OpenAI reasoning models: max_completion_tokens and no temperature after the first refusal; Gemini never gets a temperature', async () => {
  const ep = await fakeEndpoint((s) =>
    'max_tokens' in s.body ? { status: 400, json: { error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." } } }
    : 'temperature' in s.body ? { status: 400, json: { error: { message: "Unsupported value: 'temperature' does not support 0.2" } } }
    : { json: chatAnswer('{"a":1}') });
  const p = createProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_MODEL: 'm' }))!;
  assert.equal((await p.chat(reelReq())).text, '{"a":1}');
  assert.equal(ep.seen.length, 3);
  await p.chat(reelReq());
  assert.equal(ep.seen.length, 4, 'remembered');
  assert.equal(ep.seen[3]!.body.max_completion_tokens, 4096);
  await ep.close();
  const g = await fakeEndpoint(() => ({ json: chatAnswer('{}') }));
  await createProvider(cfg({ LLM_PROVIDER: 'gemini', LLM_BASE_URL: g.url, LLM_API_KEY: KEY }))!.chat(reelReq());
  assert.equal(g.seen[0]!.body.model, 'gemini-3.5-flash-lite');
  assert.equal(g.seen[0]!.body.max_tokens, 16_384, 'thinking counts as answer tokens');
  assert.ok(!('temperature' in g.seen[0]!.body));
  await g.close();
});

test('a stopped request stops the model call; a slow one times out', async () => {
  const ep = await fakeEndpoint(() => ({ json: chatAnswer('{}'), delayMs: 400 }));
  const p = createProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_MODEL: 'm' }))!;
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 50);
  await assert.rejects(p.chat(reelReq({ signal: ctl.signal })), (e: LlmError) => e.code === 'cancelled');
  const slow = createProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_MODEL: 'm', LLM_TIMEOUT_S: '0.1' }))!;
  await assert.rejects(slow.chat(reelReq()), (e: LlmError) => e.code === 'timeout');
  await ep.close();
});

test('Anthropic: x-api-key header, base64 image blocks, max_tokens always set', async () => {
  const ep = await fakeEndpoint(() => ({ json: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: '{"places":[]}' }], stop_reason: 'end_turn' } }));
  const p = createProvider(cfg({ LLM_PROVIDER: 'anthropic', LLM_BASE_URL: ep.url, LLM_API_KEY: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz' }))!;
  const r = await p.chat(reelReq());
  const s = ep.seen[0]!;
  assert.equal(s.path, '/v1/messages');
  assert.equal(s.headers['x-api-key'], 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz');
  assert.equal(s.headers['anthropic-version'], '2023-06-01');
  assert.equal(s.body.model, 'claude-haiku-5-5');
  assert.ok(s.body.max_tokens > 0);
  assert.deepEqual(s.body.messages[0].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: RED_JPEG } });
  assert.equal(r.text, '{"places":[]}');
  assert.equal(r.truncated, false);
  assert.equal((await p.capabilities()).vision, true);
  await ep.close();
});

test('Ollama: native chat with num_ctx and format json; vision from /api/show; a missing model is a config problem', async () => {
  const ep = await fakeEndpoint((s) => {
    if (s.path === '/api/show') return s.body.model === 'qwen2.5vl:3b' ? { json: { capabilities: ['completion', 'vision'] } } : s.body.model === 'llama3.1' ? { json: { capabilities: ['completion', 'tools'] } } : { status: 404, json: { error: `model '${s.body.model}' not found` } };
    return { json: { model: s.body.model, message: { role: 'assistant', content: '{"places":[]}' }, done_reason: 'stop' } };
  });
  const p = createProvider(cfg({ LLM_PROVIDER: 'ollama', LLM_BASE_URL: ep.url, LLM_MODEL: 'qwen2.5vl:3b', LLM_NUM_CTX: '8192' }))!;
  assert.deepEqual(await p.capabilities(), { vision: true, maxImages: 2, maxImageBytes: 3_500_000, tools: false });
  await p.chat(reelReq());
  const chat = ep.seen.find((s) => s.path === '/api/chat')!;
  assert.equal(chat.body.options.num_ctx, 8192, 'the default context would cut the prompt off');
  assert.equal(chat.body.format, 'json');
  assert.equal(chat.body.stream, false);
  assert.deepEqual(chat.body.messages[0].images, [RED_JPEG], 'images as plain base64 on the message');
  assert.equal(chat.body.messages[0].content, 'Which places?');
  const text = createProvider(cfg({ LLM_PROVIDER: 'ollama', LLM_BASE_URL: ep.url, LLM_MODEL: 'llama3.1' }))!;
  assert.deepEqual(await text.capabilities(), { vision: false, maxImages: 0, maxImageBytes: 3_500_000, tools: false }, 'a text model: caption and transcript only');
  const missing = createProvider(cfg({ LLM_PROVIDER: 'ollama', LLM_BASE_URL: ep.url, LLM_MODEL: 'nope' }))!;
  await assert.rejects(missing.capabilities(), (e: LlmError) => e.code === 'provider_config');
  const forced = createProvider(cfg({ LLM_PROVIDER: 'ollama', LLM_BASE_URL: ep.url, LLM_MODEL: 'llama3.1', LLM_VISION: 'yes', LLM_MAX_IMAGES: '3' }))!;
  assert.equal((await forced.capabilities()).maxImages, 3, 'LLM_VISION and LLM_MAX_IMAGES win');
  await ep.close();
});

test('probe: one image call proves key, JSON and vision; a text model falls back to text only', async () => {
  const ep = await fakeEndpoint((s) => {
    const hasImage = JSON.stringify(s.body).includes('image_url');
    if (s.body.model === 'blind' && hasImage) return { status: 400, json: { error: { message: 'image input is not supported' } } };
    return { json: chatAnswer(hasImage ? '{"colour": "red"}' : '{"ok": true}') };
  });
  const mk = (m: string) => createProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: ep.url, LLM_MODEL: m }))!;
  const seeing = await probe(mk('eyes'));
  assert.equal(seeing.ok && seeing.vision && seeing.json, true);
  const blind = await probe(mk('blind'));
  assert.equal(blind.ok, true);
  assert.equal(blind.vision, false);
  await ep.close();
  const auth = await fakeEndpoint(() => ({ status: 401, json: { error: { message: 'bad key' } } }));
  const r = await probe(createProvider(cfg({ LLM_PROVIDER: 'openai', LLM_BASE_URL: auth.url, LLM_MODEL: 'm' }))!);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'provider_auth');
  await auth.close();
});

test('redact: AI keys of every provider stay out of reports', () => {
  const keys = [KEY, 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv', 'sk-or-v1-0123456789abcdef0123', 'sk-proj-AAAAAAAAAAAAAAAAAAAAAAAA', 'AIzaSyA1234567890abcdefghijklmnopqrstu'];
  for (const k of keys) assert.ok(!redact(`failed with ${k} in it`).includes(k), k);
  assert.equal(redact('LLM_API_KEY=whatever-it-is'), 'LLM_API_KEY=[hidden]');
  assert.ok(!redact('x-api-key: abcdefghijkl1234').includes('abcdefghijkl1234'));
  assert.ok(!redact('{"x-goog-api-key":"secretsecret"}').includes('secretsecret'));
  assert.ok(!redact('https://x.test/v1?key=AIzaNOTLONGENOUGH').includes('AIzaNOTLONGENOUGH'));
  assert.equal(redact('the monkey=banana stays'), 'the monkey=banana stays');
});
