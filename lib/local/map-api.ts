/**
 * What the map may read and change in the local store, as fixed operations (no SQL from the page).
 * The MCP server offers them as three tools: `load_map` and `reel_frames` (read-only) and `save_changes`
 * (a list of the changes below, run in ONE transaction, so a batch of processed reels is one consent prompt).
 * Before 2026-12-14 the map sent SQL through `execute_sql` / `query`; those tools are now off unless
 * CLIP2TRIP_SQL_TOOLS=1 (developer use).
 */
import { z } from 'zod';
import { JOIN_LAST, WELCOME } from './channels/channel.js';
import { plain, type Store } from './store.js';

/**
 * Which map and which server fit together: count up when the map starts to need something an older server can't do.
 * map.html has the same number (a test compares them) and says so when they differ; every release of one keeps working
 * with the other as far as it can.
 */
export const API = 3; // 3: pull takes `results` (read results the desktop app wouldn't save after a click)

type Row = Record<string, unknown>;
type Q = (sql: string, params?: unknown[]) => Promise<Row[]>;

const CATEGORIES = ['hike', 'viewpoint', 'beach', 'food', 'stay', 'activity', 'town', 'other'] as const;
const STATUSES = ['new', 'processing', 'placed', 'unplaced', 'skipped', 'error'] as const;
export const EVIDENCE = ['tag', 'caption', 'note', 'voiceover', 'on_screen', 'visual'] as const;
/** A reel keeps its frames while it can still be read (again); placing or skipping it drops them. */
const KEEP_FRAMES = new Set<string>(['new', 'processing', 'error', 'unplaced']);
/** How long a page's claim on a reel holds (seconds); see claim_reels. */
const CLAIM_S = 1800;

// Same id check as the page (UUID_RE): any 8-4-4-4-12 hex id, whatever its version digit.
const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform((s) => s.toLowerCase());
const txt = (n: number) => z.string().transform((s) => s.replace(/\u0000/g, '').slice(0, n));
const optTxt = (n: number) => txt(n).nullish().transform((s) => (s ? s : null));
const cc = z.string().regex(/^[A-Z]{2}$/).nullish().transform((s) => s ?? null);
const lat = z.number().finite().min(-90).max(90).transform((v) => Math.round(v * 1e6) / 1e6);
const lng = z.number().finite().min(-180).max(180).transform((v) => Math.round(v * 1e6) / 1e6);
/** A sender id: Instagram's plain number, or another channel's with its name in front ("telegram:123"). */
const igsid = z.string().regex(/^(?:[a-z]{2,20}:)?\d{1,30}$/);
const page = z.string().regex(/^[a-z0-9]{4,40}$/);

const pin = z.object({
  id,
  place_name: txt(160).transform((s) => s.trim() || 'Unnamed place'),
  region: optTxt(80),
  lat,
  lng,
  category: z.string().transform((c) => ((CATEGORIES as readonly string[]).includes(c) ? c : 'other')),
  blurb: optTxt(2000),
  time_needed: optTxt(80),
  confidence: z.number().finite().nullish().transform((v) => (v == null ? null : Math.round(Math.min(1, Math.max(0, v)) * 100) / 100)),
  manual: z.boolean().default(false),
  country: cc,
  geo_source: z.enum(['osm', 'claude', 'manual']).nullish(),
  precision: z.enum(['exact', 'area', 'region']).nullish(),
  evidence: z.enum(EVIDENCE).nullish(),
  evidence_quote: optTxt(200),
});

const doc = z.record(z.string(), z.unknown());
/** A trip's documents as the map stores them; `stamp` says which version it is. */
export const PLAN = z.object({ id, name: txt(200), stamp: z.string().max(60), trip: doc, days: z.array(doc).max(400) });
const PLAN_COPIES = 5;

/** The map's trace of one reading (see reels.read); kept small, the page writes what it measured. */
const read = z
  .object({
    v: z.number().int().min(0).max(1000),
    at: z.string().max(40).optional(),
    model: z.string().max(120).nullish(),
    tier: z.string().max(20).nullish(),
    calls: z.number().int().min(0).max(100),
    seconds: z.number().min(0).max(36_000).optional(),
    images: z.number().int().min(0).max(100).optional(),
    tokens_in: z.number().int().min(0).optional(),
    tokens_out: z.number().int().min(0).optional(),
    places: z
      .array(z.object({ name: txt(160).nullish(), country: z.string().max(2).nullish(), lat: z.number().nullish(), lng: z.number().nullish(), evidence: z.string().max(20).nullish() }))
      .max(50)
      .optional(),
  })
  .nullish();

