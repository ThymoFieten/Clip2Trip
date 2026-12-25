/**
 * Claude through the Claude Code CLI (`claude -p`), billed to the signed-in Claude plan, for npm run test-model only.
 * It stands in for what the map gets in claude.ai through `sample`: one question (text and images) in, text out, no tools,
 * no project files (it runs in an empty temp folder with every tool off and none of your settings or hooks; the CLI still
 * adds ~1,000 tokens of its own), no JSON schema. An API key in the environment is taken out: that would be billed instead.
 * Needs `claude` on the PATH and signed in (`claude auth login`). A usage limit that is hit doesn't always fail: the
 * CLI can return an empty "success" instead, so that counts as a limit too; then it waits for the reset and asks again.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LlmError, type Message, type Provider } from '../lib/llm/types.js';

const SYSTEM = 'You are the assistant inside a travel map app: you find the places in travel reels and plan trips. Answer exactly in the format the message asks for.';

/** Share of the plan's weekly limit in use, as the last answer told (null = not told). */
export let weekUsed: number | null = null;

/** What the CLI says when it gave up on an answer that kept running into the length limit. */
const TOO_LONG = /output token maximum/i;

interface Run { text: string; error: string | null; timedOut: boolean; blockedUntil: number | null; usage: { input: number; output: number }; model: string }

/** One line of the CLI's stream-json input: the question as the Messages API takes it. */
function inputLine(messages: Message[]): string {
  const content = messages.flatMap((m) => m.content.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } })));
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
}

interface Ask { command: string[]; env: NodeJS.ProcessEnv; messages: Message[]; model: string; cwd: string; timeoutMs: number; signal?: AbortSignal }
function once({ command, env, messages, model, cwd, timeoutMs, signal }: Ask): Promise<Run> {
  return new Promise((resolve, reject) => {
    const args = [...command.slice(1), '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--setting-sources=', '--model', model, '--system-prompt', SYSTEM];
    const child = spawn(command[0]!, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], signal, windowsHide: true });
    let buf = '', err = '', said = '';
    const out: Run = { text: '', error: null, timedOut: false, blockedUntil: null, usage: { input: 0, output: 0 }, model };
    const timer = setTimeout(() => { out.timedOut = true; child.kill(); }, timeoutMs);
    const line = (l: string) => {
      let j: any;
      try { j = JSON.parse(l); } catch { return; }
      if (j.type === 'rate_limit_event') {
        // Several windows (five_hour, seven_day, ...): "allowed_warning" still went through; only the others block.
        const i = j.rate_limit_info || {}, week = i.unifiedWindows?.seven_day?.utilization ?? (i.rateLimitType === 'seven_day' ? i.utilization : null);
        if (week != null) weekUsed = week;
        if (i.status && !String(i.status).startsWith('allowed') && i.resetsAt) out.blockedUntil = Math.max(out.blockedUntil ?? 0, Number(i.resetsAt) * 1000);
      } else if (j.type === 'assistant' && j.message?.model && j.message.model !== '<synthetic>') {
        out.model = j.message.model;
        for (const c of Array.isArray(j.message.content) ? j.message.content : []) if (c?.type === 'text') said += c.text;
      } else if (j.type === 'result') {
        out.text = typeof j.result === 'string' ? j.result : '';
        if (j.is_error) out.error = out.text || j.subtype || 'error';
        // An answer over the length limit is continued by the CLI, and `result` is then only its last piece.
        else if (said.length > out.text.length) out.text = said;
        const u = j.usage || {};
        out.usage = { input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0 };
      }
    };
    child.stdout.setEncoding('utf8'); // a letter can be split over two chunks
    child.stdout.on('data', (d) => { buf += d; let k; while ((k = buf.indexOf('\n')) >= 0) { line(buf.slice(0, k)); buf = buf.slice(k + 1); } });
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => { clearTimeout(timer); reject(signal?.aborted ? new LlmError('cancelled', 'Stopped.') : new LlmError('provider_config', `claude didn't start: ${e.message}`)); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (buf) line(buf);
      if (!out.text && !out.error && code) out.error = err.slice(0, 300) || `claude exited with ${code}`;
      if (out.error && TOO_LONG.test(out.error)) out.text = said;
      resolve(out);
    });
    child.stdin.on('error', () => {}); // it stopped before reading the question; 'close' says why
    child.stdin.end(inputLine(messages));
  });
}

