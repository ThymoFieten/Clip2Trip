import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { Server } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import { redact } from '../lib/local/diag.js';
import { openCommand } from '../lib/local/open-url.js';
import { chatgptModels, chatgptProvider, readStream } from '../lib/llm/chatgpt.js';
import { accessToken, CHATGPT_API, JWKS_URL, REVOKE_URL, signedIn, signIn, signOut, TOKEN_URL } from '../lib/llm/chatgpt-auth.js';
import { probe, readLlmConfig } from '../lib/llm/index.js';
import { aiStep, type AiSetupIo } from '../lib/llm/setup.js';
import { aiInfo } from '../lib/web/server.js';
import { answered, fakeChatgpt, sse } from './helpers/fake-chatgpt.js';

// The user's own ChatGPT plan (lib/llm/chatgpt-auth.ts, chatgpt.ts) against OpenAI's documented behaviour.
let ai: ReturnType<typeof fakeChatgpt>;
const opts = () => ({ file: ai.file, fetch: ai.fetch });
const login = (o: object = {}) => signIn({ ...opts(), open: ai.open, ...o });
const saved = () => JSON.parse(readFileSync(ai.file, 'utf8'));
const expire = () => writeFileSync(ai.file, JSON.stringify({ ...saved(), expires_at: new Date(Date.now() + 1000).toISOString() }));
const provider = () => chatgptProvider(readLlmConfig({ LLM_PROVIDER: 'chatgpt', LLM_MODEL: 'gpt-big', LLM_MODEL_QUICK: 'gpt-luna', LLM_BASE_URL: 'https://evil.example/v1' }), opts());
const ask = (o: object = {}) => provider().chat({ tier: 'default', json: true, messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/jpeg', data: 'AAAA' }, { type: 'text', text: 'JSON please' }] }], ...o });
const code = (c: string) => (e: any) => e.code === c;

beforeEach(() => { ai = fakeChatgpt(); });
afterEach(() => ai.clean());

test('the first sign-in registers Clip2Trip, checks the answer and saves the issued id', async () => {
  assert.deepEqual(await login(), { email: 'me@example.com' });
  const q = ai.visits[0]!;
  assert.equal(q.get('client_id'), 'dynamic_agent_client');
  assert.equal(q.get('agent_name_hint'), 'Clip2Trip');
  assert.match(q.get('ext_agent_host_id')!, /^urn:uuid:[0-9a-f-]{36}$/);
  assert.match(q.get('redirect_uri')!, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.equal(q.get('resource'), CHATGPT_API);
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.deepEqual(q.get('scope')!.split(' ').sort(), ['chatgpt.tokens.use.direct', 'email', 'offline_access', 'openid', 'profile', 'resource.invoke']);
  const form = ai.to(TOKEN_URL)[0]!.form;
  assert.deepEqual(Object.keys(form).sort(), ['client_id', 'code', 'code_verifier', 'grant_type', 'redirect_uri', 'resource']);
  assert.equal(form.client_id, 'oaiapp_1', 'the issued id, not the registration one');
  assert.equal(saved().client_id, 'oaiapp_1');
  assert.equal(saved().host_id, q.get('ext_agent_host_id'));
  assert.deepEqual(signedIn(opts()), { email: 'me@example.com' });
});

test('signing in again reuses the id, the host and the account; another account needs "other"', async () => {
  await login();
  await login();
  const [a, b] = ai.visits as [URLSearchParams, URLSearchParams];
  assert.equal(b.get('client_id'), 'oaiapp_1');
  assert.equal(b.get('agent_name_hint'), null);
  assert.ok(b.get('id_token_hint'));
  assert.ok(!/id_token_hint|login_hint|me%40/.test(ai.shown) && ai.shown.includes(b.get('state')!), 'the printed address has no account in it');
  assert.equal(b.get('ext_agent_host_id'), a.get('ext_agent_host_id'));
  for (const k of ['state', 'nonce', 'code_challenge']) assert.notEqual(a.get(k), b.get(k), `${k} is fresh`);
  const keep = saved();
  ai.sub = 'user-2';
  await assert.rejects(login(), /another ChatGPT account/);
  assert.deepEqual(saved(), keep, 'the saved sign-in is untouched');
  await login({ other: true });
  assert.equal(saved().subject, 'user-2');
});

test('first code refused (a real sign-in, 2026-12-20): signs in once more with the issued id', async () => {
  ai.refuseCodes = 1;
  const why: string[] = [];
  assert.deepEqual(await login({ onRetry: (w: string) => why.push(w) }), { email: 'me@example.com' });
  assert.match(why[0]!, /invalid_grant.*req_9/);
  assert.deepEqual(ai.visits.map((q) => q.get('client_id')), ['dynamic_agent_client', 'oaiapp_1']);
  assert.equal(ai.visits[1]!.get('agent_name_hint'), null);
  assert.equal(ai.visits[1]!.get('ext_agent_host_id'), ai.visits[0]!.get('ext_agent_host_id'));
  assert.notEqual(ai.visits[1]!.get('code_challenge'), ai.visits[0]!.get('code_challenge'));
});

test('refused twice: stops there, and the next run does not register again', async () => {
  ai.refuseCodes = 2;
  await assert.rejects(login(), /invalid_grant/);
  assert.equal(ai.visits.length, 2);
  assert.equal(signedIn(opts()), null);
  await login();
  assert.equal(ai.visits[2]!.get('client_id'), 'oaiapp_1');
  assert.ok(signedIn(opts()));
});

test('a sign-in answer that does not check out is refused and saves no tokens', async () => {
  const bad: [string, () => void, RegExp][] = [
    ['nonce', () => (ai.claims = { nonce: 'old' }), /nonce/],
    ['audience', () => (ai.claims = { aud: 'oaiapp_other' }), /audience/],
    ['issuer', () => (ai.claims = { iss: 'https://evil.example' }), /issuer/],
    ['expired', () => (ai.claims = { exp: 1000 }), /expired/],
    ['callback issuer', () => (ai.callback = { iss: 'https://evil.example' }), /did not come from OpenAI/],
    ['no issued id', () => (ai.callback = { client_id: undefined }), /registering/],
    ['declined', () => (ai.callback = { code: undefined, error: 'access_denied' }), /cancelled.*free ChatGPT account/],
  ];
  for (const [name, set, want] of bad) {
    ai.claims = {}; ai.callback = {};
    set();
    await assert.rejects(login(), want, name);
    assert.equal(signedIn(opts()), null, name);
    assert.equal(saved().access_token, undefined, name);
  }
  ai.claims = {}; ai.callback = {};
  const real = ai.fetch;
  ai.fetch = (async (u: string, i: RequestInit) => {
    const r = await real(u, i);
    if (u !== TOKEN_URL) return r;
    const j: any = await r.json();
    const [h, p, s] = j.id_token.split('.');
    const claims = { ...JSON.parse(Buffer.from(p, 'base64url').toString()), sub: 'somebody-else' };
    return Response.json({ ...j, id_token: [h, Buffer.from(JSON.stringify(claims)).toString('base64url'), s].join('.') });
  }) as typeof fetch;
  await assert.rejects(login(), /signature/);
  assert.equal(signedIn(opts()), null);
  assert.ok(ai.to(JWKS_URL).length);
});

test('a callback with another state is ignored; nobody signing in ends in a timeout', async () => {
  let status = 0;
  const wrong = async (address: string) => {
    const back = new URL(new URL(address).searchParams.get('redirect_uri')!);
    back.search = '?code=x&client_id=oaiapp_9&state=guess';
    status = (await fetch(back)).status;
  };
  await assert.rejects(login({ open: wrong, timeoutMs: 100 }), code('timeout'));
  assert.equal(status, 404);
  assert.equal(ai.to(TOKEN_URL).length, 0);
});

test('a port the browser would refuse is given back for another one', async (t) => {
  const real = Server.prototype.address;
  let asked = 0;
  // The system's first pick looks like 6000 (X11), one of the ports browsers refuse.
  t.mock.method(Server.prototype, 'address', function (this: Server) {
    return asked++ ? real.call(this) : { address: '127.0.0.1', family: 'IPv4', port: 6000 };
  });
  assert.deepEqual(await login(), { email: 'me@example.com' });
  assert.equal(asked, 2);
  assert.notEqual(new URL(ai.visits[0]!.get('redirect_uri')!).port, '6000');
});

test('without permission to use the plan: not usable, and the next sign-in asks for it', async () => {
  ai.scope = 'openid profile email';
  await assert.rejects(login(), /without permission/);
  assert.equal(signedIn(opts()), null);
  await assert.rejects(ask(), code('no_key'));
  ai.scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
  await login();
  assert.equal(ai.visits[1]!.get('prompt'), 'consent');
  assert.equal(ai.visits[1]!.get('client_id'), 'oaiapp_1');
  assert.ok(signedIn(opts()));
});

test('the token is refreshed once for calls at the same moment, and the new one is saved', async () => {
  await login();
  expire();
  const got = await Promise.all([accessToken(opts()), accessToken(opts()), accessToken(opts())]);
  assert.deepEqual(got, ['access-2', 'access-2', 'access-2']);
  const refreshes = ai.to(TOKEN_URL).slice(1);
  assert.equal(refreshes.length, 1);
  assert.deepEqual(refreshes[0]!.form, { grant_type: 'refresh_token', client_id: 'oaiapp_1', refresh_token: 'refresh-1', resource: CHATGPT_API });
  assert.equal(saved().refresh_token, 'refresh-2');
  assert.equal(await accessToken(opts()), 'access-2');
});

test('waits for another process that is refreshing, then uses its token', async () => {
  await login();
  expire();
  const { rmSync } = await import('node:fs');
  writeFileSync(`${ai.file}.lock`, 'other');
  setTimeout(() => {
    writeFileSync(ai.file, JSON.stringify({ ...saved(), access_token: 'theirs', refresh_token: 'theirs-r', expires_at: new Date(Date.now() + 3_600_000).toISOString() }));
    rmSync(`${ai.file}.lock`);
  }, 200);
  assert.equal(await accessToken(opts()), 'theirs');
  assert.equal(ai.to(TOKEN_URL).length, 1, 'only the sign-in itself');
});

test('an ended session asks for a new sign-in; a hiccup at OpenAI keeps it', async () => {
  await login();
  expire();
  ai.refresh = () => new Response('busy', { status: 503 });
  assert.equal(await accessToken(opts()), 'access-1', 'still valid for a second');
  assert.ok(signedIn(opts()));
  ai.refresh = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  await assert.rejects(accessToken(opts()), (e: any) => e.code === 'provider_auth' && /chatgpt-login/.test(e.message));
  assert.equal(signedIn(opts()), null);
  assert.equal(saved().client_id, 'oaiapp_1', 'kept for signing in again');
});

test('signing out ends the session at OpenAI and deletes the tokens', async () => {
  await login();
  assert.equal(await signOut(opts()), true);
  assert.deepEqual(ai.to(REVOKE_URL)[0]!.form, { token: 'refresh-1', token_type_hint: 'refresh_token', client_id: 'oaiapp_1' });
  assert.ok(!/access-|refresh-|eyJ/.test(readFileSync(ai.file, 'utf8')));
});

test('a question: streamed, not stored, only fields this route takes, to OpenAI only', async () => {
  await login();
  ai.respond = () => new Response(answered('{"places":[{"name":"Roys Peak"}]}'));
  const r = await ask({ maxTokens: 2000 });
  assert.deepEqual(r, { text: '{"places":[{"name":"Roys Peak"}]}', model: 'gpt-big', truncated: false });
  const c = ai.to(`${CHATGPT_API}/responses`)[0]!;
  assert.equal(c.auth, 'Bearer access-1');
  assert.deepEqual(c.body, {
    model: 'gpt-big',
    input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'data:image/jpeg;base64,AAAA' }, { type: 'input_text', text: 'JSON please' }] }],
    store: false,
    stream: true,
    text: { format: { type: 'json_object' } },
  });
  await ask({ tier: 'quick' });
  assert.equal(ai.calls.at(-1)!.body.model, 'gpt-luna');
});