const CHANGE = z.discriminatedUnion('type', [
  /** Replace a reel's pins (ids that stay are updated in place, so trip plans keep pointing at them) and set its status. */
  z.object({ type: z.literal('place_reel'), reel_id: id, status: z.enum(STATUSES), error: optTxt(1000), pins: z.array(pin).min(1).max(50), read }),
  z.object({ type: z.literal('reel_status'), reel_id: id, status: z.enum(STATUSES), error: optTxt(1000), read }),
  /** "Tell Claude where": adds "Where: …" to the note, drops the pins, back in the queue (processing = download first). */
  z.object({ type: z.literal('tell_where'), reel_id: id, where: txt(200), status: z.enum(['new', 'processing']) }),
  z.object({ type: z.literal('move_pins'), pin_ids: z.array(id).min(1).max(5000), lat, lng, country: cc }),
  z.object({ type: z.literal('delete_pin'), pin_id: id }),
  /** Edit one pin; `others` (the rest of its merged place) get the same name, category, region, country and time. */
  z.object({
    type: z.literal('edit_pin'),
    pin_id: id,
    place_name: txt(160),
    category: z.enum(CATEGORIES),
    blurb: optTxt(2000),
    time_needed: optTxt(80),
    region: optTxt(80),
    country: cc,
    others: z.array(id).max(5000).default([]),
  }),
  /** Settings → Pin locations: OpenStreetMap points for pins not placed by hand. */
  z.object({ type: z.literal('osm_moves'), moves: z.array(z.object({ pin_id: id, lat, lng, precision: z.enum(['exact', 'area', 'region']).nullish() })).min(1).max(20000) }),
  z.object({ type: z.literal('accept_join'), user_id: id, igsid, name: txt(40).refine((s) => s.trim() !== ''), username: z.string().max(60).nullish() }),
  z.object({ type: z.literal('link_join'), user_id: id, igsid, username: z.string().max(60).nullish() }),
  z.object({ type: z.literal('join_status'), igsid, status: z.enum(['new', 'ignored']) }),
  /** Claim waiting reels for one open map (page id), so two maps never ask Claude about the same reel. Also renews. */
  z.object({ type: z.literal('claim_reels'), page, reel_ids: z.array(id).min(1).max(20000) }),
  z.object({ type: z.literal('release_claims'), page }),
  /** Copies of trip plans (they live in the map's own storage), so a lost trip can be put back: one a day, the newest 5 per trip. */
  z.object({ type: z.literal('keep_plans'), plans: z.array(PLAN).min(1).max(100) }),
  z.object({ type: z.literal('set_setting'), key: z.literal('pin_replies'), value: z.enum(['on', 'off']) }),
]);
export type Change = z.output<typeof CHANGE>;
// Caps far above real use: one change over a cap would fail a whole batch (all or nothing).
export const CHANGES = z.array(CHANGE).min(1).max(2000);

interface SaveResult {
  /** Of the pin ids in place_reel changes, the ones that exist now. */
  pins: string[];
  /** Of the reel ids in claim_reels changes, the ones this page holds now. */
  claimed: string[];
}

const rows = async (tx: { query: <T>(s: string, p?: unknown[]) => Promise<{ rows: T[] }> }, sql: string, params?: unknown[]) =>
  (await tx.query<Row>(sql, params)).rows.map((r) => plain(r) as Row);

/** Run the changes in one transaction: all or nothing. */
export async function saveChanges(s: Store, input: unknown): Promise<SaveResult> {
  const changes = CHANGES.parse(input);
  return s.db.transaction(async (tx) => {
    const q: Q = (sql, params) => rows(tx, sql, params);
    const pinIds: string[] = [];
    const claims = new Map<string, string[]>(); // page → reel ids
    for (const c of changes) {
      await apply(q, c);
      if (c.type === 'place_reel') pinIds.push(...c.pins.map((p) => p.id));
      if (c.type === 'claim_reels') claims.set(c.page, [...(claims.get(c.page) ?? []), ...c.reel_ids]);
    }
    const pins = pinIds.length ? (await q(`select id::text as id from pins where id = any($1::uuid[])`, [pinIds])).map((r) => String(r.id)) : [];
    const claimed: string[] = [];
    for (const [pg, ids] of claims) {
      const got = await q(`select substr(k, 7) as id from kv where k = any($1::text[]) and split_part(v, ' ', 1) = $2`, [ids.map((i) => 'claim:' + i), pg]);
      claimed.push(...got.map((r) => String(r.id)));
    }
    return { pins, claimed };
  });
}

