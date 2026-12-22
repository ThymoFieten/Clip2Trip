import { redact } from '../local/diag.js';
import { LlmError } from './types.js';

interface CallOptions {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs: number;
  fetch?: typeof fetch;
}
interface Init {
  method: string;
  body?: string;
  headers?: Record<string, string>;
}

/** A request to a model endpoint: errors become LlmError codes, error text has secrets removed. */
export async function postJson(url: string, body: unknown, o: CallOptions): Promise<any> {
  return requestJson(url, { method: 'POST', body: JSON.stringify(body), headers: o.headers }, o);
}

export async function getJson(url: string, o: CallOptions): Promise<any> {
  return requestJson(url, { method: 'GET', headers: o.headers }, o);
}

async function requestJson(url: string, init: Init, o: CallOptions): Promise<any> {
  const { status, raw, headers } = await request(url, init, o);
  if (status < 200 || status > 299) throw httpError(status, raw, headers, url);
  try {
    return JSON.parse(raw);
  } catch {
    throw new LlmError('upstream_error', `${hostOf(url)} answered something that is not JSON`);
  }
}

/** One request, read to its end (an event stream too) within the timeout. Throws only when there is no whole answer. */
export async function request(url: string, init: Init, o: Omit<CallOptions, 'headers'>): Promise<{ status: number; raw: string; headers: Headers }> {
  const timeout = AbortSignal.timeout(o.timeoutMs);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  try {
    const res = await (o.fetch ?? fetch)(url, { ...init, headers: { 'content-type': 'application/json', ...init.headers }, signal });
    return { status: res.status, raw: await res.text(), headers: res.headers };
  } catch (e) {
    if (o.signal?.aborted) throw new LlmError('cancelled', 'Stopped.');
    if (timeout.aborted) throw new LlmError('timeout', `The model did not answer within ${Math.round(o.timeoutMs / 1000)} s (LLM_TIMEOUT_S).`);
    const why = e instanceof Error ? ((e.cause as Error | undefined)?.message ?? e.message) : String(e);
    throw new LlmError('upstream_error', `Could not reach ${hostOf(url)}: ${redact(why)}`);
  }
}

/** Longer waits than this are not a per-minute limit any more. */
const LONG_WAIT_MS = 10 * 60_000;

/**
 * How long a rate-limit answer asks to wait, in ms: the retry-after header (seconds or a date), else Gemini's
 * RetryInfo ("retryDelay": "34s"), else words in the message ("try again in 7m12.5s"), else a reset time in ms
 * (OpenRouter's X-RateLimit-Reset, as a header or inside the body). Undefined: it does not say.
 */
