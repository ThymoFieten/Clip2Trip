/**
 * Any OpenAI-compatible chat completions endpoint: OpenAI, OpenRouter, Groq, Together, LM Studio, vLLM, and Gemini
 * (generativelanguage.googleapis.com/v1beta/openai). One wire format for all of them; Gemini's native API would give
 * nothing the map needs.
 */
import { configCapabilities, guessVision, type LlmConfig, PROVIDERS, shortName } from './config.js';
import { LlmError, usageOf } from './types.js';
import { postJson, trimSlash } from './http.js';
import type { Capabilities, ChatRequest, ChatResult, Message, Provider } from './types.js';

export function openaiProvider(c: LlmConfig, fetchFn?: typeof fetch): Provider {
  const id = c.provider === 'gemini' ? 'gemini' : 'openai';
  const url = trimSlash(c.baseUrl) + '/chat/completions';
  const headers: Record<string, string> = c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {};
  // "Compatible" differs per server and model: older LM Studio and vLLM builds refuse response_format, OpenAI's
  // reasoning models want max_completion_tokens and no temperature. A 400 that names one of these is answered by
  // asking again without it, and that is remembered. Gemini deprecated temperature, so it never gets one.
  // Groq's strict json_schema drops the minus sign of every number (qwen3.8-27b, 2026-12-20: Lisbon came back at
  // lng 9.14, Queenstown NZ at lat 45.03; the same question in plain JSON mode was right), so every pin west of
  // Greenwich or south of the equator fell outside its country. It gets plain JSON mode.
  const drop = new Set<string>([...(id === 'gemini' ? ['temperature'] : []), ...(/\/\/api\.groq\.com/.test(c.baseUrl) ? ['json_schema'] : [])]);
  const shape = (o: { model: string; messages: unknown; max: number; json: boolean; schema?: ChatRequest['schema'] }) => ({
    model: o.model,
    messages: o.messages,
    [drop.has('max_tokens') ? 'max_completion_tokens' : 'max_tokens']: o.max,
    ...(drop.has('temperature') ? {} : { temperature: 0.2 }),
    ...(o.schema && !drop.has('json_schema')
      ? { response_format: { type: 'json_schema', json_schema: { name: o.schema.name, strict: true, schema: o.schema.schema } } }
      : o.json && !drop.has('response_format') ? { response_format: { type: 'json_object' } } : {}),
  });
  const refused = (m: string): string | null =>
    !drop.has('max_tokens') && /max_tokens|max_completion_tokens/i.test(m) ? 'max_tokens'
    : !drop.has('temperature') && /temperature/i.test(m) ? 'temperature'
    : !drop.has('response_format') && /response_format|json/i.test(m) ? 'response_format'
    : null;

  let maxOutput = Infinity; // learned from a refusal, kept for the next calls

  const toWire = (m: Message) => ({
    role: m.role,
    content: m.content.map((p) =>
      p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.data}` } },
    ),
  });

  return {
    id,
    label: `${PROVIDERS[id].label} · ${c.models.default}`,
    name: shortName(c),
    models: c.models,
    async capabilities(): Promise<Capabilities> {
      return configCapabilities(c, c.vision === 'yes' || (c.vision === 'auto' && guessVision(c.models.default)));
    },
    async chat(req: ChatRequest): Promise<ChatResult> {
      const model = c.models[req.tier];
      const ask = { model, messages: req.messages.map(toWire), max: req.maxTokens ?? c.maxTokens, json: !!req.json, schema: req.schema };
      let j: any;
      for (;;) {
        const body = shape({ ...ask, max: Math.min(ask.max, maxOutput) });
        try {
          j = await postJson(url, body, { headers, signal: req.signal, timeoutMs: c.timeoutMs, fetch: fetchFn });
          break;
        } catch (e) {
          if (e instanceof LlmError && e.maxOutput && e.maxOutput < Math.min(ask.max, maxOutput)) {
            maxOutput = e.maxOutput;
            continue;
          }
          // A schema the endpoint doesn't take (any 400 or 422 while one was sent): plain JSON from then on.
          if (e instanceof LlmError && (e.status === 400 || e.status === 422) && ask.schema && !drop.has('json_schema') && /schema|response_format|json|strict/i.test(e.message)) {
            drop.add('json_schema');
            continue;
          }
          const what = e instanceof LlmError && e.status === 400 ? refused(e.message) : null;
          if (!what || !(what in body)) throw e;
          drop.add(what);
        }
      }
      const choice = j?.choices?.[0];
      if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') throw new LlmError('refused', `${model} declined this request`);
      const content = choice?.message?.content;
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((x: any) => x?.text ?? '').join('') : '';
      if (!text.trim()) throw new LlmError('empty_completion', `${model} gave an empty answer${choice?.finish_reason ? ` (${choice.finish_reason})` : ''}`);
      return { text, model: j.model || model, truncated: choice?.finish_reason === 'length', ...usageOf(j.usage?.prompt_tokens, j.usage?.completion_tokens) };
    },
  };
}