const dropFrames = (q: Q, reelId: string) => q(`delete from reel_frames where reel_id = $1`, [reelId]);
// A claim value is "<page> <epoch s>"; CASE: the cast runs only on claim values.
const OLD_CLAIM = (v: string) => `(case when ${v} ~ '^[^ ]+ [0-9]+$' then split_part(${v}, ' ', 2)::bigint end) < extract(epoch from now())::bigint - ${CLAIM_S}`;

async function setStatus(q: Q, c: { reel_id: string; status: string; error: string | null; read?: unknown }): Promise<void> {
  await q(`update reels set status = $2, error = $3, read = coalesce($4::jsonb, read) where id = $1`, [c.reel_id, c.status, c.error, c.read ? JSON.stringify(c.read) : null]);
  if (!KEEP_FRAMES.has(c.status)) await dropFrames(q, c.reel_id);
  // A settled reel needs no claim: kept, it would hold the reel for 30 min after "Tell Claude where" sends it back.
  if (['placed', 'unplaced', 'skipped'].includes(c.status)) await q(`delete from kv where k = $1`, ['claim:' + c.reel_id]);
}
/** The request is done; the next Update reads every chat again, so their earlier reels come in. */
async function letIn(q: Q, igsid: string): Promise<void> {
  await q(`delete from join_requests where igsid = $1`, [igsid]);
  await q(`delete from kv where k = $2::text || $1::text`, [igsid, JOIN_LAST]);
  await q(`delete from kv where k like 'conv:%'`);
}

