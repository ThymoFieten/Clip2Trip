import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { claudeCliProvider } from '../bench/claude-cli.js';
import { RED_JPEG, type LlmError, type Message } from '../lib/llm/index.js';
import { claudeCode } from '../lib/local/claude-code.js';
import { tempDir } from './helpers/tmp.js';

// Claude on a Claude plan, for npm run test-model: `claude -p` replaced by a program that answers as it does.
const fake = join(tempDir('fake-claude-'), 'claude.mjs');
writeFileSync(fake, `
let input = ''; for await (const c of process.stdin) input += c;
const lines = input.trim().split('\\n'), q = JSON.parse(lines[0]).message, text = q.content.find((p) => p.type === 'text').text;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const say = (t) => out({ type: 'assistant', message: { model: 'fake-' + process.argv[process.argv.indexOf('--model') + 1], content: [{ type: 'text', text: t }] } });
const result = (r, more = {}) => out({ type: 'result', subtype: 'success', is_error: false, result: r, usage: { input_tokens: 3, output_tokens: 7 }, ...more });
if (text === 'images') { const r = JSON.stringify({ lines: lines.length, images: q.content.filter((p) => p.type === 'image').map((p) => [p.source.media_type, p.source.data.length]), key: !!process.env.ANTHROPIC_API_KEY }); say(r); result(r); }
else if (text === 'none') { say('{"places": []}'); result('{"places": []}'); }
else if (text === 'continued') { say('{"places": ['); say(']}'); result(']}'); }
else if (text === 'split') { const b = Buffer.from(JSON.stringify({ type: 'result', result: '{"a":"浅草寺"}', usage: {} }) + '\\n'); const k = b.indexOf(0xe6) + 1; process.stdout.write(b.subarray(0, k)); await new Promise((r) => setTimeout(r, 200)); process.stdout.write(b.subarray(k)); }
else if (text === 'too long') { say('{"places": [1,'); result("API Error: Claude's response exceeded the 32000 output token maximum.", { is_error: true }); process.exitCode = 1; }
else if (text === 'signed out') { result('Not logged in · Please run /login', { is_error: true }); process.exitCode = 1; }
else setInterval(() => {}, 1000);
`);
const ask = (text: string, images = 0, o: object = {}, tier: 'quick' | 'default' = 'default') => {
  const content: Message['content'] = [...Array(images).fill({ type: 'image', mediaType: 'image/jpeg', data: RED_JPEG }), { type: 'text', text }];
  return claudeCliProvider('big', { quick: 'small', command: [process.execPath, fake], ...o }).chat({ tier, messages: [{ role: 'user', content }] });
};
const code = (c: string) => (e: unknown) => (e as LlmError).code === c;

test('claude -p: the images go with the question, on one line, and a key in the environment is not used', async () => {
  process.env.ANTHROPIC_API_KEY = 'fake-key';
  const r = await ask('images', 4).finally(() => delete process.env.ANTHROPIC_API_KEY);
  assert.deepEqual(JSON.parse(r.text), { lines: 1, images: Array(4).fill(['image/jpeg', RED_JPEG.length]), key: false });
  assert.deepEqual([r.model, r.truncated, r.usage], ['fake-big', false, { input: 3, output: 7 }]);
  assert.equal((await ask('images', 0, {}, 'quick')).model, 'fake-small');
  assert.equal((await claudeCliProvider().capabilities()).vision, true);
});

test('claude -p: short, continued, split and cut-off answers are read for what they are', async () => {
  const waits: string[] = [], onWait = (_ms: number, why: string) => void waits.push(why);
  const [none, cont, split, long] = await Promise.all([ask('none', 0, { onWait }), ask('continued'), ask('split'), ask('too long')]);
  assert.equal(none.text, '{"places": []}');
  assert.deepEqual(waits, [], 'a short answer is no usage limit');
  assert.deepEqual([cont.text, cont.truncated], ['{"places": []}', false], 'the CLI went on after the length limit');
  assert.equal(split.text, '{"a":"浅草寺"}');
  assert.deepEqual([long.text, long.truncated], ['{"places": [1,', true]);
});

test('claude -p: no answer in time, signed out, and not installed each have their own code', async () => {
  await Promise.all([
    assert.rejects(ask('hang', 0, { timeoutMs: 1500 }), code('timeout')),
    assert.rejects(ask('signed out'), code('provider_auth')),
    assert.rejects(ask('x', 0, { command: ['no-such-claude-here'] }), code('provider_config')),
  ]);
  assert.equal(await claudeCode('no-such-claude-here'), 'missing');
});
