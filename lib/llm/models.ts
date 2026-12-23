/**
 * The models a provider has today, from its own list, for the three that setup names a default model for: Gemini, the
 * Anthropic API and OpenAI. Setup offers the newest of each kind; `npm run setup check` says when the chosen one is
 * old, going away or gone. Nothing is ever switched by itself: a newer model can cost more or answer differently.
 *
 * What the lists say differs. Anthropic: images, release and end dates. OpenAI: only an end date. Gemini: neither. So
 * "newest" is read from the version number in the name, and setup's image test has the last word.
 */
import type { LlmConfig } from './config.js';
import { getJson, trimSlash } from './http.js';

export type Listed = 'gemini' | 'anthropic' | 'openai';

export interface ListedModel {
  id: string;
  /** False only when the list itself says that it takes no images. */
  sees: boolean;
  /** It is going away: the day it stops (2027-03-01), or '' when the list names no day. */
  ends?: string;
}

export const PRICES: Record<Listed, string> = {
  gemini: 'https://aistudio.google.com/docs/pricing',
  anthropic: 'https://platform.claude.com/docs/en/about-claude/pricing',
  openai: 'https://developers.openai.com/api/docs/pricing',
};

type Source = Pick<LlmConfig, 'provider' | 'baseUrl' | 'apiKey'>;

/** Which of the three lists this is; null for every other service and for a model on this computer. */
export function listedProvider(c: Source): Listed | null {
  if (c.provider === 'gemini' || c.provider === 'anthropic') return c.provider;
  return c.provider === 'openai' && /^https:\/\/api\.openai\.com(\/|$)/.test(c.baseUrl) ? 'openai' : null;
}

/** Models that cannot read a reel: they make pictures, sound or number lists. */
const OTHER_WORK = /embed|whisper|transcribe|tts|audio|realtime|live|image|imagen|dall-e|sora|veo|lyria|moderation|computer-use|robotics/i;

/** The provider's list, or null when it cannot be had (no key, no internet, an unknown answer): then nothing is said. */
export async function listModels(c: Source, fetchFn?: typeof fetch): Promise<ListedModel[] | null> {
  const p = listedProvider(c);
  if (!p || !c.apiKey) return null;
  const base = trimSlash(c.baseUrl);
  const get = (url: string, headers: Record<string, string>) => getJson(url, { headers, timeoutMs: 10_000, fetch: fetchFn });
  const day = (v: unknown) => (typeof v === 'string' ? v.slice(0, 10) : '');
  const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
  let models: ListedModel[];
  try {
    if (p === 'gemini') {
      // Google's own list, not the OpenAI-style one: only this one says which models can chat.
      const j = await get(`${base.replace(/\/openai$/, '')}/models?pageSize=1000`, { 'x-goog-api-key': c.apiKey });
      models = arr(j?.models)
        .filter((m) => arr(m?.supportedGenerationMethods).includes('generateContent'))
        .map((m) => ({ id: String(m.name ?? '').replace(/^models\//, ''), sees: true }));
    } else if (p === 'anthropic') {
      const j = await get(`${base}/v1/models?limit=1000`, { 'anthropic-version': '2023-06-01', 'x-api-key': c.apiKey });
      models = arr(j?.data).map((m) => ({
        id: String(m?.id ?? ''),
        sees: m?.capabilities?.image_input?.supported !== false,
        ...(m?.retires_at || (m?.lifecycle && m.lifecycle !== 'active') ? { ends: day(m.retires_at) } : {}),
      }));
    } else {
      const j = await get(`${base}/models`, { authorization: `Bearer ${c.apiKey}` });
      models = arr(j?.data).map((m) => ({ id: String(m?.id ?? ''), sees: true, ...(m?.shutdown_date ? { ends: day(m.shutdown_date) } : {}) }));
    }
  } catch {
    return null;
  }
  models = models.filter((m) => m.id && !OTHER_WORK.test(m.id));
  return models.length ? models : null;
}

/** claude-haiku-4-5-20251001 and gpt-5.5-2026-04-23 are the same models as the names without the day. */
const undated = (id: string) => id.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/, '');

/** This model in the list, also when the list only has it with a day behind the name. */
export const findModel = (list: ListedModel[], id: string) => list.find((m) => m.id === id) ?? list.find((m) => undated(m.id) === id);

/**
 * The kind of a model (sonnet, flash-lite, mini) and its version, read from its name. null = a name this does not know:
 * such a model is never called the newest, it is only in the whole list. Previews are left out on purpose.
 */
export function kindOf(p: Listed, id: string): { kind: string; version: number } | null {
  const n = undated(id);
  // Two parts as one number: 5-10 is newer than 5-9.
  const v = (major: string, minor = '0') => Number(major) * 1000 + Number(minor);
  let m: RegExpExecArray | null;
  if (p === 'anthropic') return (m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?$/.exec(n)) !== null ? { kind: m[1]!, version: v(m[2]!, m[3]) } : null;
  if (p === 'openai') return (m = /^gpt-(\d+)(?:\.(\d+))?(?:-([a-z]+))?$/.exec(n)) !== null ? { kind: m[3] ?? '', version: v(m[1]!, m[2]) } : null;
  if ((m = /^gemini-(\d+)(?:\.(\d+))?-(pro|flash|flash-lite)$/.exec(n)) !== null) return { kind: m[3]!, version: v(m[1]!, m[2]) };
  return (m = /^gemini-([a-z]+)$/.exec(n)) !== null ? { kind: m[1]!, version: 0 } : null; // gemini-helium: a name without a number
}

const usable = (m: ListedModel) => m.sees && m.ends === undefined;

/** The newest model of each kind that reads images and is not going away, newest first. */
export function newestModels(p: Listed, list: ListedModel[]): ListedModel[] {
  const best = new Map<string, { m: ListedModel; version: number }>();
  for (const m of list.filter(usable)) {
    const k = kindOf(p, m.id), had = k && best.get(k.kind);
    // The same model with and without a day behind it: the short name.
    if (k && (!had || k.version > had.version || (k.version === had.version && m.id.length < had.m.id.length))) best.set(k.kind, { m, version: k.version });
  }
  let all = [...best.values()];
  // OpenAI keeps old kinds for years (gpt-4-turbo): only those of its newest generation.
  const top = Math.max(0, ...all.map((x) => Math.floor(x.version / 1000)));
  if (p === 'openai') all = all.filter((x) => Math.floor(x.version / 1000) === top);
  return all.sort((a, b) => b.version - a.version).map((x) => x.m);
}

/** A newer model of the same kind, or null. */
export function newerModel(p: Listed, list: ListedModel[], id: string): string | null {
  const mine = kindOf(p, id);
  if (!mine) return null;
  const top = newestModels(p, list).find((m) => kindOf(p, m.id)!.kind === mine.kind);
  return top && kindOf(p, top.id)!.version > mine.version ? top.id : null;
}

/** The model to suggest: the default of config.ts while the list has it, else the newest of its kind, else any. */
export function suggestModel(p: Listed, list: ListedModel[], preset: string): string {
  const have = findModel(list, preset);
  if (have && usable(have)) return preset;
  const best = newestModels(p, list);
  return (newerModel(p, list, preset) ?? best.find((m) => kindOf(p, m.id)!.kind === kindOf(p, preset)?.kind)?.id ?? best[0]?.id) || preset;
}
