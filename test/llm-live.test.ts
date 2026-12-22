import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createProvider, probe, readLlmConfig } from '../lib/llm/index.js';
import { BASE, slice } from './helpers/map-page.js';

// Optional live check against a real model: skipped unless LLM_LIVE=1 and LLM_PROVIDER (with its LLM_* settings)
// are set in the environment (npm test does not read .env). For example, with Ollama:
//   $env:LLM_LIVE='1'; $env:LLM_PROVIDER='ollama'; $env:LLM_MODEL='qwen2.5vl:3b'; node --import tsx --test test/llm-live.test.ts
// It runs the setup's image test, then the map's own reel prompt on a text-only reel, and checks the answer
// passes the map's evidence rules (artifact/map.html validateAnswer).
const env = process.env;
const live = env.LLM_LIVE === '1' && !!env.LLM_PROVIDER && env.LLM_PROVIDER !== 'claude';
const skip = live ? false : 'set LLM_LIVE=1 and LLM_PROVIDER (+ LLM_MODEL, LLM_API_KEY…) to run against a real model';

test('live: the model answers the image test', { skip, timeout: 900_000 }, async () => {
  const r = await probe(createProvider(readLlmConfig(env))!);
  console.error(`[live] ${JSON.stringify(r)}`);
  assert.equal(r.ok, true, r.error ?? "no answer");
});

test('live: the map\'s reel prompt gives an answer the map can pin', { skip, timeout: 900_000 }, async () => {
  const code =
    BASE + 'const senderName = () => "Tom";' +
    'const COUNTRIES = { NZ: 1 }; const countryAt = () => "NZ"; const inCountry = () => true; const countryName = (c) => c;' +
    slice('function buildPrompt(reel', '// Pack frames into contact sheets') +
    slice('// The answer as JSON (same tolerant', 'async function askClaude') +
    slice('// ---------- Geo match', '// ---------- end geo match') +
    slice('// ---------- Evidence', '// ---------- end evidence') +
    slice('function validateResult(r)', '// ---------- Geo match') +
    '; return { buildPrompt, parseAnswer, validateAnswer };';
  const page = new Function('locateAll', 'opInsertPins', 'opSetStatus', code)(null, null, null);
  const reel = { kind: 'ig_reel', caption: 'The most beautiful hike in New Zealand 😍\n📍 Roys Peak Track, Wanaka\nGo for sunrise!', note: null, transcript: null };
  const p = createProvider(readLlmConfig(env))!;
  const t0 = Date.now();
  const r = await p.chat({ tier: 'quick', json: true, messages: [{ role: 'user', content: [{ type: 'text', text: page.buildPrompt(reel, 0, false) }] }] });
  console.error(`[live] ${r.model} ${((Date.now() - t0) / 1000).toFixed(1)} s: ${r.text.slice(0, 400)}`);
  const v = page.validateAnswer(page.parseAnswer(r.text), reel, false);
  assert.ok(v.evidenced.length >= 1, `no place with checked evidence: ${r.text.slice(0, 300)}`);
  assert.match(v.evidenced[0].place_name + ' ' + (v.evidenced[0].search ?? ''), /roy/i);
});
