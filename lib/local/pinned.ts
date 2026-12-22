/**
 * @deprecated 2026-12-21: kept working for now, to be removed. The map may keep read results in its outbox
 * until the next click or Update (the desktop app saves only right after a click), so this reply can come late or,
 * past Instagram's reply window, not at all.
 *
 * Decision C (2026-12-13): the bot tells a sender once their reel is on the map ("Pinned 3 places on the
 * map: …"). The map only writes (reels → placed, pins); the server notices those reels and sends. One
 * line per sender per run: the MCP server runs this after the map has written nothing for a while
 * (PIN_REPLY_QUIET_MS), so a whole Update + Process run becomes one message per person.
 * Only while the sender's channel allows it (Instagram: its reply window, counted from the reel's own message;
 * `windowOf`); older reels are never mentioned.
 * Each reel is told once (kv `told:<reel id>`, claimed before sending so two servers never both send).
 * Off with kv `pin_replies` = 'off' (the map's Settings).
 */
import { canReply, REPLY_WINDOW_MS } from './inbox.js';
import { useOf, type Store, type UseStore } from './store.js';
import { errMsg } from './util.js';

/** Send once the map has made no write and no pull for this long. */
export const PIN_REPLY_QUIET_MS = 3 * 60_000;
export const PIN_REPLIES_KEY = 'pin_replies';
/** Set on the first run; reels already placed then are marked told without a message. */
const PIN_REPLIES_START = 'pin_replies_since';
/** Place names named in one message; the rest are "and N more". */
const MAX_NAMES = 5;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Pure: the message for these place names (in pin order, duplicates already removed). */
export function pinnedText(names: string[]): string {
  if (names.length === 1) return `📍 Pinned on the map: ${names[0]}`;
  const shown = names.slice(0, MAX_NAMES);
  const more = names.length - shown.length;
  const list = more > 0 ? `${shown.join(', ')} and ${more} more` : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
  return `📍 Pinned ${names.length} places on the map: ${list}`;
}

export interface PinnedReplies {
  /** Messages sent. */
  sent: number;
  /** Reels those messages covered. */
  reels: number;
  /** Messages due but not sent (failed: tried again next time, while still inside the window). */
  failed: number;
}

/** First run only: mark every reel already placed as told, so nothing pinned before this feature is announced. True when it ran. */
async function baseline(s: Store, now: number): Promise<boolean> {
  if (await s.getKv(PIN_REPLIES_START)) return false;
  await s.execute(`insert into kv (k, v) select 'told:' || id::text, 'before' from reels where status = 'placed' on conflict (k) do nothing`);
  await s.setKv(PIN_REPLIES_START, new Date(now).toISOString());
  return true;
}

/** At server start, before the map can place anything: the first-run baseline (a no-op afterwards). */
export async function startPinnedReplies(db: Store | UseStore, now = Date.now()): Promise<void> {
  await useOf(db)((s) => baseline(s, now));
}

/** How old a sender's message may be to still be told, in ms; null: their channel is not in use. */
type WindowOf = (senderId: string) => number | null;

/** Due messages: per sender, the reels to tell and their place names. Pure. */
function groupPinned(
  rows: { id: string; sender_id: string; received_at: string; names: string[] | null }[],
  now: number,
  windowOf: WindowOf = () => REPLY_WINDOW_MS,
): { to: string; reelIds: string[]; names: string[] }[] {
  const by = new Map<string, { to: string; reelIds: string[]; names: string[] }>();
  for (const r of rows) {
    const names = (r.names ?? []).map((n) => n?.trim()).filter((n): n is string => !!n);
    const win = windowOf(r.sender_id);
    if (!names.length || win === null || !canReply(Date.parse(r.received_at), now, win)) continue;
    const g = by.get(r.sender_id) ?? { to: r.sender_id, reelIds: [], names: [] };
    g.reelIds.push(r.id);
    for (const n of names) if (!g.names.some((x) => x.toLowerCase() === n.toLowerCase())) g.names.push(n);
    by.set(r.sender_id, g);
  }
  return [...by.values()];
}

/**
 * Tell every sender whose reels were placed since they were last told. The database is held only in short
 * bursts, never during a send.
 */
export async function sendPinnedReplies(
  db: Store | UseStore,
  send: (to: string, text: string) => Promise<unknown>,
  opts: { now?: () => number; log?: (l: string) => void; windowOf?: WindowOf; /** the longest window windowOf gives */ maxWindowMs?: number } = {},
): Promise<PinnedReplies> {
  const now = (opts.now ?? Date.now)();
  const log = opts.log ?? console.error;
  const use = useOf(db);
  const res: PinnedReplies = { sent: 0, reels: 0, failed: 0 };
  const since = new Date(now - (opts.maxWindowMs ?? REPLY_WINDOW_MS)).toISOString();

  // 1. Claim the due reels (insert … on conflict: a second server gets none of them).
  const due = await use(async (s) => {
    if ((await s.getKv(PIN_REPLIES_KEY)) === 'off') return [];
    if (await baseline(s, now)) return []; // normally done at server start (startPinnedReplies)
    const rows = (await s.execute(
      `select r.id::text as id, r.sender_id, r.received_at::text as received_at, ` +
        `(select json_agg(p.place_name order by p.created_at) from pins p where p.reel_id = r.id) as names ` +
        `from reels r where r.status = 'placed' and r.sender_id is not null and r.received_at > ${lit(since)} ` +
        `and not exists (select 1 from kv where kv.k = 'told:' || r.id::text) order by r.received_at`,
    )) as { id: string; sender_id: string; received_at: string; names: string[] | null }[];
    const ids = groupPinned(rows, now, opts.windowOf).flatMap((g) => g.reelIds).filter((id) => UUID.test(id));
    if (!ids.length) return [];
    const got = await s.execute(
      `insert into kv (k, v) select 'told:' || id, 'sending' from unnest(array[${ids.map(lit).join(', ')}]) as id ` +
        `on conflict (k) do nothing returning substr(k, 6) as id`,
    );
    const mine = new Set(got.map((r) => String(r.id)));
    return groupPinned(rows.filter((r) => mine.has(r.id)), now, opts.windowOf);
  });

  // 2. Send; 3. record (or free the claim of a failed send, so the next run tries again).
  const done: string[] = [];
  const undo: string[] = [];
  for (const g of due) {
    try {
      await send(g.to, pinnedText(g.names));
      res.sent++;
      res.reels += g.reelIds.length;
      done.push(...g.reelIds);
    } catch (e) {
      res.failed++;
      // `permanent`: the person blocked the bot, so trying again would never work.
      ((e as { permanent?: boolean })?.permanent ? done : undo).push(...g.reelIds);
      log(`[pinned] reply to ${g.to} failed: ${errMsg(e)}`);
    }
  }
  if (done.length || undo.length)
    await use(async (s) => {
      const keys = (ids: string[]) => ids.map((id) => lit(`told:${id}`)).join(', ');
      if (done.length) await s.execute(`update kv set v = ${lit(new Date(now).toISOString())} where k in (${keys(done)})`);
      if (undo.length) await s.execute(`delete from kv where k in (${keys(undo)})`);
    });
  return res;
}
