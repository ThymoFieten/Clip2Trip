/**
 * Bot token for the Instagram API with Instagram Login, kept in the git-ignored .env file.
 * Login gives a 1-hour token; it is exchanged for a 60-day one, which can be refreshed
 * (any time after it is 24 h old) for another 60 days. Tokens are never logged.
 */
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { SCOPES } from './instagram.js';
import type { FetchLike } from './util.js';

type LongToken = { token: string; expiresAt: Date };

/** The instagram.com page where the bot account logs in and presses Allow. */
function authorizeUrl(appId: string, redirectUri: string): string {
  const u = new URL('https://www.instagram.com/oauth/authorize');
  u.searchParams.set('client_id', appId);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPES);
  return u.toString();
}

/** The `code` from the address the login lands on (or a bare code). */
export function codeFrom(landed: string): string | null {
  let code: string | null = null;
  try {
    code = new URL(landed.trim()).searchParams.get('code');
  } catch {
    code = /^[\w-]+(#_)?$/.test(landed.trim()) ? landed.trim() : null;
  }
  return code ? code.replace(/#_$/, '') : null;
}

async function json(res: Response, what: string): Promise<any> {
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || body?.error || body?.error_message) {
    const m = body?.error?.message ?? body?.error_message ?? `HTTP ${res.status}`;
    throw new Error(`${what} failed: ${String(m).slice(0, 300)}`);
  }
  return body;
}

/** Login code → 1-hour token → 60-day token. */
export async function tokenFromCode(
  o: { appId: string; secret: string; redirectUri: string; code: string },
  fetchImpl: FetchLike = fetch,
): Promise<LongToken> {
  const short = await json(
    await fetchImpl('https://api.instagram.com/oauth/access_token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: o.appId,
        client_secret: o.secret,
        grant_type: 'authorization_code',
        redirect_uri: o.redirectUri,
        code: o.code,
      }),
    }),
    'Login',
  );
  const shortToken = (Array.isArray(short?.data) ? short.data[0] : short)?.access_token;
  if (!shortToken) throw new Error('Login failed: no access_token in the answer');
  const u = new URL('https://graph.instagram.com/access_token');
  u.searchParams.set('grant_type', 'ig_exchange_token');
  u.searchParams.set('client_secret', o.secret);
  u.searchParams.set('access_token', shortToken);
  return longFrom(await json(await fetchImpl(u.toString()), 'Token exchange'));
}

/** Another 60 days for a long-lived token that is at least 24 h old. */
export async function refreshToken(token: string, fetchImpl: FetchLike = fetch): Promise<LongToken> {
  const u = new URL('https://graph.instagram.com/refresh_access_token');
  u.searchParams.set('grant_type', 'ig_refresh_token');
  u.searchParams.set('access_token', token);
  return longFrom(await json(await fetchImpl(u.toString()), 'Token refresh'));
}

function longFrom(body: any): LongToken {
  if (!body?.access_token) throw new Error('No access_token in the answer');
  const secs = Number(body.expires_in) || 60 * 24 * 3600;
  return { token: String(body.access_token), expiresAt: new Date(Date.now() + secs * 1000) };
}

/**
 * Refresh once the 60-day token has under 50 days left (it is then ≥ 10 days old, well past the
 * 24 h minimum). Unknown expiry (token pasted by hand): no automatic refresh.
 */
export function needsRefresh(expiresIso: string | undefined, now = Date.now()): boolean {
  const exp = Date.parse(expiresIso ?? '');
  return Number.isFinite(exp) && exp - now < 50 * 24 * 3600 * 1000;
}

/** Set (or replace) KEY=value lines in a dotenv text, keeping everything else. */
export function setEnvLines(text: string, values: Record<string, string>): string {
  let out = text;
  for (const [k, v] of Object.entries(values)) {
    const re = new RegExp(`^${k}=.*$`, 'm');
    out = re.test(out) ? out.replace(re, () => `${k}=${v}`) : `${out}${out && !out.endsWith('\n') ? '\n' : ''}${k}=${v}\n`;
  }
  return out;
}

/**
 * Rewrite .env through a temp file + rename, so another process reading it (the desktop app runs
 * several servers) never sees half a file. Falls back to a direct write if the rename is refused. The
 * file holds logins, so only its owner may read it (Mac and Linux; on Windows the user's folder is private already).
 */
function writeEnvFile(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    writeFileSync(file, text, { mode: 0o600 });
    rmSync(tmp, { force: true });
  }
  if (process.platform !== 'win32') chmodSync(file, 0o600);
}

export function saveToken(t: LongToken, file = '.env'): void {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  writeEnvFile(file, setEnvLines(text, { IG_ACCESS_TOKEN: t.token, IG_TOKEN_EXPIRES: t.expiresAt.toISOString() }));
}

/**
 * Log in as the bot: print the authorize link, ask for the address the login lands on, save a 60-day
 * token to .env (and process.env). Needs IG_APP_ID, IG_APP_SECRET and IG_REDIRECT_URI in process.env.
 */
export async function interactiveLogin(ask: (q: string) => Promise<string>, log: (l: string) => void = console.log): Promise<LongToken> {
  const appId = process.env.IG_APP_ID?.trim();
  const secret = process.env.IG_APP_SECRET?.trim();
  const redirectUri = process.env.IG_REDIRECT_URI?.trim();
  if (!appId || !secret || !redirectUri) throw new Error('.env needs IG_APP_ID, IG_APP_SECRET and IG_REDIRECT_URI (see docs/meta-setup.md).');
  log('\n  1. Open this link, log in as the BOT account and press Allow:\n');
  log(`     ${authorizeUrl(appId, redirectUri)}\n`);
  log('  2. You end up on another page (it may look broken; that is fine).');
  const code = codeFrom(await ask('     Paste the full address from the address bar here: '));
  if (!code) throw new Error('No ?code= in that address. Start the login again.');
  const t = await tokenFromCode({ appId, secret, redirectUri, code });
  saveToken(t);
  process.env.IG_ACCESS_TOKEN = t.token;
  process.env.IG_TOKEN_EXPIRES = t.expiresAt.toISOString();
  return t;
}

/** Write KEY=value lines into .env (other lines kept) and into process.env. */
export function saveEnv(values: Record<string, string>, file = '.env'): void {
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  writeEnvFile(file, setEnvLines(text, values));
  Object.assign(process.env, values);
}