async function apply(q: Q, c: Change): Promise<void> {
  switch (c.type) {
    case 'place_reel': {
      const ids = c.pins.map((p) => p.id);
      await q(`delete from pins where reel_id = $1 and id <> all($2::uuid[])`, [c.reel_id, ids]);
      for (const [i, p] of c.pins.entries()) {
        const geo = p.geo_source ?? (p.manual ? 'manual' : 'claude');
        const prec = p.precision ?? (p.manual ? 'exact' : null);
        await q(
          `insert into pins (id, reel_id, created_at, place_name, region, lat, lng, category, blurb, time_needed, confidence, manual, country, geo_source, precision, evidence, evidence_quote)
           values ($1, $2, now() + make_interval(secs => $3::float8 / 1000), $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
           on conflict (id) do update set reel_id = excluded.reel_id, created_at = excluded.created_at, place_name = excluded.place_name,
             region = excluded.region, lat = excluded.lat, lng = excluded.lng, category = excluded.category, blurb = excluded.blurb,
             time_needed = excluded.time_needed, confidence = excluded.confidence, manual = excluded.manual, country = excluded.country,
             geo_source = excluded.geo_source, precision = excluded.precision, evidence = excluded.evidence, evidence_quote = excluded.evidence_quote`,
          [p.id, c.reel_id, i, p.place_name, p.region, p.lat, p.lng, p.category, p.blurb, p.time_needed, p.confidence, p.manual, p.country, geo, prec, p.evidence ?? null, p.evidence_quote],
        );
      }
      return setStatus(q, c);
    }
    case 'reel_status':
      return setStatus(q, c);
    case 'tell_where':
      await q(`delete from pins where reel_id = $1`, [c.reel_id]);
      await q(`update reels set note = coalesce(nullif(note, '') || E'\\n', '') || $2, status = $3, error = null where id = $1`, [c.reel_id, 'Where: ' + c.where, c.status]);
      return;
    case 'move_pins': {
      const moved = await q(
        `update pins set lat = $2, lng = $3, manual = true, country = coalesce($4, country), geo_source = 'manual', precision = 'exact'
         where id = any($1::uuid[]) returning reel_id`,
        [c.pin_ids, c.lat, c.lng, c.country],
      );
      const reels = [...new Set(moved.map((r) => r.reel_id).filter(Boolean))];
      if (reels.length) {
        const placed = await q(`update reels set status = 'placed', error = null where id = any($1::uuid[]) and status = 'unplaced' returning id`, [reels]);
        for (const r of placed) await dropFrames(q, String(r.id));
      }
      return;
    }
    case 'delete_pin': {
      const d = await q(`delete from pins where id = $1 returning reel_id`, [c.pin_id]);
      const reel = d[0]?.reel_id;
      if (!reel) return;
      const left = await q(`select 1 from pins where reel_id = $1 limit 1`, [reel]);
      if (!left.length) {
        await q(`update reels set status = 'skipped' where id = $1`, [reel]);
        await dropFrames(q, String(reel));
      }
      return;
    }
    case 'edit_pin': {
      const others = c.others.filter((o) => o !== c.pin_id);
      if (others.length)
        await q(`update pins set place_name = $2, category = $3, region = $4, country = $5, time_needed = $6 where id = any($1::uuid[])`, [
          others, c.place_name, c.category, c.region, c.country, c.time_needed,
        ]);
      await q(`update pins set place_name = $2, category = $3, blurb = $4, time_needed = $5, region = $6, country = $7 where id = $1`, [
        c.pin_id, c.place_name, c.category, c.blurb, c.time_needed, c.region, c.country,
      ]);
      return;
    }
    case 'osm_moves':
      for (const m of c.moves)
        await q(`update pins set lat = $2, lng = $3, geo_source = 'osm', precision = $4 where id = $1 and not manual`, [m.pin_id, m.lat, m.lng, m.precision ?? null]);
      return;
    case 'accept_join': {
      // Only an Instagram name goes into users: a name from another channel must never match someone there.
      const other = c.igsid.includes(':');
      const user = !other && c.username ? c.username.trim().replace(/^@/, '').toLowerCase() || null : null;
      await q(
        `insert into users (id, name, slot, igsid, ig_username)
         select $1, $2, coalesce(max(slot), 0) + 1, $3, case when $4::text is null or exists (select 1 from users where ig_username = $4) then null else $4 end from users`,
        [c.user_id, c.name.trim(), other ? null : c.igsid, user],
      );
      if (other) await q(`insert into user_links (sender_id, user_id, username) values ($1, $2, $3)`, [c.igsid, c.user_id, c.username ?? null]);
      // The bot tells them at the next poll (channels/channel.ts), when their last message is recent enough to answer.
      await q(`insert into kv (k, v) select $2::text || $1::text, v from kv where k = $3::text || $1::text on conflict (k) do update set v = excluded.v`, [c.igsid, WELCOME, JOIN_LAST]);
      return letIn(q, c.igsid);
    }
    case 'link_join': // the same person as someone already on the map, writing from another account or channel
      await q(
        `insert into user_links (sender_id, user_id, username) values ($1, $2, $3)
         on conflict (sender_id) do update set user_id = excluded.user_id, username = excluded.username, linked_at = now()`,
        [c.igsid, c.user_id, c.username ?? null],
      );
      return letIn(q, c.igsid);
    case 'join_status':
      await q(`update join_requests set status = $2 where igsid = $1`, [c.igsid, c.status]);
      if (c.status === 'ignored') await q(`delete from held_messages where sender_id = $1`, [c.igsid]);
      return;
    case 'claim_reels':
      await q(`delete from kv where k like 'claim:%' and ${OLD_CLAIM('v')}`);
      await q(
        `insert into kv (k, v) select 'claim:' || r.id, $2 || ' ' || extract(epoch from now())::bigint from reels r
         where r.id = any($1::uuid[]) and r.status in ('new', 'error')
         on conflict (k) do update set v = excluded.v where split_part(kv.v, ' ', 1) = $2 or ${OLD_CLAIM('kv.v')}`,
        [c.reel_ids, c.page],
      );
      return;
    case 'release_claims':
      await q(`delete from kv where k like 'claim:%' and split_part(v, ' ', 1) = $1`, [c.page]);
      return;
    case 'keep_plans':
      for (const p of c.plans) {
        const at = new Date().toISOString();
        await q(`insert into kv (k, v) values ($1, $2) on conflict (k) do update set v = excluded.v`, [`plan:${p.id}:${at.slice(0, 10)}`, JSON.stringify({ ...p, at })]);
        await q(`delete from kv where k in (select k from kv where k like $1 order by k desc offset ${PLAN_COPIES})`, [`plan:${p.id}:%`]);
      }
      return;
    case 'set_setting':
      await q(`insert into kv (k, v) values ($1, $2) on conflict (k) do update set v = excluded.v`, [c.key, c.value]);
      return;
  }
}

// ---------- Reads ----------