export interface CliOptions {
  /** The model for the first read of a reel (default: the same one). */
  quick?: string;
  timeoutMs?: number;
  onWait?: (ms: number, why: string) => void;
  /** Stop at this share of the weekly limit, so a test never eats the week. */
  stopAt?: number;
  /** Tests: another program instead of `claude`, and its environment. */
  command?: string[];
  env?: NodeJS.ProcessEnv;
}
export const CLI_TIMEOUT_MS = 300_000;

export function claudeCliProvider(model = 'sonnet', o: CliOptions = {}): Provider {
  const timeoutMs = o.timeoutMs ?? CLI_TIMEOUT_MS, quick = o.quick ?? model;
  const cwd = mkdtempSync(join(tmpdir(), 'clip2trip-claude-'));
  process.once('exit', () => { try { rmSync(cwd, { recursive: true, force: true }); } catch { /* a claude still running in it */ } });
  const env = o.env ?? Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ANTHROPIC_(API_KEY|AUTH_TOKEN)$/.test(k)));
  return {
    // The map talks to it like any standalone provider; 'anthropic' is the closest kind (no key needed here).
    id: 'anthropic',
    label: `Claude plan · ${model}`,
    name: 'Claude',
    models: { quick, default: model },
    async capabilities() { return { vision: true, maxImages: 4, maxImageBytes: 3_500_000, tools: false }; },
    async chat(req) {
      for (let i = 0; ; i++) {
        if (weekUsed != null && weekUsed >= (o.stopAt ?? 0.95)) throw new LlmError('quota_exhausted', `${Math.round(weekUsed * 100)}% of the Claude plan's weekly limit is used; stopped to leave you the rest`);
        const r = await once({ command: o.command ?? ['claude'], env, messages: req.messages, model: req.tier === 'quick' ? quick : model, cwd, timeoutMs, signal: req.signal });
        if (r.timedOut) throw new LlmError('timeout', `The model did not answer within ${Math.round(timeoutMs / 1000)} s.`);
        if (r.error && TOO_LONG.test(r.error)) return { text: r.text, model: r.model, truncated: true, usage: r.usage };
        if (r.error && /authenticat|log ?in|oauth/i.test(r.error)) throw new LlmError('provider_auth', `Claude Code isn't signed in (run: claude auth login): ${r.error.slice(0, 160)}`);
        const empty = !r.error && r.text.trim().length < 20 && !r.text.includes('{') && r.usage.output < 50; // {"places": []} is an answer
        // The weekly limit resets days from now: stop instead of waiting for it.
        if (r.blockedUntil && r.blockedUntil - Date.now() > 6 * 3600e3) throw new LlmError('quota_exhausted', `the Claude plan's limit is reached until ${new Date(r.blockedUntil).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
        if ((r.blockedUntil || empty) && i < 3) {
          const ms = r.blockedUntil ? Math.max(0, r.blockedUntil - Date.now()) + 60e3 : 5 * 60e3;
          o.onWait?.(ms, r.blockedUntil ? 'usage limit' : 'an empty answer (usually the usage limit)');
          await new Promise((res) => setTimeout(res, ms));
          continue;
        }
        if (r.error) throw new LlmError(/overloaded|529|timeout/i.test(r.error) ? 'upstream_error' : 'refused', `Claude Code: ${r.error.slice(0, 200)}`);
        return { text: r.text, model: r.model, truncated: false, usage: r.usage };
      }
    },
  };
}
