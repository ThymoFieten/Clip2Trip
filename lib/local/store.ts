/**
 * Local store: real Postgres embedded in Node (PGlite), one folder on the user's own computer.
 * The tables are in schema.ts.
 * Only one process may open the folder at a time (lock.ts); long-running processes use SharedStore (shared-store.ts),
 * which holds it only during a burst of calls.
 */
import { PGlite } from '@electric-sql/pglite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { exportRows, type Export } from './export.js';
import { lockPath, pidAlive, takeLock, type Lock } from './lock.js';
import { bumpRev } from './rev.js';
import { ensureSchema } from './schema.js';

type ReelKind = 'ig_reel' | 'ig_post' | 'note' | 'unsupported';
type ReelStatus = 'new' | 'processing' | 'placed' | 'unplaced' | 'skipped' | 'error' | 'unsupported';

export interface LocalUser {
  id: string;
  name: string;
  slot: number;
  /** Instagram-scoped id of this person as seen by the bot (filled on their first DM). */
  igsid: string | null;
  /** Their Instagram username (lower case), used to link the igsid when their first DM arrives. */
  ig_username: string | null;
}

export interface LocalReel {
  id: string;
  mid: string;
  user_id: string | null;
  sender_id: string | null;
  sender_name: string | null;
  kind: ReelKind;
  source: string | null;
  permalink: string | null;
  caption: string | null;
  note: string | null;
  transcript: string | null;
  status: ReelStatus;
  error: string | null;
  /** How the media was fetched: yt-dlp | embed | cover | none */
  media_via: string | null;
  /** ISO timestamp */
  received_at: string;
  raw: unknown;
}

interface JoinRequest {
  /** The sender id: Instagram's plain number, or "telegram:<id>". */
  igsid: string;
  username: string | null;
  /** What they answered when the bot asked their name (null until then). */
  name: string | null;
  status: 'new' | 'ignored';
  /** When the bot asked their name (ISO), null when not (yet) asked. */
  asked_at: string | null;
  first_at: string;
}

type NewLocalReel = Pick<LocalReel, 'mid' | 'kind' | 'status'> &
  Partial<Omit<LocalReel, 'id' | 'mid' | 'kind' | 'status'>>;
export type LocalReelPatch = Partial<Omit<LocalReel, 'id' | 'mid'>>;

const REEL_COLS = [
  'user_id', 'sender_id', 'sender_name', 'kind', 'source', 'permalink', 'caption', 'note', 'transcript',
  'status', 'error', 'media_via', 'received_at', 'raw',
] as const;

type Row = Record<string, any>;

/** "@Some.User " → "some.user" */
function normUsername(u: string): string {
  return u.trim().replace(/^@/, '').toLowerCase();
}

