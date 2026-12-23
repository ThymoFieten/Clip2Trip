import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUTHORIZE_URL, CHATGPT_API, JWKS_URL, REVOKE_URL, TOKEN_URL } from '../../lib/llm/chatgpt-auth.js';

// OpenAI's side of "Sign in with ChatGPT" as its docs describe it, as a fetch function: nothing goes out. `open` plays
// the person in the browser: it checks the address and calls the app back on 127.0.0.1 for real.
export const PLAN = 'chatgpt.tokens.use.direct';
const ALL = `${PLAN} email offline_access openid profile resource.invoke`;
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

export const sse = (...events: object[]) => events.map((e: any) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
export const answered = (text: string, model = 'gpt-big') =>
  sse({ type: 'response.created' }, ...text.match(/[\s\S]{1,7}/g)!.map((delta) => ({ type: 'response.output_text.delta', delta })), { type: 'response.completed', response: { model } });

export interface Call { url: string; auth: string | null; form: Record<string, string>; body: any }

export function fakeChatgpt() {
  const dir = mkdtempSync(join(tmpdir(), 'clip2trip-chatgpt-'));
  const st = {
    file: join(dir, 'chatgpt.json'),
    calls: [] as Call[],
    /** What the browser was sent to, per sign-in. */
    visits: [] as URLSearchParams[],
    scope: ALL,
    claims: {} as Record<string, unknown>,
    /** Extra or changed callback parameters; undefined removes one. */
    callback: {} as Record<string, string | undefined>,
    sub: 'user-1',
    expiresIn: 3600,
    /** How many codes in a row are refused although everything fits. */
    refuseCodes: 0,
    refresh: null as null | (() => Response),
    respond: (_body: any, _n: number): Response => new Response(answered('{"ok":true}')),
    models: { models: [
      { slug: 'gpt-big', display_name: 'Big', visibility: 'list' },
      { slug: 'gpt-hidden', display_name: 'Hidden', visibility: 'hide' },
      { slug: 'gpt-luna', display_name: 'Luna', visibility: 'list' },
    ] } as unknown,
    n: 0,
    fetch: (async (url: string, init: RequestInit = {}) => {
      const raw = String(init.body ?? '');
      const c: Call = {
        url: String(url),
        auth: new Headers(init.headers).get('authorization'),
        form: init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : {},
        body: raw.startsWith('{') ? JSON.parse(raw) : null,
      };
      st.calls.push(c);
      if (c.url === JWKS_URL) return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' }] });
      if (c.url === REVOKE_URL) return new Response('');
      if (c.url === `${CHATGPT_API}/models`) return Response.json(st.models);
      if (c.url === `${CHATGPT_API}/responses`) return st.respond(c.body, st.calls.filter((x) => x.url === c.url).length);
      if (c.url !== TOKEN_URL) throw new Error(`unexpected address ${c.url}`);
      const q = st.visits.at(-1);
      if (c.form.grant_type === 'refresh_token') {
        await new Promise((r) => setTimeout(r, 20));
        if (st.refresh) return st.refresh();
        // A refresh token works once.
        if (c.form.refresh_token !== `refresh-${st.n}`) return Response.json({ error: 'refresh_token_reused' }, { status: 400 });
      } else {
        if (st.refuseCodes-- > 0) return Response.json({ error: 'invalid_grant' }, { status: 400, headers: { 'x-request-id': 'req_9' } });
        const okPkce = createHash('sha256').update(c.form.code_verifier ?? '').digest('base64url') === q!.get('code_challenge');
        if (!okPkce || c.form.redirect_uri !== q!.get('redirect_uri')) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      st.n++;
      const claims = { iss: 'https://auth.openai.com', aud: c.form.client_id, sub: st.sub, email: 'me@example.com', exp: Date.now() / 1000 + 3600, nonce: q?.get('nonce'), ...st.claims };
      const unsigned = `${b64({ alg: 'RS256', kid: 'k1' })}.${b64(claims)}`;
      return Response.json({
        access_token: `access-${st.n}`, refresh_token: `refresh-${st.n}`, token_type: 'Bearer', expires_in: st.expiresIn, scope: st.scope,
        id_token: `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`,
      });
    }) as unknown as typeof fetch,
    shown: '',
    open: async (address: string, shown = '') => {
      st.shown = shown;
      const u = new URL(address);
      if (u.origin + u.pathname !== AUTHORIZE_URL) throw new Error(`unexpected page ${address}`);
      const q = u.searchParams;
      st.visits.push(q);
      const back = new URL(q.get('redirect_uri')!);
      const first = q.get('client_id') === 'dynamic_agent_client';
      const params: Record<string, string | undefined> = { code: 'the-code', scope: st.scope, state: q.get('state')!, client_id: first ? 'oaiapp_1' : undefined, iss: 'https://auth.openai.com', ...st.callback };
      for (const [k, v] of Object.entries(params)) if (v !== undefined) back.searchParams.set(k, v);
      // Not fetch: it refuses some ports (6000, 5060, ...) that Windows can hand out to the listener.
      await new Promise<void>((ok, no) => get(back, (res) => res.resume().on('end', ok)).on('error', no));
    },
    to: (url: string) => st.calls.filter((c) => c.url === url),
    clean: () => rmSync(dir, { recursive: true, force: true }),
  };
  return st;
}
