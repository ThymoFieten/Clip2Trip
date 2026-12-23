/**
 * The setup's "AI model" step (scripts/setup.ts): pick who reads the reels, test it with one tiny image call, and
 * write the LLM_* lines of .env. Questions and output go through `io`, so tests can answer them (test/llm-setup.test.ts).
 */
import { openUrl } from '../local/open-url.js';
import type { SetupIo } from '../local/prompt.js';
import { chatgptModels, type PlanModel } from './chatgpt.js';
import { signedIn, signIn, USAGE_URL } from './chatgpt-auth.js';
import { createProvider, probe, type ProbeResult } from './index.js';
import { guessVision, isLocalUrl, type LlmConfig, PROVIDERS, readLlmConfig } from './config.js';
import { getJson, trimSlash } from './http.js';
import { findModel, kindOf, type Listed, type ListedModel, listedProvider, listModels, newerModel, newestModels, PRICES, suggestModel } from './models.js';
import { ollamaModels } from './ollama.js';
import type { ProviderId } from './types.js';
import { errText } from '../local/util.js';

export interface AiSetupIo extends SetupIo {
  env: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  /** Opens the ChatGPT sign-in page (default: the system browser). */
  open?: (url: string) => void;
  /** Is the Claude desktop app on this computer? Without it the map cannot run with Claude. */
  claudeApp?: () => boolean;
  /** A key given to the test copy (npm run try) for this provider. */
  knownKey?: (id: ProviderId) => string | null;
}

interface AiStepResult {
  /** false = not finished (TODO printed). */
  done: boolean;
  provider: ProviderId;
  /** Not finished, but a model is chosen and saved: the other steps can go on. */
  goOn?: true;
}

interface Choice {
  id: ProviderId;
  text: string;
}
/** All in one list, so nobody has to guess that their model is possible; the two that suit most people come first. */
const CHOICES: Choice[] = [
  { id: 'claude', text: 'Claude, in the Claude desktop app. Needs that app and a paid Claude plan (Pro or higher); no key, no extra cost.' },
  { id: 'gemini', text: 'Google Gemini, with a free key.' },
  { id: 'chatgpt', text: 'ChatGPT, with your own paid ChatGPT plan: you sign in, no key (experimental)' },
  { id: 'ollama', text: 'A model on this computer, through Ollama: free, and the reels stay here (a few GB; slow without a good graphics card)' },
  { id: 'anthropic', text: 'Claude with an Anthropic API key (paid per use)' },
  { id: 'openai', text: 'An API key of OpenAI, OpenRouter, Groq, Together or another service, or the address of LM Studio or vLLM' },
];
const TRIES = 3;

/** A numbered question, asked again when the answer is none of the numbers. null = no usable answer. */
async function pick<T>(io: AiSetupIo, options: T[], def?: T): Promise<T | null> {
  for (let i = 0; i < TRIES; i++) {
    const a = await io.ask(`        Choose 1-${options.length}${def === undefined ? '' : ` (Enter = ${options.indexOf(def) + 1})`}: `);
    const got = a ? options[Number(a) - 1] : def;
    if (got !== undefined) return got;
    io.say(`Type a number from 1 to ${options.length}.`);
  }
  return null;
}

async function chooseProvider(io: AiSetupIo): Promise<ProviderId | null> {
  io.say('Who reads the reels and plans the days? You can change this later.');
  CHOICES.forEach((c, i) => io.say(`  ${i + 1}. ${c.text}`));
  io.say('With 2 to 6 the map opens in your browser.');
  return (await pick(io, CHOICES, CHOICES[0]))?.id ?? null;
}

/** Vision models worth suggesting for Ollama, smallest first (the first one pulled is the default). */
const OLLAMA_SUGGEST = ['qwen2.5vl:3b', 'qwen3-vl:4b', 'gemma3:4b', 'qwen2.5vl:7b', 'qwen3-vl:8b', 'llava:7b', 'granite3.2-vision', 'llama3.2-vision'];

export function probeLine(r: ProbeResult): string {
  return `${r.model} answered in ${r.seconds} s: ${r.vision ? 'reads images' : 'text only (caption, note and voiceover; no frames)'}, ${r.json ? 'JSON ok' : 'JSON not clean (the map reads it anyway)'}`;
}

/**
 * The image test for the model that reads each reel first (quick) and, when it is another one, for the bigger model
 * (retries and the planner). A free tier may allow only the small one, so each gets its own answer.
 */
