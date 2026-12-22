/**
 * Sign in with ChatGPT: model calls on the user's own ChatGPT plan instead of an API key. OpenAI's preview for
 * open-source, locally run apps (https://developers.openai.com/siwc/token-sharing-open-source): OAuth with PKCE in
 * the system browser, a callback on 127.0.0.1, no client secret. The first sign-in registers this app for that
 * account and gives a client id, which is kept for later sign-ins.
 *
 * The sign-in is kept in one file per computer, in the app folder (appHome, outside cloud sync and outside .env),
 * shared by `npm start` and `npm run try`. Refresh tokens change on every use, so refreshing takes a lock file and
 * reads the file again first. Tokens never reach the map page, the log or the terminal.
 */
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, join } from 'node:path';
import { redact } from '../local/diag.js';
import { appHome } from '../local/install.js';
import { LlmError } from './types.js';

const ISSUER = 'https://auth.openai.com';
export const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
export const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
export const REVOKE_URL = `${ISSUER}/api/accounts/oauth/revoke`;
export const JWKS_URL = `${ISSUER}/.well-known/jwks.json`;
export const CHATGPT_API = 'https://api.openai.com/v1';
/** Where people see and limit what this app uses of their plan. */
export const USAGE_URL = 'https://chatgpt.com/settings/usage';

const FIRST_TIME = 'dynamic_agent_client';
const APP_NAME = 'Clip2Trip';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const CALLBACK = '/auth/callback';

/** The file. Without tokens (signed out) the host and client ids stay, for the next sign-in to the same account. */
interface Saved {
  host_id: string;
  client_id?: string;
  issuer?: string;
  subject?: string;
  email?: string;
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
  scopes?: string[];
  /** ISO time the access token runs out. */
  expires_at?: string;
}

export interface AuthOptions {
  /** Default: chatgpt.json in the app folder, or CLIP2TRIP_CHATGPT_FILE. */
  file?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/** OpenAI's page says so only in the browser ("can't continue with this workspace and plan", seen 2026-12-20). */
const PLAN_HINT = 'A free ChatGPT account was refused when we tried it; the same account worked with ChatGPT Go.';
export const SIGN_IN_HINT = 'Run npm run chatgpt-login, then start the map again.';

const authFile = (o: AuthOptions = {}): string => o.file ?? (process.env.CLIP2TRIP_CHATGPT_FILE?.trim() || join(appHome(), 'chatgpt.json'));

function load(file: string): Saved | null {
  if (!existsSync(file)) return null;
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return typeof j?.host_id === 'string' ? j : null;
  } catch {
    return null;
  }
}

function store(file: string, s: Saved): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  if (process.platform !== 'win32') chmodSync(file, 0o600);
}

const canUsePlan = (s: Saved | null): s is Saved => !!s?.refresh_token && !!s.client_id && !!s.scopes?.includes(PLAN_SCOPE);

/** Who is signed in, for the terminal. null: nobody, or without permission to use the plan. */
export function signedIn(o: AuthOptions = {}): { email: string } | null {
  const s = load(authFile(o));
  return canUsePlan(s) ? { email: s.email || 'ChatGPT account' } : null;
}

// ---- sign in

interface SignInOptions extends AuthOptions {
  /** Opens the address in the system browser. `shown` is the same without the account hints: only that one may be printed. */
  open: (url: string, shown: string) => void | Promise<void>;
  /** OpenAI refused the code and the browser opens once more: something to tell the person. */
  onRetry?: (why: string) => void;
  /** Another ChatGPT account or workspace than the saved one: registers again. */
  other?: boolean;
  timeoutMs?: number;
}

const b64url = (n: number) => randomBytes(n).toString('base64url');
const refused = (why: string) => new LlmError('provider_auth', why);

export async function signIn(o: SignInOptions): Promise<{ email: string }> {
  const file = authFile(o);
  const old = load(file);
  const before: Saved = old ?? { host_id: `urn:uuid:${randomUUID()}` };
  if (!old) store(file, before); // the host id is chosen once, before the first sign-in
  if (before.client_id && !o.other) return attempt(o, file, before, before.client_id);
  try {
    return await attempt(o, file, before);
  } catch (e) {
    if (!(e instanceof CodeRefused)) throw e;
    // OpenAI's docs: drop that code and authorize again with the id it just issued. Seen on the first real sign-in
    // (2026-12-20). The id is kept for a later try as well, so that does not register the app once more.
    if (!before.client_id) store(file, { ...before, client_id: e.clientId });
    o.onRetry?.(e.message);
    return attempt(o, file, { host_id: before.host_id }, e.clientId);
  }
}

