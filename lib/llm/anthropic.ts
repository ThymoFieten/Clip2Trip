/** The Anthropic Messages API, for people who would rather pay per use than run the map inside claude.ai. */
import { configCapabilities, type LlmConfig, PROVIDERS, shortName } from './config.js';
import { postJson, trimSlash } from './http.js';
import { LlmError, usageOf } from './types.js';
import type { Capabilities, ChatRequest, ChatResult, Message, Provider } from './types.js';

export function anthropicProvider(c: LlmConfig, fetchFn?: typeof fetch): Provider {
  const url = trimSlash(c.baseUrl) + '/v1/messages';
  const headers: Record<string, string> = { 'anthropic-version': '2023-06-01', ...(c.apiKey ? { 'x-api-key': c.apiKey } : {}) };
  let schemaOk = true; // dropped after one refusal of the schema itself
  const toWire = (m: Message) => ({
    role: m.role,
    content: m.content.map((p) =>
      p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } },
    ),
  });
  return {
    id: 'anthropic',
    label: `${PROVIDERS.anthropic.label} · ${c.models.default}`,
    name: shortName(c),
    models: c.models,
    async capabilities(): Promise<Capabilities> {
      return configCapabilities(c, c.vision !== 'no'); // every current Claude model reads images
    },
    async chat(req: ChatRequest): Promise<ChatResult> {
      const model = c.models[req.tier];
      const ask = (schema: boolean) =>
        postJson(
          url,
          {
            model,
            max_tokens: req.maxTokens ?? c.maxTokens,
            messages: req.messages.map(toWire),
            ...(schema ? { output_config: { format: { type: 'json_schema', schema: req.schema!.schema } } } : {}),
          },
          { headers, signal: req.signal, timeoutMs: c.timeoutMs, fetch: fetchFn },
        );
      const j = await ask(!!req.schema && schemaOk).catch((e) => {
        if (!req.schema || !schemaOk || !(e instanceof LlmError) || e.status !== 400 || !/output_config|schema|format/i.test(e.message)) throw e;
        schemaOk = false;
        return ask(false);
      });
      if (j?.stop_reason === 'refusal') throw new LlmError('refused', `${model} declined this request`);
      const text = (Array.isArray(j?.content) ? j.content : []).filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('');
      if (!text.trim()) throw new LlmError('empty_completion', `${model} gave an empty answer`);
      return { text, model: j.model || model, truncated: j.stop_reason === 'max_tokens', ...usageOf(j.usage?.input_tokens, j.usage?.output_tokens) };
    },
  };
}
