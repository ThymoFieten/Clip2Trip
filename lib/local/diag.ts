/**
 * What the server can tell about itself for a problem report (the map's Settings → Map status → Copy report):
 * the newest lines of its own log, kept in memory, with tokens and secrets taken out. The Claude app keeps the
 * full log in its own folder, which the map cannot read.
 */

/** Things that must never leave the computer in a report. */
const SECRETS: [RegExp, string][] = [
  [/\b(IGAA|IGQV|EAA)[A-Za-z0-9_-]{16,}/g, '$1…[token]'], // Instagram / Facebook tokens
  [/\bgsk_[A-Za-z0-9]{16,}/g, 'gsk_…[key]'], // Groq
  // AI providers (lib/llm): Anthropic, OpenRouter, OpenAI (sk-, sk-proj-), Google (AIza), Together, xAI.
  [/\b(sk-ant|sk-or|sk-proj|sk-svcacct|sk)-[A-Za-z0-9_-]{16,}/g, '$1-…[key]'],
  [/\bAIza[A-Za-z0-9_-]{30,}/g, 'AIza…[key]'],
  [/\b(tgp_v1|xai)-?[A-Za-z0-9_-]{20,}/g, '$1…[key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, '[token]'], // signed tokens (the ChatGPT sign-in)
  [/\b(access_token|refresh_token|id_token_hint|login_hint|code_verifier|client_secret|app_secret|code|fb_exchange_token|key|api_key)=[^&\s"']+/gi, '$1=[hidden]'],
  [/\b(IG_ACCESS_TOKEN|IG_APP_SECRET|GROQ_API_KEY|LLM_API_KEY)\s*[=:]\s*\S+/g, '$1=[hidden]'],
  [/("(?:[a-z_]*token|[a-z_]*secret|api_?key|password|authorization|x-api-key|x-goog-api-key)"\s*:\s*)"[^"]*"/gi, '$1"[hidden]"'],
  [/\b(x-api-key|x-goog-api-key|authorization)\s*:\s*[^\s,;"']{8,}/gi, '$1: [hidden]'],
  [/\borg[_-][A-Za-z0-9]{16,}/g, 'org_…'], // the account, named in Groq's and OpenAI's limit messages
  // Telegram bot tokens, also inside the request address (https://api.telegram.org/bot<token>/getMe).
  [/\d{5,}(?::|%3A)[A-Za-z0-9_-]{30,}/gi, '[telegram token]'],
  [/\bTELEGRAM_BOT_TOKEN\s*[=:]\s*\S+/g, 'TELEGRAM_BOT_TOKEN=[hidden]'],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/-]{16,}=*/g, '$1 [hidden]'],
];

export function redact(s: string): string {
  let out = s;
  for (const [re, to] of SECRETS) out = out.replace(re, to);
  return out;
}

/** The newest `max` log lines, each with its time; long lines are cut. */
export class LogRing {
  private lines: string[] = [];
  private partial = '';
  constructor(private max = 300, private now: () => Date = () => new Date()) {}

  add(chunk: string): void {
    const parts = (this.partial + chunk).split(/\r?\n/);
    this.partial = parts.pop() ?? '';
    if (this.partial.length > 4000) { parts.push(this.partial); this.partial = ''; }
    const t = this.now().toISOString().slice(0, 19).replace('T', ' ');
    for (const p of parts) {
      if (!p.trim()) continue;
      this.lines.push(`${t} ${p.length > 500 ? p.slice(0, 500) + '…' : p}`);
    }
    if (this.lines.length > this.max) this.lines.splice(0, this.lines.length - this.max);
  }

  /** The newest n lines, secrets taken out. */
  recent(n = 100): string[] {
    return this.lines.slice(-n).map(redact);
  }
}

/** Copies everything written to stderr (where this server logs) into the ring; stderr itself is unchanged. */
export function captureStderr(ring: LogRing): void {
  const write = process.stderr.write.bind(process.stderr) as (...a: unknown[]) => boolean;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    try { ring.add(typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8')); } catch { /* never break logging */ }
    return write(chunk, ...rest);
  }) as typeof process.stderr.write;
}

/** Days until the bot token runs out (from IG_TOKEN_EXPIRES), or null when unknown. Never the token itself. */
export function tokenDaysLeft(expires: string | undefined, now = Date.now()): number | null {
  const t = Date.parse(expires ?? '');
  return Number.isFinite(t) ? Math.floor((t - now) / 86_400_000) : null;
}