async function testModels(c: LlmConfig, vision: boolean, f?: typeof fetch): Promise<{ first: ProbeResult; big: ProbeResult | null }> {
  const p = createProvider(c, f)!;
  const first = await probe(p, { vision, tier: 'quick' });
  const big = c.models.quick === c.models.default || (!first.ok && first.code !== 'quota_exhausted' && first.code !== 'provider_config') ? null : await probe(p, { vision, tier: 'default' });
  return { first, big };
}

/** Where each provider hands out keys, shown before the key question. */
const KEY_HELP: Partial<Record<ProviderId, string[]>> = {
  gemini: [
    'Get a key at https://aistudio.google.com/apikey (sign in with Google, Create API key; the free tier needs no card).',
    'What leaves this computer per reel: frames, caption, note, voiceover text. Google\'s terms: docs/ai-providers.md.',
  ],
  anthropic: ['Get a key at https://console.anthropic.com (paid per use).'],
};

/** The account's first model, and a small one for the first read of each reel (it uses less of the plan). */
export function pickPlanModels(models: PlanModel[]): { model: string; quick: string } {
  const model = models[0]?.id ?? '';
  return { model, quick: models.find((m) => /luna|mini|nano/i.test(m.id))?.id ?? model };
}

/**
 * Which model, from the provider's own list of today: the suggestion first, then the newest of each kind. Answers with
 * a number, a name, or Enter for the suggestion. Indented deeper than the first list, which scripts/try.ts renumbers.
 */
async function askModel(io: AiSetupIo, p: Listed, list: ListedModel[], suggest: string, quick?: string): Promise<string> {
  const ids = [suggest, ...newestModels(p, list).map((m) => m.id).filter((id) => id !== findModel(list, suggest)?.id)];
  io.say('Models you can use now:');
  ids.forEach((id, i) => io.say(`    ${i + 1}. ${id}${i ? '' : `   (suggested${quick && quick !== suggest ? `, with ${quick} for the first read of each reel` : ''})`}`));
  io.say(`    ${ids.length + 1}. Show all`);
  io.say(`A bigger or newer model can cost more: ${PRICES[p]}`);
  for (let i = 0; i < TRIES; i++) {
    const a = await io.ask('        Model (Enter = 1; a number or a name): ');
    if (!a) return suggest;
    if (a === String(ids.length + 1)) io.say(`All models: ${list.map((m) => m.id).join(', ')}`);
    else if (!/^\d+$/.test(a)) return a;
    else if (ids[Number(a) - 1]) return ids[Number(a) - 1]!;
    else io.say(`There is no ${a} in the list.`);
  }
  io.say(`Using ${suggest}.`);
  return suggest;
}

/** What the provider's list says about the saved models: gone, going away, or a newer one. Silent when it can't tell. */
async function modelNews(io: AiSetupIo, c: LlmConfig, failed: string[]): Promise<void> {
  const p = listedProvider(c), list = p && (await listModels(c, io.fetch));
  if (!p || !list) return;
  let news = false, newer = false;
  for (const id of new Set([c.models.default, c.models.quick])) {
    const m = findModel(list, id), next = newerModel(p, list, id);
    // Not in the list is no proof by itself (another name for the same model): only when it does not answer either.
    if (!m && failed.includes(id)) io.say(`${id} is not in ${PROVIDERS[p].label}'s list any more${next ? `; ${next} is its successor` : ''}.`);
    else if (m?.ends !== undefined) io.say(`${id} is going away${m.ends ? ` on ${m.ends}` : ''}${next ? `; ${next} is its successor` : ''}.`);
    else if (next) (newer = true), io.say(`There is a newer model than ${id}: ${next}.`);
    else continue;
    news = true;
  }
  if (newer) io.say(`You can keep yours. A newer one can cost more: ${PRICES[p]}`);
  if (news && io.check) io.say('To choose another model: npm run setup ai');
}

