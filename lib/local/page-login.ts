/**
 * The bot's login for new Meta apps ("API setup with Facebook login"): from the token the owner copies at Meta to the
 * token of the Facebook Page the bot's Instagram account is linked to. That Page token has no end date and needs no app
 * secret or redirect address; only the Page token is kept, in .env. Tokens are never logged.
 */
import { GRAPH_PAGE, GraphClient, GraphError } from './instagram.js';
import type { FetchLike } from './util.js';

export interface PageLogin {
  token: string;
  page: string;
  username: string;
  /** Meta's "data access" date, about 90 days ahead: ask for a new token before it, in case reading stops then. */
  renewBy: Date | null;
}

/** What the app asks for at Meta (the button "Add required messaging permissions" adds the same five). */
export const PAGE_PERMISSIONS = ['instagram_basic', 'instagram_manage_messages', 'pages_show_list', 'pages_read_engagement', 'business_management'];

interface PageRow {
  id: string;
  name?: string;
  access_token?: string;
  instagram_business_account?: { id: string; username?: string };
}

/** A mistake the owner can fix at Meta; the message says how. */
export class PageLoginError extends Error {}

/** Every Page with an Instagram account that this token gives access to, checked and ready to use. */
export async function pageLogins(pasted: string, fetchImpl: FetchLike = fetch): Promise<PageLogin[]> {
  const token = pasted.trim();
  if (!/^EA[A-Za-z0-9]{40,}$/.test(token)) {
    throw new PageLoginError('That is not a whole Meta token: it is one long word that starts with EA. Copy it with the copy button and paste it once.');
  }
  const client = (t: string) => new GraphClient(t, { base: GRAPH_PAGE, fetchImpl, minIntervalMs: 0 });
  const g = client(token);
  let granted: { permission: string; status: string }[];
  try {
    granted = (await g.get<{ data?: typeof granted }>('me/permissions')).data ?? [];
  } catch (e) {
    if (e instanceof GraphError && e.code === 190) throw new PageLoginError('Meta does not accept this token (any more). Generate a new one and extend it again.');
    throw e;
  }
  const missing = PAGE_PERMISSIONS.filter((p) => !granted.some((x) => x.permission === p && x.status === 'granted'));
  if (missing.length) throw new PageLoginError(`This token lacks: ${missing.join(', ')}. Tick these in the Graph API Explorer, generate the token again and extend it.`);

  const pages = (await g.get<{ data?: PageRow[] }>('me/accounts', { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: '100' })).data ?? [];
  if (!pages.length) throw new PageLoginError('No Facebook Page came with this token. Generate it again and tick the Page of the bot when Facebook asks which Pages to share.');
  const linked = pages.filter((p) => p.instagram_business_account?.id && p.access_token);
  if (!linked.length) {
    throw new PageLoginError(`The Page ${pages.map((p) => `"${p.name ?? p.id}"`).join(', ')} has no Instagram account linked to it, or you did not share that account. Link the bot's account to the Page (docs/meta-setup.md, step 2), then generate the token again.`);
  }
  const out: PageLogin[] = [];
  for (const p of linked) {
    const { data } = await g.get<{ data?: { expires_at?: number; data_access_expires_at?: number } }>('debug_token', { input_token: p.access_token! });
    // A Page token only lasts when it was made with an extended token; otherwise it stops within hours.
    if (data?.expires_at) throw new PageLoginError('This token stops within hours. Extend it first: paste it in the Access Token Debugger, press Debug, then "Extend Access Token" at the bottom, and copy the new token.');
    out.push({
      token: p.access_token!,
      page: p.name ?? p.id,
      username: p.instagram_business_account!.username ?? '?',
      renewBy: data?.data_access_expires_at ? new Date(data.data_access_expires_at * 1000) : null,
    });
  }
  return out;
}

/** Can this login really read the chats? Off by default on new accounts: "Allow access to messages". */
export async function checkMessages(login: PageLogin, fetchImpl: FetchLike = fetch): Promise<void> {
  try {
    await new GraphClient(login.token, { fetchImpl, minIntervalMs: 0 }).get('me/conversations', { platform: 'instagram', limit: '1' });
  } catch (e) {
    if (e instanceof GraphError && e.code === 200) {
      throw new PageLoginError(`Instagram does not let apps read the messages of @${login.username} yet. In the Instagram app, as the bot: Settings → Messages and story replies → Message controls (or Message requests) → Connected tools → turn on "Allow access to messages".`);
    }
    throw e;
  }
}

/** The .env lines of a login. */
export const pageEnv = (l: PageLogin) => ({ IG_ACCESS_TOKEN: l.token, IG_TOKEN_EXPIRES: l.renewBy?.toISOString() ?? '' });

/** Ask for the token (hidden), check it, let the owner pick when several bots came along. */
export async function askPageLogin(
  io: { ask(q: string): Promise<string>; askSecret(q: string): Promise<string>; say(t: string): void },
  fetchImpl: FetchLike = fetch,
): Promise<PageLogin | null> {
  const pasted = await io.askSecret('        The extended token (hidden while you paste; only Enter = stop): ');
  if (!pasted.trim()) return null;
  const all = await pageLogins(pasted, fetchImpl);
  let pick = all[0]!;
  if (all.length > 1) {
    all.forEach((l, i) => io.say(`${i + 1}. @${l.username} (Page "${l.page}")`));
    const n = Number(await io.ask(`        Which one is the bot? [1-${all.length}]: `));
    if (!all[n - 1]) throw new PageLoginError('No bot picked.');
    pick = all[n - 1]!;
  }
  await checkMessages(pick, fetchImpl);
  return pick;
}
