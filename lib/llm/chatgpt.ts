/**
 * The user's own ChatGPT plan (signed in with chatgpt-auth.ts) through OpenAI's Responses API. This route differs from
 * an API key: every request must stream and not be stored, and it refuses max_output_tokens, temperature and system
 * messages (https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations).
 */
import { accessToken, type AuthOptions, CHATGPT_API, SIGN_IN_HINT, signedIn, USAGE_URL } from './chatgpt-auth.js';
import { configCapabilities, type LlmConfig, PROVIDERS, shortName } from './config.js';
import { bodyCode, httpError, request } from './http.js';
import { LlmError, usageOf } from './types.js';
import type { Capabilities, ChatRequest, ChatResult, Message, Provider } from './types.js';

/** What this route's own error codes mean for the map; null: not one of them. */
function planError(code: string, status?: number): LlmError | null {
  switch (code) {
    // Not rate_limited: the docs say to pause, and a limit of hours is not waited out by asking again in a minute.
    case 'subscription_sharing_usage_limit_exceeded':
      return new LlmError('quota_exhausted', `Your ChatGPT plan's limit (or the limit you set for Clip2Trip) is reached: ${USAGE_URL}`, status);
    case 'subscription_sharing_user_not_eligible':
      return new LlmError('plan_unavailable', 'This ChatGPT account or workspace may not use its plan in other apps. Choose another account or AI model.', status);
    case 'subscription_sharing_usage_unavailable':
    case 'subscription_sharing_user_unavailable':
      return new LlmError('upstream_error', 'ChatGPT could not check your plan just now. Try again in a moment.', status);
    case 'subscription_sharing_invalid_user':
    case 'chatpass_v2_scope_not_authorized':
    case 'chatpass_v2_invalid_authorization_context':
      return new LlmError('provider_auth', `ChatGPT did not accept the sign-in (${code}). ${SIGN_IN_HINT}`, status);
  }
  return null;
}

interface Answer {
  text: string;
  model?: string;
  truncated: boolean;
  usage?: { input_tokens?: number; output_tokens?: number };
}

/** Reads the event stream. Only response.completed (or an answer cut off at the length limit) counts as an answer. */
export function readStream(raw: string): Answer {
  let text = '';
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') continue;
    let e: any;
    try {
      e = JSON.parse(data);
    } catch {
      continue;
    }
    const res = e.response;
    if (e.type === 'response.output_text.delta') text += e.delta ?? '';
    else if (e.type === 'response.completed') return { text: text || outputText(res), model: res?.model, truncated: false, ...(res?.usage ? { usage: res.usage } : {}) };
    else if (e.type === 'response.incomplete') {
      const why = res?.incomplete_details?.reason;
      if (why === 'max_output_tokens') return { text: text || outputText(res), model: res?.model, truncated: true, ...(res?.usage ? { usage: res.usage } : {}) };
      throw new LlmError('empty_completion', `ChatGPT stopped halfway (${why ?? 'no reason given'})`);
    } else if (e.type === 'response.failed' || e.type === 'error') {
      const err = res?.error ?? e.error ?? e;
      const code = String(err?.code ?? '');
      if (code === 'rate_limit_exceeded') throw new LlmError('rate_limited', 'ChatGPT: rate limit');
      throw planError(code) ?? new LlmError('upstream_error', `ChatGPT had an error (${code || 'unknown'}): ${String(err?.message ?? '').slice(0, 200)}`);
    }
  }
  throw new LlmError('upstream_error', "ChatGPT's answer broke off before the end.");
}

const outputText = (res: any): string =>
  (Array.isArray(res?.output) ? res.output : [])
    .flatMap((i: any) => (i?.type === 'message' ? (i.content ?? []) : []))
    .map((c: any) => (c?.type === 'output_text' ? c.text : ''))
    .join('');

const toWire = (m: Message) => ({
  role: m.role,
  content: m.content.map((p) =>
    p.type === 'image'
      ? { type: 'input_image', image_url: `data:${p.mediaType};base64,${p.data}` }
      : { type: m.role === 'assistant' ? 'output_text' : 'input_text', text: p.text },
  ),
});

/** A call with the saved sign-in; a refused token is replaced once. */
async function call(path: string, body: unknown, auth: AuthOptions, o: { signal?: AbortSignal; timeoutMs: number }) {
  let rejected: string | undefined;
  for (;;) {
    const token = await accessToken(auth, rejected);
    const r = await request(
      CHATGPT_API + path,
      { method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body), headers: { authorization: `Bearer ${token}` } },
      { ...o, fetch: auth.fetch },
    );
    if (r.status !== 401 || rejected) return r;
    rejected = token;
  }
}

