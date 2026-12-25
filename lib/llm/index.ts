import { anthropicProvider } from './anthropic.js';
import { chatgptProvider } from './chatgpt.js';
import { keyMissing, type LlmConfig, PROVIDERS, readLlmConfig } from './config.js';
import { ollamaProvider } from './ollama.js';
import { openaiProvider } from './openai.js';
import { LlmError, type Provider, type Tier } from './types.js';
import { errText } from '../local/util.js';

export * from './types.js';
export { describeLlm, isLocalUrl, keyMissing, PROVIDERS, readLlmConfig, type LlmConfig } from './config.js';

/** The configured provider, or null for `claude` (the map then reads reels inside claude.ai, not through this server). */
export function createProvider(c: LlmConfig = readLlmConfig(), fetchFn?: typeof fetch): Provider | null {
  const p = build(c, fetchFn);
  if (!p || !keyMissing(c)) return p;
  // No key yet: everything but reading works; a call says what is missing instead of going out without a key.
  const chat = async () => {
    throw new LlmError('no_key', `No API key for ${PROVIDERS[p.id].label} yet (LLM_API_KEY in .env).`);
  };
  return { ...p, chat, keyMissing: true };
}

/** Waits when the limit does not say how long (the map's own RATE_WAITS). */
const WAITS_MS = [20_000, 60_000, 60_000];

/**
 * A provider that waits out per-minute limits: up to three waits per call, as long as the endpoint asks (plus a
 * second). For scripts; in the map the browser runtime does the same, so the wait is visible and can be stopped.
 */
export function patient(p: Provider, o: { onWait?: (ms: number, e: LlmError) => void; sleep?: (ms: number) => Promise<void> } = {}): Provider {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return {
    ...p,
    async chat(req) {
      for (let i = 0; ; i++) {
        try {
          return await p.chat(req);
        } catch (e) {
          if (!(e instanceof LlmError) || e.code !== 'rate_limited' || i >= WAITS_MS.length || req.signal?.aborted) throw e;
          const ms = e.retryAfterMs === undefined ? WAITS_MS[i]! : e.retryAfterMs + 1000;
          o.onWait?.(ms, e);
          await sleep(ms);
        }
      }
    },
  };
}

function build(c: LlmConfig, fetchFn?: typeof fetch): Provider | null {
  switch (c.provider) {
    case 'claude':
      return null;
    case 'ollama':
      return ollamaProvider(c, fetchFn);
    case 'anthropic':
      return anthropicProvider(c, fetchFn);
    case 'chatgpt':
      return chatgptProvider(c, { fetch: fetchFn });
    case 'openai':
    case 'gemini':
      return openaiProvider(c, fetchFn);
  }
}

/** A 64×64 red JPEG (248 bytes): the setup's connection test asks the model which colour it is. */
export const RED_JPEG =
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgQEBMQExYWFhYWFhoYGhsbGxoaGhobGxsdHR0iIiIdHR0bGx0dICAiIiUmJSMjIiMmJigoKDAwLi44ODpFRVP/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAYHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAQABAAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AjQE42gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB/9k=';

/** Roomy on purpose: models that think spend part of it before the first word of the answer. */
const PROBE_TOKENS = 2000;

export interface ProbeResult {
  ok: boolean;
  /** The model read the test image (it said red). */
  vision: boolean;
  /** The answer was JSON. */
  json: boolean;
  model: string;
  seconds: number;
  error?: string;
  code?: string;
}

/**
 * One tiny call that proves the endpoint, the key, JSON output and (when vision is not 'no') image input:
 * "which colour is this image, as JSON". If the image call fails, a text-only call checks the rest.
 */
export async function probe(p: Provider, o: { vision?: boolean; tier?: Tier } = {}): Promise<ProbeResult> {
  const tier = o.tier ?? 'default';
  const t0 = Date.now();
  const done = (r: Omit<ProbeResult, 'seconds'>): ProbeResult => ({ ...r, seconds: Math.round((Date.now() - t0) / 100) / 10 });
  const fatal = new Set(['provider_auth', 'provider_config', 'plan_unavailable', 'no_key', 'rate_limited', 'quota_exhausted', 'cancelled']);
  const isJson = (t: string) => {
    try {
      return !!JSON.parse(t.trim().replace(/^```(?:json)?|```$/g, ''));
    } catch {
      return false;
    }
  };
  if (o.vision !== false) {
    try {
      const r = await p.chat({
        tier,
        json: true,
        maxTokens: PROBE_TOKENS,
        messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/jpeg', data: RED_JPEG }, { type: 'text', text: 'What colour is this image? Answer only with JSON like {"colour": "blue"}.' }] }],
      });
      if (/red|rood|rouge|rot\b|crimson|scarlet/i.test(r.text)) return done({ ok: true, vision: true, json: isJson(r.text), model: r.model });
    } catch (e) {
      if (e instanceof LlmError && fatal.has(e.code)) {
        return done({ ok: false, vision: false, json: false, model: p.models[tier], error: e.message, code: e.code });
      }
      // Anything else: maybe just no images. Try text only.
    }
  }
  try {
    const r = await p.chat({ tier, json: true, maxTokens: PROBE_TOKENS, messages: [{ role: 'user', content: [{ type: 'text', text: 'Answer only with JSON: {"ok": true}' }] }] });
    return done({ ok: true, vision: false, json: isJson(r.text), model: r.model });
  } catch (e) {
    return done({ ok: false, vision: false, json: false, model: p.models[tier], error: errText(e), code: e instanceof LlmError ? e.code : undefined });
  }
}