/** The app was registered (clientId), but its code was not accepted. */
class CodeRefused extends LlmError {
  constructor(public clientId: string, message: string) {
    super('provider_auth', message);
  }
}

/** One round through the browser. `known`: the id issued before; without it this registers the app. */
async function attempt(o: SignInOptions, file: string, before: Saved, known?: string): Promise<{ email: string }> {
  const again = !!known;

  const state = b64url(24), nonce = b64url(24), verifier = b64url(48);
  const cb = await listen(state, o.timeoutMs ?? 10 * 60_000);
  try {
    const u = new URL(AUTHORIZE_URL);
    const q: Record<string, string | undefined> = {
      client_id: known ?? FIRST_TIME,
      agent_name_hint: again ? undefined : APP_NAME,
      ext_agent_host_id: before.host_id,
      id_token_hint: again ? before.id_token : undefined,
      login_hint: again ? before.email : undefined,
      // Signed in before without allowing plan use: ask for that permission again.
      prompt: again && before.scopes && !before.scopes.includes(PLAN_SCOPE) ? 'consent' : undefined,
      response_type: 'code',
      redirect_uri: cb.redirectUri,
      scope: SCOPES,
      resource: CHATGPT_API,
      state,
      nonce,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    };
    for (const [k, v] of Object.entries(q)) if (v) u.searchParams.set(k, v);
    const shown = new URL(u);
    for (const k of ['id_token_hint', 'login_hint']) shown.searchParams.delete(k);
    await o.open(u.toString(), shown.toString());

    const back = await cb.result;
    const error = back.get('error');
    if (error === 'access_denied') throw refused(`The sign-in was cancelled in the browser. If the page only offered an upgrade, this account's plan cannot be used in other apps. ${PLAN_HINT}`);
    if (error) throw refused(`ChatGPT refused the sign-in: ${redact(back.get('error_description') || error).slice(0, 300)}`);
    if (back.has('iss') && back.get('iss') !== ISSUER) throw refused('The sign-in answer did not come from OpenAI.');
    const code = back.get('code');
    const issued = back.get('client_id');
    if (!code) throw refused('The sign-in came back without a code. Try again.');
    if (again && issued && issued !== known) throw refused('The sign-in came back for another registration. Try again.');
    const clientId = known ?? issued;
    if (!clientId || clientId === FIRST_TIME) throw refused('OpenAI did not finish registering Clip2Trip (no client id came back). Try again.');

    let t: any;
    try {
      t = await tokenCall(o, { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: cb.redirectUri, resource: CHATGPT_API });
    } catch (e) {
      if (e instanceof TokenError && e.code === 'invalid_grant') throw new CodeRefused(clientId, e.message);
      throw e instanceof TokenError ? refused(e.message) : e;
    }
    const who = await checkIdToken(String(t.id_token ?? ''), { clientId, nonce }, o);
    if (again && before.subject && who.sub !== before.subject) {
      throw refused('That is another ChatGPT account than the saved one. To switch: npm run chatgpt-login other');
    }
    const s: Saved = { host_id: before.host_id, client_id: clientId, issuer: ISSUER, subject: who.sub, email: who.email, ...tokens(t, o) };
    store(file, s);
    if (!s.scopes?.includes(PLAN_SCOPE)) throw refused('Signed in, but without permission to use your ChatGPT plan. Sign in again and allow it, or choose another AI model.');
    if (!s.refresh_token) throw refused('OpenAI gave no lasting sign-in (no refresh token). Try again.');
    return { email: who.email || 'ChatGPT account' };
  } finally {
    cb.close();
  }
}