/** ChatGPT: sign in (or keep the saved sign-in) and list the account's models. null = not finished (TODO printed). */
async function chatgptAccount(io: AiSetupIo): Promise<PlanModel[] | null> {
  const auth = { fetch: io.fetch };
  try {
    const have = signedIn(auth);
    if (!have || !(await io.yes(`        Signed in to ChatGPT as ${have.email}. Keep it?`, true, true))) {
      io.say('Clip2Trip will use your own ChatGPT plan for reading reels and planning. What leaves this computer per reel: frames, caption, note, voiceover text.');
      await io.ask('        Press Enter to continue with ChatGPT in your browser: ');
      const who = await signIn({
        ...auth,
        other: !!have,
        onRetry: (why) => io.say(`${why}. OpenAI registered Clip2Trip but did not accept the first code, so your browser opens once more: sign in again there. If that page only offers an upgrade, choose Cancel: this plan cannot be used.`),
        open: (url, shown) => {
          io.say(`If the browser does not open by itself, open this address:\n${shown}`);
          (io.open ?? openUrl)(url);
        },
      });
      io.ok(`signed in as ${who.email}; you're using your ChatGPT plan`);
    }
    io.say(`See and limit what Clip2Trip uses: ${USAGE_URL}`);
    const models = await chatgptModels(auth);
    if (!models.length) io.todo('this ChatGPT account has no models for use in other apps; choose another AI model');
    return models.length ? models : null;
  } catch (e) {
    io.todo(`ChatGPT: ${errText(e)}`);
    return null;
  }
}

/** Claude reads the reels inside its desktop app: say so now, not after the work on the bot. */
async function claudeReady(io: AiSetupIo): Promise<AiStepResult | 'other'> {
  const there = () => !io.claudeApp || io.claudeApp();
  const missing = 'the Claude desktop app is not on this computer, and the map runs in it';
  if (!there() && !io.check) {
    io.say(`Careful: ${missing}.`);
    io.say('Install it from https://claude.ai/download, open it once and sign in.');
    for (let i = 0; i < TRIES && !there(); i++) {
      const a = await io.ask('        Press Enter when you have done that (or type "other" for another model, "later" to go on): ');
      if (/^o/i.test(a)) return 'other';
      if (/^l/i.test(a)) break;
    }
  }
  if (there()) return { done: true, provider: 'claude' };
  io.todo(`${missing}: https://claude.ai/download`);
  return { done: false, provider: 'claude', goOn: true };
}

/**
 * `only`: that provider with its default models; asks nothing but the key (the test instance, scripts/try.ts).
 * `change`: choose again, also when the saved model works (npm run setup ai).
 */
export async function aiStep(io: AiSetupIo, only?: ProviderId, change = false): Promise<AiStepResult> {
  let cfg;
  try {
    cfg = readLlmConfig(io.env);
  } catch (e) {
    if (io.check) return (io.todo(errText(e)), { done: false, provider: 'claude' });
    cfg = null;
  }
  const set = !!io.env.LLM_PROVIDER?.trim();

  if (io.check && !set) return (io.todo('not chosen yet: the AI model that reads the reels'), { done: false, provider: 'claude' });

  // Already chosen: test it; only a model that does not answer is asked about.
  const howToChange = () => { if (!io.check) io.say('(to change it: npm run setup ai)'); };
  if (!only && cfg && set && !change) {
    if (cfg.provider === 'claude') {
      io.ok('Claude in claude.ai reads the reels (LLM_PROVIDER=claude)');
      howToChange();
      const r = await claudeReady(io);
      if (r !== 'other') return r;
    } else {
      const { first: r, big } = await testModels(cfg, cfg.vision !== 'no', io.fetch);
      if (r.ok) io.ok(`${PROVIDERS[cfg.provider].label}: ${probeLine(r)}`);
      else io.todo(`${PROVIDERS[cfg.provider].label} (${cfg.models.quick}) does not answer: ${r.error}`);
      if (big && !big.ok) io.say(`The bigger model ${cfg.models.default} does not answer: ${big.error}`);
      await modelNews(io, cfg, [...(r.code === 'provider_config' ? [cfg.models.quick] : []), ...(big?.code === 'provider_config' ? [cfg.models.default] : [])]);
      if (io.check) return { done: r.ok, provider: cfg.provider };
      if (r.ok) return (howToChange(), { done: true, provider: cfg.provider });
      if (r.code === 'rate_limited' || r.code === 'quota_exhausted') return (io.say('Its limit is reached for now; that passes by itself.'), howToChange(), { done: true, provider: cfg.provider });
      if (!(await io.yes('        Set up the AI model again?', true))) return { done: false, provider: cfg.provider, goOn: true };
    }
  }
  if (io.check) return { done: false, provider: 'claude' };

  let id = only ?? (await chooseProvider(io));
  while (id === 'claude') {
    const r = await claudeReady(io);
    if (r !== 'other') {
      io.save({ LLM_PROVIDER: 'claude' });
      io.ok('Claude in claude.ai reads the reels');
      return r;
    }
    id = await chooseProvider(io);
  }
  if (!id) return (io.todo('no AI model chosen; run npm run setup again'), { done: false, provider: 'claude' });
  // A mistyped key or model: the same questions again, not the whole setup.
  for (let left = TRIES; ; left--) {
    const r = await configure(io, { id }, only, left > 1, left === TRIES);
    if (r !== 'again') return r;
  }
}

