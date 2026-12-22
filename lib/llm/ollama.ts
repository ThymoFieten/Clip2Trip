/**
 * A local Ollama (ollama.com), through its native API rather than its OpenAI-compatible one, for two reasons:
 *   - the context window (options.num_ctx): Ollama's default is small and cuts a long prompt off without saying so,
 *     and a reel prompt with caption, transcript and a few contact sheets is long;
 *   - /api/show says whether the model takes images, so LLM_VISION=auto is reliable here.
 */
import { configCapabilities, guessVision, type LlmConfig, shortName } from './config.js';
import { getJson, postJson, trimSlash } from './http.js';
import { LlmError, usageOf } from './types.js';
import type { Capabilities, ChatRequest, ChatResult, Provider } from './types.js';

export function ollamaProvider(c: LlmConfig, fetchFn?: typeof fetch): Provider {
  const base = trimSlash(c.baseUrl);
  let caps: Promise<Capabilities> | null = null;

  async function askModel(): Promise<Capabilities> {
    if (c.vision !== 'auto') return configCapabilities(c, c.vision === 'yes');
    try {
      const j = await postJson(base + '/api/show', { model: c.models.default }, { timeoutMs: 15_000, fetch: fetchFn });
      // Newer Ollama lists capabilities; older builds only show a projector (the vision part) in projector_info.
      const vision = Array.isArray(j?.capabilities) ? j.capabilities.includes('vision') : !!j?.projector_info || guessVision(c.models.default);
      return configCapabilities(c, vision);
    } catch (e) {
      if (e instanceof LlmError && e.code === 'provider_config') throw e; // the model is not pulled: say so
      return configCapabilities(c, guessVision(c.models.default));
    }
  }

  return {
    id: 'ollama',
    label: `Ollama · ${c.models.default}`,
    name: shortName(c),
    models: c.models,
    capabilities() {
      caps ??= askModel().catch((e) => {
        caps = null; // ask again next time (Ollama may not have been running yet)
        throw e;
      });
      return caps;
    },
    async chat(req: ChatRequest): Promise<ChatResult> {
      const model = c.models[req.tier];
      const messages = req.messages.map((m) => {
        const images = m.content.filter((p) => p.type === 'image').map((p) => (p as { data: string }).data);
        return { role: m.role, content: m.content.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n\n'), ...(images.length ? { images } : {}) };
      });
      const j = await postJson(
        base + '/api/chat',
        {
          model,
          messages,
          stream: false,
          ...(req.schema ? { format: req.schema.schema } : req.json ? { format: 'json' } : {}),
          options: { num_ctx: c.numCtx, num_predict: req.maxTokens ?? c.maxTokens, temperature: 0.2 },
          keep_alive: '10m',
        },
        { signal: req.signal, timeoutMs: c.timeoutMs, fetch: fetchFn },
      );
      const text = String(j?.message?.content ?? '');
      if (!text.trim()) throw new LlmError('empty_completion', `${model} gave an empty answer`);
      return { text, model: j.model || model, truncated: j.done_reason === 'length', ...usageOf(j.prompt_eval_count, j.eval_count) };
    },
  };
}

/** The models Ollama has pulled (for setup's list). */
export async function ollamaModels(baseUrl: string, fetchFn?: typeof fetch): Promise<string[]> {
  const j = await getJson(trimSlash(baseUrl) + '/api/tags', { timeoutMs: 5000, fetch: fetchFn });
  return (Array.isArray(j?.models) ? j.models : []).map((m: any) => String(m.name)).filter(Boolean);
}