/** OpenAI's number for the request, which its support asks for. */
function withRequestId(e: unknown, headers: Headers): unknown {
  const id = headers.get('x-request-id');
  if (id && e instanceof LlmError) e.message += ` [request ${id}]`;
  return e;
}

function refusal(r: { status: number; raw: string; headers: Headers }, path: string): LlmError {
  return withRequestId(refusalOf(r, path), r.headers) as LlmError;
}

function refusalOf(r: { status: number; raw: string; headers: Headers }, path: string): LlmError {
  const known = planError(bodyCode(r.raw).code, r.status);
  if (known) return known;
  // No key is involved here: 401 is the sign-in, 403 a rule (the region, the workspace).
  if (r.status === 401) return new LlmError('provider_auth', `ChatGPT did not accept the sign-in. ${SIGN_IN_HINT}`, 401);
  const e = httpError(r.status, r.raw, r.headers, CHATGPT_API + path);
  if (r.status === 403) return new LlmError('plan_unavailable', e.message.replace('refused the key', 'does not allow this'), 403);
  return e;
}

export interface PlanModel {
  id: string;
  name: string;
}

/** The models this account may use, in OpenAI's own order. */
export async function chatgptModels(auth: AuthOptions = {}): Promise<PlanModel[]> {
  const r = await call('/models', undefined, auth, { timeoutMs: 20_000 });
  if (r.status !== 200) throw refusal(r, '/models');
  let j: any = null;
  try {
    j = JSON.parse(r.raw);
  } catch { /* an empty list */ }
  return (Array.isArray(j?.models) ? j.models : [])
    .filter((m: any) => m?.visibility === 'list' && m.slug)
    .map((m: any) => ({ id: String(m.slug), name: String(m.display_name ?? m.slug) }));
}

export function chatgptProvider(c: LlmConfig, auth: AuthOptions = {}): Provider {
  let jsonMode = true; // OpenAI's docs do not say whether this route takes it: dropped after one refusal
  return {
    id: 'chatgpt',
    label: `${PROVIDERS.chatgpt.label} · ${c.models.default || 'no model chosen'}`,
    name: shortName(c),
    models: c.models,
    ...(signedIn(auth) ? {} : { keyMissing: true, problem: `Not signed in to ChatGPT yet. ${SIGN_IN_HINT}` }),
    async capabilities(): Promise<Capabilities> {
      return configCapabilities(c, c.vision !== 'no');
    },
    async chat(req: ChatRequest): Promise<ChatResult> {
      const model = c.models[req.tier];
      if (!model) throw new LlmError('provider_config', 'No ChatGPT model chosen yet (LLM_MODEL in .env). Run npm run setup.');
      const images = req.messages.some((m) => m.content.some((p) => p.type === 'image'));
      for (;;) {
        const json = !!req.json && jsonMode;
        const body = { model, input: req.messages.map(toWire), store: false, stream: true, ...(json ? { text: { format: req.schema ? { type: 'json_schema', name: req.schema.name, schema: req.schema.schema, strict: true } : { type: 'json_object' } } } : {}) };
        const r = await call('/responses', body, auth, { signal: req.signal, timeoutMs: c.timeoutMs });
        if (r.status === 200) {
          let a: Answer;
          try {
            a = readStream(r.raw);
          } catch (e) {
            throw withRequestId(e, r.headers);
          }
          if (!a.text.trim()) throw new LlmError('empty_completion', `${model} gave an empty answer`);
          return { text: a.text, model: a.model || model, truncated: a.truncated, ...usageOf(a.usage?.input_tokens, a.usage?.output_tokens) };
        }
        const { param, message } = bodyCode(r.raw);
        if (r.status === 400 && json && (/^text\b/.test(param) || /text\.format|json_object/i.test(message))) {
          jsonMode = false;
          continue;
        }
        const e = refusal(r, '/responses');
        if (r.status === 400 && /^model\b/.test(param)) throw new LlmError('provider_config', e.message, 400);
        if (r.status === 400 && images && /^input\b|image/.test(param) && e.code === 'upstream_error') throw new LlmError('images_unavailable', e.message, 400);
        throw e;
      }
    },
  };
}