// The newest 500 reels, plus every reel that has a pin (so an old pin keeps its caption, link and hint state).
// Shared posts (kind unsupported) come along with whether the bot asked for the link.
const Q_REELS =
  `select id, user_id, sender_name, kind, caption, note, transcript, status, error, received_at, reel_video_id, source, permalink, media_via,
     exists (select 1 from reel_frames f where f.reel_id = reels.id) as has_frames,
     exists (select 1 from kv where kv.k = 'replied:' || reels.mid) as asked
   from reels where kind in ('ig_reel','ig_post','note','unsupported')
     and (id in (select reel_id from pins) or id in (select id from reels order by received_at desc limit 500))`;
const Q_PINS = `select p.*, r.user_id from pins p left join reels r on r.id = p.reel_id`;
const Q_LOAD = `select jsonb_build_object(
  'api', ${API},
  'plans', (select coalesce(jsonb_agg(jsonb_build_object('key', substr(k, 6), 'id', v::jsonb->'id', 'name', v::jsonb->'name', 'stamp', v::jsonb->'stamp',
      'at', v::jsonb->'at') order by v::jsonb->>'at' desc), '[]'::jsonb) from kv where k like 'plan:%'),
  'reels', (select coalesce(jsonb_agg(to_jsonb(x) order by x.received_at desc), '[]'::jsonb) from (${Q_REELS}) x),
  'pins', (select coalesce(jsonb_agg(to_jsonb(y) order by y.created_at, y.id), '[]'::jsonb) from (${Q_PINS}) y),
  'users', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'slot', slot) order by slot), '[]'::jsonb) from users),
  'trips', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'country', t.country, 'countries', t.countries,
      'owner_id', t.owner_id, 'created_at', t.created_at,
      'members', (select coalesce(jsonb_agg(m.user_id), '[]'::jsonb) from trip_members m where m.trip_id = t.id),
      'excluded', (select coalesce(jsonb_agg(e.pin_id), '[]'::jsonb) from trip_exclusions e where e.trip_id = t.id)) order by t.created_at), '[]'::jsonb) from trips t),
  'requests', (select coalesce(jsonb_agg(jsonb_build_object('igsid', igsid, 'username', username, 'name', name, 'status', status,
      'first_at', first_at, 'asked_at', asked_at) order by first_at), '[]'::jsonb) from join_requests),
  'settings', jsonb_build_object('pin_replies', coalesce((select v from kv where k = 'pin_replies'), 'on'))) as j`;

interface MapData {
  api: number;
  /** Copies of trip plans kept here (keep_plans), newest first, without their contents. */
  plans: Row[];
  reels: Row[];
  pins: Row[];
  users: Row[];
  trips: Row[];
  requests: Row[];
  settings: { pin_replies: 'on' | 'off' };
}

/** Everything the map shows, in one read (~330 KB for ~300 pins). */
export async function loadMap(s: Store): Promise<MapData> {
  const [r] = await s.query(Q_LOAD);
  const j = r?.j;
  return (typeof j === 'string' ? JSON.parse(j) : j) as MapData;
}

export const LOAD_ARGS = z.object({ plan: z.string().regex(/^[0-9a-f-]{36}:\d{4}-\d{2}-\d{2}$/i).optional() });

/** One kept copy of a trip plan, whole (`key` as in loadMap's `plans`). */
export async function loadPlanCopy(s: Store, key: string): Promise<{ plan: z.output<typeof PLAN> }> {
  const v = await s.getKv('plan:' + key);
  if (!v) throw new Error('That copy is gone.');
  return { plan: JSON.parse(v) };
}

export const FRAMES_ARGS = z.object({ reel_id: id, idx: z.array(z.number().int().min(0).max(1000)).max(12).default([]) });

/** A reel's frame count, and the frames at `idx` (at most 12 per call: keeps each reply small). */
export async function reelFrames(s: Store, input: unknown): Promise<{ count: number; frames: { idx: number; b64: string }[] }> {
  const a = FRAMES_ARGS.parse(input);
  return s.db.transaction(async (tx) => {
    await tx.exec('set transaction read only');
    const [n] = await rows(tx, `select count(*)::int as n from reel_frames where reel_id = $1`, [a.reel_id]);
    const frames = a.idx.length
      ? (await rows(tx, `select idx, jpeg_b64 from reel_frames where reel_id = $1 and idx = any($2::int[]) order by idx`, [a.reel_id, a.idx])).map((f) => ({
          idx: Number(f.idx),
          b64: String(f.jpeg_b64 ?? ''),
        }))
      : [];
    await tx.rollback();
    return { count: Number(n?.n) || 0, frames };
  });
}