export function retryWait(body: string, headers?: Headers | null, now = Date.now()): number | undefined {
  const ra = headers?.get('retry-after')?.trim();
  if (ra) {
    const ms = /^[\d.]+$/.test(ra) ? Number(ra) * 1000 : Date.parse(ra) - now;
    if (Number.isFinite(ms)) return Math.max(0, Math.ceil(ms));
  }
  const text = body.slice(0, 20_000);
  const m = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(text);
  if (m) return Math.ceil(Number(m[1]) * 1000);
  const t = /(?:try again|retry) in\s+(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:([\d.]+)(ms|s))?/i.exec(text);
  if (t && (t[1] || t[2] || t[3])) return Math.ceil(Number(t[1] ?? 0) * 3_600_000 + Number(t[2] ?? 0) * 60_000 + Number(t[3] ?? 0) * (t[4] === 'ms' ? 1 : 1000));
  const reset = Number(headers?.get('x-ratelimit-reset') ?? /"X-RateLimit-Reset"\s*:\s*"?(\d{13})/i.exec(text)?.[1]);
  return reset > now && reset < now + 48 * 3_600_000 ? reset - now : undefined;
}

/**
 * A 429 that a short wait does not solve: the day's quota or the plan's credit is gone. No provider documents one
 * field for it, so this reads the signs they do send: Gemini's quotaId "…PerDay…", Groq's "requests per day (RPD)",
 * OpenRouter's "free-models-per-day", OpenAI's insufficient_quota, "limit: 0" (not in the free tier), or a long wait.
 */
export function isQuotaGone(body: string, headers?: Headers | null, waitMs = retryWait(body, headers)): boolean {
  if (/per[\s_-]?day|\bRPD\b|\bTPD\b|daily (?:limit|quota)|insufficient_quota|\blimit: 0\b/i.test(body)) return true;
  return waitMs !== undefined && waitMs > LONG_WAIT_MS;
}

/** What an HTTP error means for the map. */
export function httpError(status: number, body: string, headers: Headers | null, url: string): LlmError {
  const detail = redact(errorText(body)).slice(0, 300);
  const where = hostOf(url);
  if (status === 401 || status === 403) return new LlmError('provider_auth', `${where} refused the key (${status}): ${detail}`, status);
  // Over the limit all by itself (Groq's free tier: 413 "Request too large … Limit 7000, Requested 7292"): no wait helps.
  // The same for the answer (Groq free: "output tokens per minute (OTPM): Limit 1000, Requested 1171"): openai.ts asks
  // again for a shorter one. Not request_too_large, because fewer images would not help.
  const out = /request too large[\s\S]*output tokens[\s\S]*?limit:?\s*(\d+)/i.exec(detail);
  if (out && Number(out[1]) > 0) return new LlmError('upstream_error', `${where}: the answer could get longer than the limit (${detail})`, status, undefined, undefined, Number(out[1]));
  if (status === 413 || (status === 429 && /request too large/i.test(detail))) return new LlmError('request_too_large', `${where}: one request is over the limit (${detail})`, status);
  if (status === 429) {
    const wait = retryWait(body, headers);
    if (isQuotaGone(body, headers, wait)) return new LlmError('quota_exhausted', `${where}: the quota is used up (${detail})`, status, wait);
    return new LlmError('rate_limited', `${where}: rate limit (${detail})`, status, wait);
  }
  if (status === 402) return new LlmError('quota_exhausted', `${where}: no credit left (${detail})`, status);
  // Gemini answers a wrong key with 400 INVALID_ARGUMENT "API key not valid".
  if (status === 400 && /api[ _]key/i.test(detail)) return new LlmError('provider_auth', `${where} refused the key (${status}): ${detail}`, status);
  if (status === 404) return new LlmError('provider_config', `${where}: not found (${status}). Check the model name and LLM_BASE_URL. ${detail}`, status);
  if (status >= 500) return new LlmError('upstream_error', `${where} had an error (${status}): ${detail}`, status);
  // "This model supports up to 3 images" is a count, not a model without vision.
  const most = /(?:up to|at most|max(?:imum)?(?: of| is|:)?)\s+(\d+)\s+images?\b/i.exec(detail);
  if (most && Number(most[1]) > 0) return new LlmError('too_many_images', `${where}: ${detail}`, status, undefined, Number(most[1]));
  if (/image|vision|multimodal|modalit/i.test(detail)) return new LlmError('images_unavailable', `${where} does not take images with this model: ${detail}`, status);
  if (/model/i.test(detail) && /not (found|exist|support)|unknown|invalid/i.test(detail)) return new LlmError('provider_config', `${where}: ${detail}`, status);
  return new LlmError('upstream_error', `${where} refused the request (${status}): ${detail}`, status);
}

/** The machine-readable part of an error body ({error: {code, param, message}}); empty strings when it has none. */
export function bodyCode(body: string): { code: string; param: string; message: string } {
  let e: any;
  try {
    e = JSON.parse(body)?.error;
  } catch { /* not JSON */ }
  return { code: String(e?.code ?? ''), param: String(e?.param ?? ''), message: String(e?.message ?? '') };
}

/** The readable part of an error body ({error: {message}}, {error: "..."}, {message}, {detail} or plain text). */
function errorText(body: string): string {
  try {
    const j = JSON.parse(body);
    const e = Array.isArray(j) ? j[0]?.error : j.error;
    return String((typeof e === 'string' ? e : e?.message) ?? j.message ?? (typeof j.detail === 'string' ? j.detail : undefined) ?? body);
  } catch {
    return body.replace(/\s+/g, ' ').trim();
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the model server';
  }
}

export const trimSlash = (u: string) => u.replace(/\/+$/, '');