test('JSON mode refused: asked again without it, and not tried again', async () => {
  await login();
  ai.respond = (b) => (b.text ? Response.json({ error: { code: 'subscription_sharing_unsupported_capability', param: 'text.format', message: 'not supported' } }, { status: 400 }) : new Response(answered('{}')));
  const p = provider(), q = { tier: 'default' as const, json: true, messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'x' }] }] };
  await p.chat(q);
  await p.chat(q);
  assert.deepEqual(ai.to(`${CHATGPT_API}/responses`).map((c) => !!c.body.text), [true, false, false]);
});

test('a refused token is replaced once, then the sign-in is the problem', async () => {
  await login();
  ai.respond = (_b, n) => (n === 1 ? Response.json({ detail: 'expired' }, { status: 401 }) : new Response(answered('{}')));
  await ask();
  assert.deepEqual(ai.to(`${CHATGPT_API}/responses`).map((c) => c.auth), ['Bearer access-1', 'Bearer access-2']);
  ai.respond = () => Response.json({ detail: 'no' }, { status: 401 });
  await assert.rejects(ask(), code('provider_auth'));
  assert.equal(ai.to(`${CHATGPT_API}/responses`).length, 4);
});

test("OpenAI's refusals become codes the map knows, before and during the stream", async () => {
  await login();
  const body = (c: string, status: number, param?: string) => () => Response.json({ error: { code: c, param, message: 'x' } }, { status });
  const cases: [() => Response, string][] = [
    [body('subscription_sharing_usage_limit_exceeded', 429), 'quota_exhausted'], // never rate_limited: the map would keep asking
    [body('subscription_sharing_user_not_eligible', 403), 'plan_unavailable'],
    [() => Response.json({ detail: 'region' }, { status: 403 }), 'plan_unavailable'],
    [body('subscription_sharing_usage_unavailable', 503), 'upstream_error'],
    [body('subscription_sharing_unsupported_capability', 400, 'model'), 'provider_config'],
    [body('subscription_sharing_unsupported_capability', 400, 'input[0].content[0]'), 'images_unavailable'],
    [() => new Response(sse({ type: 'response.output_text.delta', delta: '{"pl' }, { type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } })), 'quota_exhausted'],
    [() => new Response(sse({ type: 'response.output_text.delta', delta: '{"pl' })), 'upstream_error'], // broke off: not an answer
    [() => new Response(sse({ type: 'response.incomplete', response: { incomplete_details: { reason: 'content_filter' } } })), 'empty_completion'],
  ];
  for (const [r, want] of cases) {
    ai.respond = r;
    await assert.rejects(ask(), code(want), want);
  }
  ai.respond = () => Response.json({ detail: 'no' }, { status: 403, headers: { 'x-request-id': 'req_123' } });
  await assert.rejects(ask(), /\[request req_123\]/);
  assert.deepEqual(readStream(sse({ type: 'response.output_text.delta', delta: 'abc' }, { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } })), { text: 'abc', model: undefined, truncated: true });
});