/** Ends the session at OpenAI and deletes the tokens here. false: OpenAI did not confirm it. */
export async function signOut(o: AuthOptions = {}): Promise<boolean> {
  const file = authFile(o);
  if (!load(file)) return true;
  return withLock(file, async () => {
    const s = load(file)!;
    let confirmed = !s.refresh_token;
    for (let i = 0; i < 3 && !confirmed; i++) {
      try {
        const r = await (o.fetch ?? fetch)(REVOKE_URL, {
          method: 'POST',
          body: new URLSearchParams({ token: s.refresh_token!, token_type_hint: 'refresh_token', client_id: s.client_id ?? '' }),
          signal: AbortSignal.timeout(15_000),
        });
        confirmed = r.ok;
        if (!r.ok && r.status < 500) break;
      } catch { /* try again */ }
    }
    store(file, { host_id: s.host_id, client_id: s.client_id, issuer: s.issuer, subject: s.subject, email: s.email });
    return confirmed;
  });
}

const PAGE = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>Clip2Trip</title><body style="font:16px system-ui;max-width:32em;margin:15vh auto;padding:0 1em"><h1 style="font-size:1.4em">${title}</h1><p>${text}</p>`;

/** A one-time listener on 127.0.0.1 for the browser's way back. Requests without this attempt's state are ignored. */
async function listen(state: string, timeoutMs: number): Promise<{ redirectUri: string; result: Promise<URLSearchParams>; close: () => void }> {
  let done!: (q: URLSearchParams) => void, bad!: (e: Error) => void;
  const result = new Promise<URLSearchParams>((ok, no) => ((done = ok), (bad = no)));
  result.catch(() => {}); // the caller may already have stopped on another error
  const http: Server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    const mine = req.method === 'GET' && u.pathname === CALLBACK && u.searchParams.get('state') === state;
    const failed = u.searchParams.has('error');
    res.writeHead(mine ? 200 : 404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', connection: 'close' });
    res.end(
      !mine ? PAGE('Not found', 'This is not the sign-in that is running now.')
      : failed ? PAGE('Not signed in', 'Go back to the Clip2Trip window.')
      : PAGE('Almost done', 'Go back to the Clip2Trip window. You can close this tab.'),
    );
    if (mine) done(u.searchParams);
  });
  await new Promise<void>((ok, no) => {
    http.once('error', no);
    http.listen(0, '127.0.0.1', ok);
  });
  const timer = setTimeout(() => bad(new LlmError('timeout', `Nobody finished the sign-in in the browser. ${PLAN_HINT}`)), timeoutMs);
  return {
    redirectUri: `http://127.0.0.1:${(http.address() as { port: number }).port}${CALLBACK}`,
    result,
    close: () => {
      clearTimeout(timer);
      http.close();
    },
  };
}

async function checkIdToken(jwt: string, want: { clientId: string; nonce: string }, o: AuthOptions): Promise<{ sub: string; email?: string }> {
  const no = (why: string) => refused(`OpenAI's sign-in answer could not be verified (${why}). Try again.`);
  const [h, p, sig] = jwt.split('.');
  let head: any, claims: any;
  try {
    head = JSON.parse(Buffer.from(h!, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(p!, 'base64url').toString('utf8'));
  } catch {
    throw no('no identity');
  }
  if (head?.alg !== 'RS256' || !sig) throw no('signature type');
  let keys: any[] = [];
  try {
    const r = await (o.fetch ?? fetch)(JWKS_URL, { signal: AbortSignal.timeout(15_000) });
    if (r.ok) keys = ((await r.json()) as any)?.keys ?? [];
  } catch { /* no keys: refused below */ }
  const jwk = keys.find((k) => k?.kid === head.kid && k.kty === 'RSA');
  if (!jwk) throw no('no signing key');
  if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(sig, 'base64url'))) throw no('signature');
  const now = (o.now ?? Date.now)() / 1000;
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== ISSUER) throw no('issuer');
  if (!aud.includes(want.clientId)) throw no('audience');
  if (!(claims.exp > now - 60)) throw no("expired; is this computer's clock right?");
  if (claims.nonce !== want.nonce) throw no('nonce');
  if (typeof claims.sub !== 'string' || !claims.sub) throw no('no account');
  return { sub: claims.sub, email: typeof claims.email === 'string' ? claims.email : undefined };
}

// ---- tokens

/** The token endpoint's machine-readable refusal. */
class TokenError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