/** Postgres values → plain JSON-safe values (Date → ISO string, bigint → number). */
export function plain(v: unknown): any {
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint') return Number(v);
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object' && !(v instanceof Uint8Array)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

export class Store {
  private constructor(
    readonly db: PGlite,
    private readonly dir: string,
    private readonly lock: Lock | null,
  ) {}

  /** Open (and create) the database folder; ':memory:' for tests. */
  static async open(dir: string): Promise<Store> {
    let lock: Lock | null = null;
    if (dir !== ':memory:') {
      mkdirSync(dir, { recursive: true });
      lock = takeLock(lockPath(dir));
    }
    let db: PGlite | null = null;
    try {
      db = dir === ':memory:' ? new PGlite() : new PGlite(dir);
      await ensureSchema(db, async () => {
        if (lock) writeFileSync(`${resolve(dir)}.before-upgrade.json.gz`, gzipSync(JSON.stringify(await exportRows(db!))));
      });
      return new Store(db, dir, lock);
    } catch (e) {
      await db?.close().catch(() => {}); // before the lock is free: the next owner must be alone with the files
      lock?.free();
      throw e;
    }
  }

  /** The lock file is gone or someone else's: this store may no longer touch the database files. */
  lostLock(): boolean {
    return !!this.lock && !this.lock.mine();
  }

  /** `wrote: false` (only reads since opening) keeps the change stamp, so cached reads stay valid. */
  async close(opts: { wrote?: boolean } = {}): Promise<void> {
    if (this.lostLock()) {
      console.error('[store] the database lock was lost; left the files to their new owner');
      return this.lock!.free(); // closing PGlite would write over the new owner's files
    }
    try {
      await this.db.close();
    } finally {
      if (this.lock) {
        if (opts.wrote !== false) bumpRev(this.dir);
        this.lock.free();
      }
    }
  }

  /** Every row except video frames (export.ts), for the backup. Also gives the space of deleted rows back for reuse. */
  async export(): Promise<Export> {
    await this.db.exec('vacuum');
    return exportRows(this.db);
  }

  private async one<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    const r = await this.db.query<Row>(sql, params);
    return r.rows[0] ? (plain(r.rows[0]) as T) : null;
  }

  private async all<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const r = await this.db.query<Row>(sql, params);
    return r.rows.map((x) => plain(x) as T);
  }

  /**
   * Run SQL (one or more statements); rows of the last statement that returned any fields, JSON-safe. Backs the
   * developers' MCP `execute_sql` tool.
   */
  async execute(sql: string): Promise<Row[]> {
    const results = await this.db.exec(sql);
    const last = [...results].reverse().find((r) => r.fields.length) ?? results[results.length - 1];
    return (last?.rows ?? []).map(plain);
  }

  /**
   * One statement inside a READ ONLY transaction that is always rolled back, so any write fails.
   * Single statement on purpose (extended protocol refuses several): "commit; insert ..." would
   * otherwise end the read-only transaction first. Backs the MCP `query` tool, which is marked
   * read-only so the Claude app runs it without asking.
   */
  async query(sql: string): Promise<Row[]> {
    return this.db.transaction(async (tx) => {
      await tx.exec('set transaction read only');
      const r = await tx.query<Row>(sql);
      const rows = r.rows.map((x) => plain(x) as Row);
      await tx.rollback();
      return rows;
    });
  }

  // ---- users -------------------------------------------------------------

  /**
   * Add a person. Also forgets which chats were read, so the next pull reads every chat again and
   * picks up DMs this person sent before they were added (as far as the API still shows them).
   */
  async addUser(name: string, igUsername?: string | null, igsid?: string | null): Promise<LocalUser> {
    await this.db.query(`delete from kv where k like 'conv:%'`);
    if (igsid || igUsername) {
      await this.db.query("delete from join_requests where igsid = $1 or (lower(username) = $2 and igsid not like '%:%')", [igsid ?? '', igUsername ? normUsername(igUsername) : '']);
    }
    const u = await this.one<LocalUser>(
      `insert into users (name, slot, igsid, ig_username)
       values ($1, (select coalesce(max(slot), 0) + 1 from users), $2, $3)
       returning id, name, slot, igsid, ig_username`,
      [name.trim(), igsid ?? null, igUsername ? normUsername(igUsername) : null],
    );
    return u!;
  }

  listUsers(): Promise<LocalUser[]> {
    return this.all('select id, name, slot, igsid, ig_username from users order by slot');
  }

  findUserByIgsid(igsid: string): Promise<LocalUser | null> {
    return this.one('select id, name, slot, igsid, ig_username from users where igsid = $1', [igsid]);
  }

  findUserByUsername(username: string): Promise<LocalUser | null> {
    return this.one('select id, name, slot, igsid, ig_username from users where ig_username = $1', [normUsername(username)]);
  }

  /**
   * The person behind an incoming DM: by igsid, else by username (then the igsid is saved, so a
   * later username change does not matter), else by a link the owner made (linkSender). Null for people not
   * in users. A name never connects a sender of another channel: the same @name there can be someone else.
   */
  async userForSender(igsid: string, username?: string | null): Promise<LocalUser | null> {
    const byId = await this.findUserByIgsid(igsid);
    if (byId) return byId;
    const linked = await this.one<LocalUser>(
      'select u.id, u.name, u.slot, u.igsid, u.ig_username from user_links l join users u on u.id = l.user_id where l.sender_id = $1',
      [igsid],
    );
    if (linked || !username || igsid.includes(':')) return linked;
    const byName = await this.findUserByUsername(username);
    if (!byName || byName.igsid) return null; // that username is linked to another id already
    await this.db.query('update users set igsid = $1 where id = $2', [igsid, byName.id]);
    return { ...byName, igsid };
  }

  /** The Instagram account of someone already on the map; false when it is someone else's. The chats are read again. */
  async setInstagramName(userId: string, username: string): Promise<boolean> {
    const other = await this.findUserByUsername(username);
    if (other && other.id !== userId) return false;
    await this.db.query('update users set ig_username = $1 where id = $2', [normUsername(username), userId]);
    await this.db.query("delete from join_requests where lower(username) = $1 and igsid not like '%:%'", [normUsername(username)]);
    await this.db.query(`delete from kv where k like 'conv:%'`);
    return true;
  }

  /** The owner says this sender is that person: their reels go on that person's list from now on. */
  async linkSender(senderId: string, userId: string, username?: string | null): Promise<void> {
    await this.db.query(
      `insert into user_links (sender_id, user_id, username) values ($1, $2, $3)
       on conflict (sender_id) do update set user_id = excluded.user_id, username = excluded.username, linked_at = now()`,
      [senderId, userId, username ?? null],
    );
    await this.db.query('delete from join_requests where igsid = $1', [senderId]);
  }

  links(): Promise<{ sender_id: string; user_id: string; username: string | null }[]> {
    return this.all('select sender_id, user_id, username from user_links order by linked_at');
  }

  // ---- held messages (people not let in yet) -------------------------------

  async holdMessage(id: string, senderId: string, raw: unknown): Promise<void> {
    await this.db.query('insert into held_messages (id, sender_id, raw) values ($1, $2, $3) on conflict (id) do nothing', [id, senderId, JSON.stringify(raw)]);
  }

  /** Held messages of a channel (sender ids starting with `prefix`), oldest first; `linked`: only of people let in since. */
  heldMessages(prefix: string, linked: boolean): Promise<{ id: string; sender_id: string; raw: any }[]> {
    return this.all(
      `select id, sender_id, raw from held_messages h where starts_with(sender_id, $1)
       ${linked ? 'and exists (select 1 from user_links l where l.sender_id = h.sender_id)' : ''}
       order by (raw->>'date')::bigint nulls first, held_at, length(id), id`,
      [prefix],
    );
  }

  async dropHeld(ids: string[]): Promise<void> {
    if (ids.length) await this.db.query('delete from held_messages where id = any($1::text[])', [ids]);
  }

  /** Anyone can write to a bot, so what strangers send is limited: 30 days, `perSender` newest each, `total` together. */
  async trimHeld(perSender = 50, total = 1000): Promise<void> {
    await this.db.query(`delete from held_messages where held_at < now() - interval '30 days'`);
    await this.db.query(
      `delete from held_messages where id in (select id from (select id,
         row_number() over (partition by sender_id order by held_at desc, length(id) desc, id desc) as n,
         row_number() over (order by held_at desc, length(id) desc, id desc) as t from held_messages) x where n > $1 or t > $2)`,
      [perSender, total],
    );
  }

  // ---- reels -------------------------------------------------------------

  private toParam(col: string, v: unknown): unknown {
    if (v === undefined || v === null) return null;
    if (col === 'raw') return typeof v === 'string' ? v : JSON.stringify(v);
    return v;
  }

  /** Insert, ignoring a duplicate mid. Returns the new row, or null when the mid existed. */
  async insertReel(row: NewLocalReel): Promise<LocalReel | null> {
    const full: Row = { received_at: new Date().toISOString(), ...row };
    const cols = REEL_COLS.filter((c) => full[c] !== undefined);
    const vals = cols.map((c, i) => (c === 'raw' ? `$${i + 2}::jsonb` : `$${i + 2}`));
    return this.one<LocalReel>(
      `insert into reels (mid, ${cols.join(', ')}) values ($1, ${vals.join(', ')})
       on conflict (mid) do nothing returning *`,
      [row.mid, ...cols.map((c) => this.toParam(c, full[c]))],
    );
  }

  getReel(id: string): Promise<LocalReel | null> {
    return this.one('select * from reels where id = $1', [id]);
  }

  getReelByMid(mid: string): Promise<LocalReel | null> {
    return this.one('select * from reels where mid = $1', [mid]);
  }

  async updateReel(id: string, patch: LocalReelPatch): Promise<void> {
    const cols = REEL_COLS.filter((c) => c in patch);
    if (cols.length === 0) return;
    await this.db.query(
      `update reels set ${cols.map((c, i) => `${c} = $${i + 2}${c === 'raw' ? '::jsonb' : ''}`).join(', ')} where id = $1`,
      [id, ...cols.map((c) => this.toParam(c, (patch as Row)[c]))],
    );
  }

  /** Reels/posts (not notes) of a user received in [fromIso, toIso], oldest first. */
  userReelsBetween(userId: string, fromIso: string, toIso: string): Promise<LocalReel[]> {
    return this.all(
      `select * from reels where user_id = $1 and kind in ('ig_reel', 'ig_post')
       and received_at between $2 and $3 order by received_at limit 20`,
      [userId, fromIso, toIso],
    );
  }

  /** Standalone notes (status new) of a user received in [fromIso, toIso], oldest first. */
  userNotesBetween(userId: string, fromIso: string, toIso: string): Promise<LocalReel[]> {
    return this.all(
      `select * from reels where user_id = $1 and kind = 'note' and status = 'new'
       and received_at between $2 and $3 order by received_at limit 20`,
      [userId, fromIso, toIso],
    );
  }

  listReels(status?: ReelStatus): Promise<LocalReel[]> {
    return status
      ? this.all('select * from reels where status = $1 order by received_at', [status])
      : this.all('select * from reels order by received_at');
  }

  async countByStatus(): Promise<Record<string, number>> {
    const rows = await this.all<{ status: string; n: number }>('select status, count(*)::int as n from reels group by status');
    return Object.fromEntries(rows.map((r) => [r.status, r.n]));
  }

  // ---- frames ------------------------------------------------------------

  async replaceFrames(reelId: string, frames: string[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query('delete from reel_frames where reel_id = $1', [reelId]);
      for (const [i, f] of frames.entries()) {
        await tx.query('insert into reel_frames (reel_id, idx, jpeg_b64) values ($1, $2, $3)', [reelId, i, f]);
      }
    });
  }

  /** A download's result, kept only while the reel still waits for it (false: skipped or changed meanwhile). */
  async finishDownload(id: string, patch: LocalReelPatch, frames: string[] | null): Promise<boolean> {
    const cols = REEL_COLS.filter((c) => c in patch);
    return this.db.transaction(async (tx) => {
      const got = await tx.query(
        `update reels set ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} where id = $1 and status = 'processing' returning id`,
        [id, ...cols.map((c) => this.toParam(c, (patch as Row)[c]))],
      );
      if (!got.rows.length) return false;
      for (const [i, f] of (frames ?? []).entries()) {
        await tx.query(
          'insert into reel_frames (reel_id, idx, jpeg_b64) values ($1, $2, $3) on conflict (reel_id, idx) do update set jpeg_b64 = excluded.jpeg_b64',
          [id, i, f],
        );
      }
      if (frames) await tx.query('delete from reel_frames where reel_id = $1 and idx >= $2', [id, frames.length]);
      return true;
    });
  }

  async frameCount(reelId: string): Promise<number> {
    return (await this.one<{ n: number }>('select count(*)::int as n from reel_frames where reel_id = $1', [reelId]))!.n;
  }

  // ---- join requests -----------------------------------------------------

  joinRequest(igsid: string): Promise<JoinRequest | null> {
    return this.one('select * from join_requests where igsid = $1', [igsid]);
  }

  /** Create (first DM, with `first_at`) or change a request; returns it. */
  async saveJoinRequest(igsid: string, patch: Partial<Omit<JoinRequest, 'igsid'>>): Promise<JoinRequest> {
    const cols = (['username', 'name', 'status', 'asked_at', 'first_at'] as const).filter((c) => patch[c] !== undefined);
    const vals = cols.map((c) => patch[c]);
    return (await this.one<JoinRequest>(
      `insert into join_requests (igsid${cols.map((c) => `, ${c}`).join('')}) values ($1${cols.map((_, i) => `, $${i + 2}`).join('')})
       on conflict (igsid) do update set ${cols.length ? cols.map((c) => `${c} = excluded.${c}`).join(', ') : 'igsid = excluded.igsid'}
       returning *`,
      [igsid, ...vals],
    ))!;
  }

  listJoinRequests(): Promise<JoinRequest[]> {
    return this.all('select * from join_requests order by first_at');
  }

  // ---- leases (one Clip2Trip process at a time does something) ----------------

  /** The lease's token, or null while another holder has it (one older than `ms`, or whose process is gone, is taken over). */
  async takeLease(k: string, ms: number): Promise<string | null> {
    const holder = Number((await this.getKv(k))?.split('-')[0]);
    if (holder && holder !== process.pid && !pidAlive(holder)) await this.deleteKv(k);
    const token = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
    const got = await this.one<{ v: string }>(
      `insert into kv (k, v) values ($1, $2::text || ' ' || $3::text)
       on conflict (k) do update set v = excluded.v where split_part(kv.v, ' ', 2)::bigint < $4::bigint
       returning v`,
      [k, token, String(Date.now()), String(Date.now() - ms)],
    );
    return got ? token : null;
  }

  async freeLease(k: string, token: string): Promise<void> {
    await this.db.query(`delete from kv where k = $1 and split_part(v, ' ', 1) = $2`, [k, token]);
  }

  // ---- key/value (e.g. last seen conversation update) ----------------------

  async getKv(k: string): Promise<string | null> {
    return (await this.one<{ v: string }>('select v from kv where k = $1', [k]))?.v ?? null;
  }

  async setKv(k: string, v: string): Promise<void> {
    await this.db.query('insert into kv (k, v) values ($1, $2) on conflict (k) do update set v = excluded.v', [k, v]);
  }

  async deleteKv(k: string): Promise<void> {
    await this.db.query('delete from kv where k = $1', [k]);
  }

  /** Every key starting with `prefix` (a literal prefix: % and _ in it are not wildcards). */
  async listKv(prefix: string): Promise<{ k: string; v: string }[]> {
    return this.all('select k, v from kv where starts_with(k, $1) order by k', [prefix]);
  }
}
