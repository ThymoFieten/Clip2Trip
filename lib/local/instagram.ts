/**
 * The bot's DMs through Meta's Graph API. Two logins, told apart by the token itself:
 *  - Page token (EA…, graph.facebook.com): "API setup with Facebook login", the one new Meta apps can use. The bot's
 *    account is linked to a Facebook Page and `me` is that Page. Made by lib/local/page-login.ts.
 *  - Instagram token (IG…, graph.instagram.com): "API setup with Instagram login", only for Meta apps made before Meta
 *    closed it for new ones (2026). `me` is the account itself.
 * Meta's newest login ("Unified login") is no use here: a shared reel comes back empty with it (tested 2026-12-22).
 * Used to fetch the bot account's own DMs from the user's computer instead of receiving
 * webhooks, so no public server is needed. Docs: developers.facebook.com/docs/instagram-platform
 * /instagram-api-with-instagram-login/conversations-api (2 calls/s per account; they say only the
 * 20 most recent messages of a conversation can be read in detail, in practice all could: channels/instagram.ts).
 */
import type { FetchLike } from './util.js';

const GRAPH = 'https://graph.instagram.com/v25.0';
export const GRAPH_PAGE = 'https://graph.facebook.com/v27.0';
export const SCOPES = 'instagram_business_basic,instagram_business_manage_messages';

/** A token of the Facebook login (a Page or a person), not of the Instagram login. */
export const isPageToken = (token: string | undefined): boolean => /^EA/.test(token?.trim() ?? '');

export class GraphError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
    readonly subcode?: number,
  ) {
    super(message);
  }
}

/** Small GET client: token in the Authorization header (never in URLs or logs), throttled. */
export class GraphClient {
  private last = 0;
  readonly calls: number[] = [];
  /** Logged in through a Facebook Page: `me` is the Page, not the bot's Instagram account. */
  readonly page: boolean;

  constructor(
    private readonly token: string,
    private readonly opts: { minIntervalMs?: number; fetchImpl?: FetchLike; base?: string } = {},
  ) {
    this.page = isPageToken(token);
  }

  get<T = Record<string, unknown>>(path: string, params: Record<string, string> = {}): Promise<T> {
    return this.request<T>('GET', path, params);
  }

  /** POST a JSON body (e.g. me/messages). */
  post<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
    return this.request<T>('POST', path, {}, body);
  }

  private async request<T>(method: 'GET' | 'POST', path: string, params: Record<string, string>, json?: unknown): Promise<T> {
    const wait = this.last + (this.opts.minIntervalMs ?? 550) - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.last = Date.now();

    const url = new URL(`${this.opts.base ?? (this.page ? GRAPH_PAGE : GRAPH)}/${path.replace(/^\//, '')}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await (this.opts.fetchImpl ?? fetch)(url.toString(), {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(json === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
      signal: AbortSignal.timeout(20_000),
    });
    this.calls.push(res.status);
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok || body?.error) {
      const e = body?.error ?? {};
      throw new GraphError(String(e.message ?? `HTTP ${res.status}`).slice(0, 300), res.status, e.code, e.error_subcode);
    }
    return body as T;
  }
}

/** The bot's Instagram account behind the token: its ids and username. */
export async function botAccount(g: GraphClient): Promise<{ ids: string[]; username: string | null }> {
  if (g.page) {
    const r = await g.get<{ instagram_business_account?: { id?: string; username?: string } }>('me', { fields: 'instagram_business_account{id,username}' });
    const ig = r.instagram_business_account;
    if (!ig?.id) throw new Error("The Facebook Page is no longer linked to the bot's Instagram account. Link them again (docs/meta-setup.md, step 2).");
    return { ids: [String(ig.id)], username: ig.username ?? null };
  }
  const me = await g.get<{ id?: string; user_id?: string; username?: string }>('me', { fields: 'user_id,username' });
  return { ids: [me.user_id, me.id].filter((x): x is string => !!x).map(String), username: me.username ?? null };
}

/**
 * Send a plain-text DM from the bot. Instagram only allows this within 24 h of the person's
 * last message to the bot (callers check that). Returns the new message id.
 */
export async function sendText(g: GraphClient, recipientId: string, text: string): Promise<string | null> {
  const r = await g.post<{ message_id?: string }>('me/messages', { recipient: { id: recipientId }, message: { text } });
  return r.message_id ?? null;
}