async function tokenCall(o: AuthOptions, form: Record<string, string>): Promise<any> {
  let r: Response, raw: string;
  try {
    r = await (o.fetch ?? fetch)(TOKEN_URL, { method: 'POST', body: new URLSearchParams(form), signal: AbortSignal.timeout(30_000) });
    raw = await r.text();
  } catch {
    throw new LlmError('upstream_error', 'Could not reach auth.openai.com.');
  }
  let j: any = null;
  try { j = JSON.parse(raw); } catch { /* below */ }
  if (r.ok && typeof j?.access_token === 'string') return j;
  const e = j?.error;
  const code = String((typeof e === 'string' ? e : e?.code) ?? '');
  const detail = redact(String(j?.error_description ?? e?.message ?? '')).slice(0, 200);
  const id = r.headers.get('x-request-id');
  throw new TokenError(code, `ChatGPT sign-in failed (${r.status}${code ? ` ${code}` : ''})${detail ? `: ${detail}` : ''}${id ? ` [request ${id}]` : ''}`);
}

function tokens(t: any, o: AuthOptions, old?: Saved): Partial<Saved> {
  return {
    id_token: t.id_token ?? old?.id_token,
    access_token: t.access_token,
    refresh_token: t.refresh_token ?? old?.refresh_token,
    scopes: typeof t.scope === 'string' ? t.scope.split(/\s+/).filter(Boolean) : old?.scopes,
    expires_at: new Date((o.now ?? Date.now)() + (Number(t.expires_in) || 3600) * 1000).toISOString(),
  };
}

/** Refresh answers that only a new sign-in solves. */
const DEAD = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']);
const EARLY_MS = 5 * 60_000;
const notSignedIn = () => new LlmError('no_key', `Not signed in to ChatGPT. ${SIGN_IN_HINT}`);

const running = new Map<string, Promise<string>>();

/**
 * An access token that still works, refreshed when it runs out within 5 minutes. `rejected`: the token OpenAI just
 * answered 401 to; it is replaced even when its time is not up.
 */
export async function accessToken(o: AuthOptions = {}, rejected?: string): Promise<string> {
  const file = authFile(o);
  const now = o.now ?? Date.now;
  const good = (s: Saved) => !!s.access_token && s.access_token !== rejected && Date.parse(s.expires_at ?? '') - now() > EARLY_MS;
  const s = load(file);
  if (!canUsePlan(s)) throw notSignedIn();
  if (good(s)) return s.access_token!;
  // One refresh at a time in this process; the lock file does the same between processes.
  let p = running.get(file);
  if (!p) {
    p = withLock(file, async () => {
      const cur = load(file);
      if (!canUsePlan(cur)) throw notSignedIn();
      if (good(cur)) return cur.access_token!; // another process was first
      try {
        const t = await tokenCall(o, { grant_type: 'refresh_token', client_id: cur.client_id!, refresh_token: cur.refresh_token!, resource: CHATGPT_API });
        const next: Saved = { ...cur, ...tokens(t, o, cur) };
        store(file, next);
        return next.access_token!;
      } catch (e) {
        if (e instanceof TokenError && DEAD.has(e.code)) {
          store(file, { ...cur, access_token: undefined, refresh_token: undefined, expires_at: undefined });
          throw refused(`The ChatGPT sign-in has ended. ${SIGN_IN_HINT}`);
        }
        // A hiccup at OpenAI: the sign-in stays, and the old token is used while it lasts.
        if (cur.access_token && cur.access_token !== rejected && Date.parse(cur.expires_at ?? '') > now()) return cur.access_token;
        throw e instanceof TokenError ? new LlmError('upstream_error', e.message) : e;
      }
    }).finally(() => running.delete(file));
    running.set(file, p);
  }
  return p;
}

const LOCK_STALE_MS = 60_000; // longer than one refresh can take

async function withLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  const until = Date.now() + 2 * LOCK_STALE_MS;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      break;
    } catch (e: any) {
      // Windows says EPERM for a moment while another process deletes the file.
      if ((e?.code !== 'EEXIST' && e?.code !== 'EPERM') || Date.now() > until) throw e;
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true });
      } catch { /* just released */ }
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { force: true });
  }
}
