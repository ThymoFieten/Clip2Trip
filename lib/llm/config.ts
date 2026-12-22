/**
 * Which model reads the reels, from .env (written by `npm run setup`, docs/ai-providers.md):
 *   LLM_PROVIDER     claude (default) | openai | ollama | gemini | anthropic | chatgpt
 *                    claude    = Claude in the claude.ai map artifact, on the viewer's own Claude plan (no key here)
 *                    openai    = any OpenAI-compatible endpoint: OpenAI, OpenRouter, Groq, Together, LM Studio, vLLM, …
 *                    ollama    = a local Ollama (free, nothing leaves the computer)
 *                    gemini    = Google Gemini through its OpenAI-compatible endpoint
 *                    anthropic = the Anthropic API (pay per use)
 *                    chatgpt   = your own ChatGPT plan, signed in with `npm run chatgpt-login` (no key; chatgpt-auth.ts)
 *   LLM_BASE_URL     the endpoint; each provider has a default
 *   LLM_MODEL        the model; LLM_MODEL_QUICK an optional cheaper one for the first read of each reel
 *   LLM_API_KEY      the key (not needed for Ollama or a local LM Studio/vLLM). Never sent to the page or the log.
 *   LLM_VISION       yes | no | auto (default): does the model take images. setup tests it and writes yes or no.
 *   LLM_MAX_IMAGES   contact sheets per call (default 4; Ollama and Groq 2)
 *   LLM_MAX_TOKENS   longest answer (default 4096; 16384 for Gemini, OpenAI and Anthropic, where thinking counts as answer)
 *   LLM_TIMEOUT_S    per call (default 180; Ollama 900, a laptop CPU is slow)
 *   LLM_NUM_CTX      Ollama context window (default 16384; Ollama's own default cuts long prompts off silently)
 */
import type { Capabilities, ProviderId, Tier } from './types.js';
import { errText } from '../local/util.js';

export interface LlmConfig {
  provider: ProviderId;
  baseUrl: string;
  models: Record<Tier, string>;
  apiKey: string | null;
  vision: 'yes' | 'no' | 'auto';
  maxImages: number;
  maxTokens: number;
  timeoutMs: number;
  numCtx: number;
}

// Default models checked on 2026-12-19 against the providers' own pages (docs/ai-providers.md lists them).
export const PROVIDERS: Record<Exclude<ProviderId, 'claude'>, { label: string; baseUrl: string; model: string; quick?: string; key: boolean }> = {
  openai: { label: 'OpenAI-compatible', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', key: true },
  ollama: { label: 'Ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5vl:3b', key: false },
  gemini: { label: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-helium', quick: 'gemini-3.5-flash-lite', key: true },
  anthropic: { label: 'Anthropic API', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-5-5', quick: 'claude-haiku-5-5', key: true },
  // No default model: each account has its own list and setup picks from it. The address is fixed (chatgpt-auth.ts).
  chatgpt: { label: 'ChatGPT plan', baseUrl: 'https://api.openai.com/v1', model: '', key: false },
};

const IDS = new Set<ProviderId>(['claude', 'openai', 'ollama', 'gemini', 'anthropic', 'chatgpt']);

export function readLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const v = (k: string) => env[k]?.trim() || '';
  const raw = (v('LLM_PROVIDER') || 'claude').toLowerCase() as ProviderId;
  if (!IDS.has(raw)) throw new Error(`LLM_PROVIDER=${raw} is not one of: ${[...IDS].join(', ')}`);
  const preset = raw === 'claude' ? null : PROVIDERS[raw];
  const model = v('LLM_MODEL') || preset?.model || '';
  const vis = v('LLM_VISION').toLowerCase();
  const num = (k: string, d: number) => {
    const n = Number(v(k));
    return v(k) && Number.isFinite(n) && n >= 0 ? n : d;
  };
  const ollama = raw === 'ollama';
  const baseUrl = ((raw !== 'chatgpt' && v('LLM_BASE_URL')) || preset?.baseUrl || '').replace(/\/+$/, '');
  // Groq takes 3 images, but counts each as 2,048 tokens and its free tier allows 7,000 a minute: 3 never fit.
  const fewImages = ollama || /\/\/api\.groq\.com/.test(baseUrl);
  return {
    provider: raw,
    baseUrl,
    models: { default: model, quick: v('LLM_MODEL_QUICK') || (model === preset?.model && preset?.quick) || model },
    apiKey: v('LLM_API_KEY') || null,
    vision: vis === 'yes' || vis === 'no' ? vis : 'auto',
    maxImages: Math.min(20, Math.floor(num('LLM_MAX_IMAGES', fewImages ? 2 : 4))),
    maxTokens: Math.max(256, Math.floor(num('LLM_MAX_TOKENS', raw === 'gemini' || raw === 'anthropic' || /\/\/api\.openai\.com/.test(baseUrl) ? 16_384 : 4096))),
    timeoutMs: num('LLM_TIMEOUT_S', ollama ? 900 : 180) * 1000,
    numCtx: num('LLM_NUM_CTX', 16384),
  };
}

/** Model names that take images, for LLM_VISION=auto when the endpoint cannot say (setup tests it for real instead). */
const VISION_NAMES = /gpt-4o|gpt-4\.1|gpt-[5-9]|\bo[134]\b|o[134]-|gemini|claude|vision|-vl|vl[:-]|qwen.*vl|llava|bakllava|pixtral|gemma-?[34]|qwen-?3\.[5-9]|nemotron.*omni|llama-?4|moondream|minicpm-v|granite.*vision|mistral-small-3|phi-?4-multimodal|internvl/i;
export const guessVision = (model: string) => VISION_NAMES.test(model);

export const isLocalUrl = (u: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(u);

/** The endpoint wants a key and there is none yet. */
export const keyMissing = (c: LlmConfig): boolean => c.provider !== 'claude' && PROVIDERS[c.provider].key && !c.apiKey && !isLocalUrl(c.baseUrl);

/** What the map calls the model inside a sentence: the family where one is known, else the model's own name. */
export function shortName(c: LlmConfig): string {
  if (c.provider === 'gemini') return 'Gemini';
  if (c.provider === 'anthropic') return 'Claude';
  if (c.provider === 'chatgpt') return 'ChatGPT';
  return c.models.default.split('/').pop()!.replace(/:(free|latest)$/, '') || 'The AI model';
}

/** Capabilities from the config alone (Ollama asks the model itself, see ollama.ts). */
export function configCapabilities(c: LlmConfig, vision: boolean): Capabilities {
  // Llama 3.2 Vision (mllama) takes one image per message.
  const max = /llama3\.2-vision|mllama/i.test(c.models.default) ? Math.min(1, c.maxImages) : c.maxImages;
  return { vision: vision && max > 0, maxImages: vision ? max : 0, maxImageBytes: 3_500_000, tools: false };
}

/** What may be shown about the AI setup (map Settings, server_info): never the key, only whether there is one. */
export function describeLlm(env: NodeJS.ProcessEnv = process.env) {
  try {
    const c = readLlmConfig(env);
    if (c.provider === 'claude') return { provider: 'claude', where: 'claude.ai artifact (sample, your Claude plan)' };
    return {
      provider: c.provider,
      label: PROVIDERS[c.provider].label,
      endpoint: c.baseUrl,
      model: c.models.default,
      quick_model: c.models.quick,
      vision: c.vision,
      max_images: c.maxImages,
      key: !!c.apiKey,
    };
  } catch (e) {
    return { provider: 'invalid', error: errText(e) };
  }
}
