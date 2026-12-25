/**
 * Claude through the Claude Code CLI (`claude -p`), billed to the signed-in Claude plan, for the benchmarks only
 * (npm run try plan claude). It stands in for what the map gets in claude.ai through `sample`: one question in, text
 * out, no tools, no project files (it runs in an empty temp folder with every tool off and none of
 * your settings or hooks; the CLI still adds ~1,000 tokens of its own), no JSON schema.
 * Needs `claude` on the PATH and signed in (`claude auth login`). A usage limit that is hit doesn't always fail: the
 * CLI can return an empty "success" instead, so that counts as a limit too; then it waits for the reset and asks again.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LlmError, type Provider } from '../lib/llm/types.js';

const SYSTEM = 'You are the planning assistant inside a trip-planning web app. Answer exactly in the format the message asks for.';

/** Share of the plan's weekly limit in use, as the last answer told (null = not told). */
export let weekUsed: number | null = null;

interface Run { text: string; error: string | null; blockedUntil: number | null; usage: { input: number; output: number }; model: string }

function once(prompt: string, model: string, cwd: string, signal?: AbortSignal): Promise<Run> {
  return new Promise((resolve, reject) => {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--setting-sources=', '--model', model, '--system-prompt', SYSTEM];
    const child = spawn('claude', args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], signal });
    let buf = '', err = '';
    const out: Run = { text: '', error: null, blockedUntil: null, usage: { input: 0, output: 0 }, model };
    const line = (l: string) => {
      let j: any;
      try { j = JSON.parse(l); } catch { return; }
      if (j.type === 'rate_limit_event') {
        // Several windows (five_hour, seven_day, ...): "allowed_warning" still went through; only the others block.
        const i = j.rate_limit_info || {}, week = i.unifiedWindows?.seven_day?.utilization ?? (i.rateLimitType === 'seven_day' ? i.utilization : null);
        if (week != null) weekUsed = week;
        if (i.status && !String(i.status).startsWith('allowed') && i.resetsAt) out.blockedUntil = Math.max(out.blockedUntil ?? 0, Number(i.resetsAt) * 1000);
      } else if (j.type === 'assistant' && j.message?.model && j.message.model !== '<synthetic>') out.model = j.message.model;
      else if (j.type === 'result') {
        out.text = typeof j.result === 'string' ? j.result : '';
        if (j.is_error) out.error = out.text || j.subtype || 'error';
        const u = j.usage || {};
        out.usage = { input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0), output: u.output_tokens || 0 };
      }
    };
    child.stdout.on('data', (d) => { buf += d; let k; while ((k = buf.indexOf('\n')) >= 0) { line(buf.slice(0, k)); buf = buf.slice(k + 1); } });
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => reject(new LlmError('provider_config', `claude CLI didn't start: ${e.message}`)));
    child.on('close', (code) => { if (buf) line(buf); if (!out.text && !out.error && code) out.error = err.slice(0, 300) || `claude exited with ${code}`; resolve(out); });
    child.stdin.end(prompt);
  });
}

export function claudeCliProvider(model = 'sonnet', o: { onWait?: (ms: number, why: string) => void; /** Stop at this share of the weekly limit, so a benchmark never eats the week. */ stopAt?: number } = {}): Provider {
  const cwd = mkdtempSync(join(tmpdir(), 'clip2trip-claude-'));
  process.once('exit', () => { try { rmSync(cwd, { recursive: true, force: true }); } catch { /* a claude still running in it */ } });
  return {
    // The map talks to it like any standalone provider; 'anthropic' is the closest kind (no key needed here).
    id: 'anthropic',
    label: `Claude CLI · ${model}`,
    name: 'Claude',
    models: { quick: model, default: model },
    async capabilities() { return { vision: false, maxImages: 0, maxImageBytes: 0, tools: false }; },
    async chat(req) {
      const prompt = req.messages.map((m) => m.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n')).join('\n\n');
      for (let i = 0; ; i++) {
        if (weekUsed != null && weekUsed >= (o.stopAt ?? 0.95)) throw new LlmError('quota_exhausted', `${Math.round(weekUsed * 100)}% of the Claude plan's weekly limit is used; stopped to leave you the rest`);
        const r = await once(prompt, model, cwd, req.signal);
        if (r.error && /authenticat|log ?in|oauth/i.test(r.error)) throw new LlmError('provider_auth', `claude CLI isn't signed in (run: claude auth login): ${r.error.slice(0, 160)}`);
        const empty = !r.error && r.text.trim().length < 20 && r.usage.output < 50;
        // The weekly limit resets days from now: stop instead of waiting for it.
        if (r.blockedUntil && r.blockedUntil - Date.now() > 6 * 3600e3) throw new LlmError('quota_exhausted', `the Claude plan's limit is reached until ${new Date(r.blockedUntil).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
        if ((r.blockedUntil || empty) && i < 3) {
          const ms = r.blockedUntil ? Math.max(0, r.blockedUntil - Date.now()) + 60e3 : 5 * 60e3;
          o.onWait?.(ms, r.blockedUntil ? 'usage limit' : 'an empty answer (usually the usage limit)');
          await new Promise((res) => setTimeout(res, ms));
          continue;
        }
        if (r.error) throw new LlmError(/overloaded|529|timeout/i.test(r.error) ? 'upstream_error' : 'refused', `claude CLI: ${r.error.slice(0, 200)}`);
        return { text: r.text, model: r.model, truncated: false, usage: r.usage };
      }
    },
  };
}