/** The questions of one provider, the test and the .env lines. 'again' = it did not answer and the person wants another try. */
async function configure(io: AiSetupIo, choice: { id: Exclude<ProviderId, 'claude'> }, only: ProviderId | undefined, mayRetry: boolean, firstTry: boolean): Promise<AiStepResult | 'again'> {
  const preset = PROVIDERS[choice.id];
  const values: Record<string, string> = { LLM_PROVIDER: choice.id };
  let base = preset.baseUrl;
  if (choice.id === 'openai' || choice.id === 'ollama') {
    if (choice.id === 'openai') io.say('Examples: https://api.openai.com/v1 · https://openrouter.ai/api/v1 · https://api.groq.com/openai/v1 · http://localhost:1234/v1 (LM Studio)');
    base = trimSlash((await io.ask(`        Address (Enter = ${preset.baseUrl}): `)) || preset.baseUrl);
    values.LLM_BASE_URL = base === preset.baseUrl ? '' : base;
  } else values.LLM_BASE_URL = '';

  let key = '';
  const local = isLocalUrl(base);
  if (preset.key && !(choice.id === 'openai' && local)) {
    const known = only || !firstTry ? null : io.knownKey?.(choice.id);
    if (known && (await io.yes('        Use the key you gave the sample map (npm run try)?', true))) key = known;
    else {
      for (const l of KEY_HELP[choice.id] ?? []) io.say(l);
      io.say('The key is saved in .env on this computer only. It never reaches the map page or the log.');
    }
    key ||= await io.askSecret('        API key (hidden: paste it and press Enter): ');
    if (!key) {
      if (only) io.say('No key: the map opens, but reads no reels. Add one later with npm run try key.');
      else io.todo('no key given; run npm run setup again when you have one');
      return { done: false, provider: choice.id };
    }
  } else if (choice.id === 'openai') key = await io.askSecret('        API key (hidden; Enter = none, fine for a local server): ');
  values.LLM_API_KEY = key;

  // The models there, to pick from (a short list; any name works).
  let suggest = preset.model, quick = preset.quick;
  if (choice.id === 'chatgpt') {
    const models = await chatgptAccount(io);
    if (!models) return { done: false, provider: choice.id };
    io.say(`Your models: ${models.map((m) => m.id).join(', ')}`);
    const pick = pickPlanModels(models);
    suggest = pick.model;
    quick = pick.quick === pick.model ? undefined : pick.quick;
  }
  // Gemini, Anthropic and OpenAI: what they have today. null = no list, then the names of config.ts.
  const from = { provider: choice.id, baseUrl: base, apiKey: key };
  const listed = listedProvider(from), list = listed && (await listModels(from, io.fetch));
  if (listed && list) {
    suggest = suggestModel(listed, list, preset.model);
    // Gone, with no newer one of its kind: the main model reads everything, not some other model that may cost more.
    if (quick && !findModel(list, quick)) quick = newerModel(listed, list, quick) ?? suggest;
  }
  const preferred = choice.id === 'chatgpt' || list ? suggest : preset.model; // the one the quick model belongs to
  if (!list) try {
    if (choice.id === 'ollama') {
      const have = await ollamaModels(base, io.fetch);
      const vision = OLLAMA_SUGGEST.find((m) => have.includes(m) || have.includes(m + ':latest'));
      if (have.length) io.say(`Ollama has: ${have.slice(0, 12).join(', ')}${have.length > 12 ? ', …' : ''}`);
      else io.say('Ollama has no models yet.');
      suggest = vision ?? have[0] ?? preset.model;
      if (!vision) io.say(`A small model that reads images: ollama pull ${OLLAMA_SUGGEST[0]}   (about 3 GB; qwen2.5vl:7b is better and needs ~6 GB)`);
    } else if (choice.id === 'openai') {
      const j = await getJson(trimSlash(base) + '/models', { headers: key ? { authorization: `Bearer ${key}` } : {}, timeoutMs: 10_000, fetch: io.fetch });
      const ids = (Array.isArray(j?.data) ? j.data : []).map((m: any) => String(m.id)).filter(Boolean);
      // Some lists say what a model takes (Groq: input_modalities, OpenRouter: architecture.input_modalities), else its name.
      const sees = new Set<string>((Array.isArray(j?.data) ? j.data : []).filter((m: any) => {
        const takes = m.input_modalities ?? m.architecture?.input_modalities;
        return Array.isArray(takes) ? takes.includes('image') : guessVision(String(m.id));
      }).map((m: any) => String(m.id)));
      const seeing = ids.filter((id: string) => sees.has(id));
      if (seeing.length) io.say(`Models there that read images: ${seeing.slice(0, 10).join(', ')}${seeing.length > 10 ? ', …' : ''}`);
      else if (ids.length) io.say(`Models there (none seems to read images): ${ids.slice(0, 10).join(', ')}${ids.length > 10 ? ', …' : ''}`);
      // The preset is OpenAI's own model: anywhere else suggest one that is there, a free one first.
      if (ids.length && !ids.includes(suggest)) suggest = seeing.find((id: string) => id.endsWith(':free')) ?? seeing[0] ?? ids[0];
    }
  } catch (e) {
    if (choice.id === 'ollama') io.say(`Ollama does not answer at ${base}. Install it from ollama.com and start it, then pull a model (ollama pull ${OLLAMA_SUGGEST[0]}).`);
  }
  if (only) values.LLM_MODEL = suggest;
  else if (listed && list) values.LLM_MODEL = await askModel(io, listed, list, suggest, quick);
  else values.LLM_MODEL = (await io.ask(`        Model (Enter = ${suggest}${quick ? `, with ${quick} for the first read of each reel` : ''}): `)) || suggest;
  // A newer model of the suggested kind keeps the small one for the first read: without it every reel costs more.
  const kind = (id: string) => listed && kindOf(listed, id)?.kind;
  const withQuick = !!quick && (values.LLM_MODEL === preferred || (!!list && quick !== preferred && !!kind(preferred) && kind(values.LLM_MODEL) === kind(preferred)));
  values.LLM_MODEL_QUICK = withQuick ? quick! : '';
  if (withQuick && values.LLM_MODEL !== preferred && quick !== preferred) io.say(`With ${quick} for the first read of each reel.`);

  io.say('Testing with a tiny image…');
  const test = readLlmConfig({ ...io.env, ...values, LLM_VISION: 'auto' });
  const { first, big } = await testModels(test, true, io.fetch);
  let r = first;
  if (big) {
    if (big.ok) io.ok(probeLine(big));
    if (first.ok && !big.ok) {
      io.say(`${test.models.default} does not answer (${big.error}). Using ${test.models.quick} for everything.`);
      values.LLM_MODEL = test.models.quick;
      values.LLM_MODEL_QUICK = '';
    } else if (big.ok && !first.ok) {
      io.say(`${test.models.quick} does not answer (${first.error}). Using ${test.models.default} for everything.`);
      values.LLM_MODEL_QUICK = test.models.default; // not empty: that means the default's own quick model (config.ts)
      r = big;
    }
  }
  if (!r.ok) {
    io.todo(`no answer: ${r.error}`);
    if (r.code === 'provider_auth' && choice.id !== 'chatgpt') io.say(`A new key can take a minute to start working. If you just made it, ${only || !mayRetry ? 'save it: it may work in a minute' : 'wait a minute and enter it again, or answer n to save it and go on'}.`);
    if (r.code === 'rate_limited' || r.code === 'quota_exhausted') io.say(choice.id === 'chatgpt' ? 'The sign-in works, but the plan\'s limit is reached for now. Save it and try again later.' : 'The key works, but its limit is reached for now. Save it and try again later.');
    const limited = r.code === 'rate_limited' || r.code === 'quota_exhausted'; // the key itself is fine
    if (!only && !limited && mayRetry && (await io.yes('        Try again (enter it once more)?', true))) return 'again';
    // A brand-new key is often refused for a minute: the test copy and the real one keep it unless told otherwise.
    const keep = limited || r.code === 'provider_auth';
    if (!(await io.yes('        Save these settings anyway?', keep))) return { done: false, provider: choice.id };
  } else io.ok(probeLine(r));
  values.LLM_VISION = r.ok ? (r.vision ? 'yes' : 'no') : '';
  io.save(values);
  io.ok(`saved to .env (LLM_PROVIDER=${choice.id}, LLM_MODEL=${values.LLM_MODEL})`);
  if (r.ok || (!only && (r.code === 'rate_limited' || r.code === 'quota_exhausted'))) return { done: true, provider: choice.id };
  if (only) return { done: false, provider: choice.id };
  io.say('Setup goes on. Run npm run setup again later: it tests the model once more.');
  return { done: false, provider: choice.id, goOn: true };
}
