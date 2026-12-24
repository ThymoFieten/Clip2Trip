/**
 * The AI layer: one small interface the map's reading and planning prompts go through, whatever model answers.
 * The map builds the prompts and checks the answers itself (artifact/src/reels: buildPrompt, validateAnswer,
 * checkEvidence, geomatch); a provider only turns {text, images} into text. That keeps the structured result the
 * same for every provider: the page checks a small model's answer exactly as it checks Claude's.
 */

/** Which model answers. `claude` = Claude inside the claude.ai artifact (the viewer's plan, through `sample`); the
 *  others are called by this computer's Clip2Trip server (`npm start`) with the user's own endpoint and key. */
export type ProviderId = 'claude' | 'openai' | 'ollama' | 'gemini' | 'anthropic' | 'chatgpt';

/** quick = cheap first read of a reel; default = the retry and the planner. Mapped to LLM_MODEL_QUICK / LLM_MODEL. */
export type Tier = 'quick' | 'default';

type Part = { type: 'text'; text: string } | { type: 'image'; mediaType: string; data: string /* base64 */ };

export interface Message {
  role: 'user' | 'assistant';
  content: Part[];
}

export interface ChatRequest {
  messages: Message[];
  tier: Tier;
  maxTokens?: number;
  /** Ask the model for a JSON object (every map prompt wants one). Endpoints that refuse it are asked again without. */
  json?: boolean;
  /** The answer's JSON schema, for endpoints that can enforce one; the others get `json` only. */
  schema?: { name: string; schema: Record<string, unknown> };
  signal?: AbortSignal;
}

export interface ChatResult {
  text: string;
  model: string;
  /** The answer hit the token limit. */
  truncated: boolean;
  /** Tokens, as the provider counted them (for the log and each reel's trace). */
  usage?: { input: number; output: number };
}

export interface Capabilities {
  /** Takes images (the reel's frames as contact sheets). False: the map sends caption, note and transcript only. */
  vision: boolean;
  /** Contact sheets per call (0 when no vision). Small local models do better with 1-2. */
  maxImages: number;
  maxImageBytes: number;
  /** Tool calls from the page (planner). Not offered by the standalone runtime yet: the planner's inline path is used. */
  tools: boolean;
}

export interface Provider {
  id: Exclude<ProviderId, 'claude'>;
  /** For people: "Ollama · qwen2.5vl:7b". */
  label: string;
  /** Short, for the middle of a sentence in the map, where it says "Claude" otherwise: "Gemini", "qwen2.5vl:7b". */
  name: string;
  models: Record<Tier, string>;
  /** This endpoint needs a key and .env has none: the map says so before any call. */
  keyMissing?: boolean;
  /** What to do about that when it is not a key in .env (ChatGPT: sign in). */
  problem?: string;
  chat(req: ChatRequest): Promise<ChatResult>;
  capabilities(): Promise<Capabilities>;
}

/**
 * Codes the map already understands (sampleCopy, STOP_CODES, RETRY_CODES in artifact/src/reels), plus its own, which
 * all stop a Process run: provider_auth (the key was refused), no_key (none set yet), provider_config (no such model,
 * wrong address), quota_exhausted (the day's or the plan's quota is gone: waiting a minute does not help),
 * plan_unavailable (this ChatGPT account may not use its plan in other apps).
 * refused: the model declined; asking the same again gives the same answer.
 * Two make the page ask again with fewer contact sheets: too_many_images (maxImages says how many it takes) and
 * request_too_large (one request is over the limit, so waiting never helps).
 */
type LlmErrorCode =
  | 'rate_limited'
  | 'quota_exhausted'
  | 'upstream_error'
  | 'images_unavailable'
  | 'too_many_images'
  | 'request_too_large'
  | 'cancelled'
  | 'empty_completion'
  | 'refused'
  | 'provider_auth'
  | 'no_key'
  | 'plan_unavailable'
  | 'provider_config'
  | 'timeout';

export class LlmError extends Error {
  constructor(
    public code: LlmErrorCode,
    message: string,
    public status?: number,
    public retryAfterMs?: number,
    /** too_many_images: how many the model does take. */
    public maxImages?: number,
    /** The longest answer (tokens) the endpoint allows, when it refused the request for that. */
    public maxOutput?: number,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

/** Token counts as a ChatResult carries them; nothing when the endpoint did not say. */
export const usageOf = (input: unknown, output: unknown): Pick<ChatResult, 'usage'> =>
  typeof input === 'number' && typeof output === 'number' ? { usage: { input, output } } : {};