test('models: what OpenAI wants shown, in its order; the image test works on this route', async () => {
  await login();
  assert.deepEqual((await chatgptModels(opts())).map((m) => m.id), ['gpt-big', 'gpt-luna']);
  ai.respond = () => new Response(answered('{"colour":"red"}'));
  const r = await probe(provider(), { tier: 'quick' });
  assert.ok(r.ok && r.vision && r.json);
});

test('not signed in: the map says to sign in, not that a key is missing', async () => {
  const info = (await aiInfo(provider()))!;
  assert.match(info.problem!, /Not signed in to ChatGPT.*npm run chatgpt-login/);
  assert.equal(info.name, 'ChatGPT');
  await login();
  assert.equal((await aiInfo(provider()))!.problem, undefined);
  assert.ok(!/access-|refresh-|me@example/.test(JSON.stringify(await aiInfo(provider()))));
});

test('setup: ChatGPT signs in, picks the account\'s models, tests them and writes .env without a token', async () => {
  process.env.CLIP2TRIP_CHATGPT_FILE = ai.file;
  try {
    ai.respond = () => new Response(answered('{"colour":"red"}'));
    const answers = ['3', '', ''], out: string[] = [], env: Record<string, string> = {};
    const next = async () => answers.shift() ?? '';
    const log = (t: string) => void out.push(t);
    const io: AiSetupIo = { ask: next, askSecret: next, yes: async (_q, d = true) => d, ok: log, todo: log, say: log, save: (v) => Object.assign(env, v), env: {}, check: false, fetch: ai.fetch, open: ai.open };
    assert.deepEqual(await aiStep(io), { done: true, provider: 'chatgpt' });
    assert.deepEqual(env, { LLM_PROVIDER: 'chatgpt', LLM_BASE_URL: '', LLM_API_KEY: '', LLM_MODEL: 'gpt-big', LLM_MODEL_QUICK: 'gpt-luna', LLM_VISION: 'yes' });
    assert.ok(!/access-|refresh-/.test(out.join('\n')));
  } finally {
    delete process.env.CLIP2TRIP_CHATGPT_FILE;
  }
});

test('secrets stay out of logs, and Windows opens the whole address', () => {
  const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.c2lnbmF0dXJl';
  assert.equal(redact(`got ${jwt} back`), 'got [token] back');
  assert.ok(!redact('https://x/?id_token_hint=abc&refresh_token=def&code_verifier=ghi').match(/abc|def|ghi/));
  const url = 'https://auth.openai.com/a?b=1&c=2';
  assert.deepEqual(openCommand(url, 'win32'), ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]);
});
