/**
 * The local database's tables, and the one number that says which version of them a database has.
 *
 * Changing a table: edit TABLES (idempotent: `create … if not exists`, `alter table … add column if not exists`) and
 * count SCHEMA_VERSION up. A database with a lower number is upgraded on the next open, after its rows are saved next
 * to it; one with a higher number was made by a newer Clip2Trip and is refused. test/schema.test.ts fails when TABLES
 * changed and the number did not. Servers from before 2026-12-20 know no number and leave such a database as it is.
 *
 * Nothing reads or writes trips, trip_members and trip_exclusions any more: trips live in the map's own storage
 * (`npm start`: in kv, lib/web/docs.ts). The tables stay, because a database or backup from before 2026-12-11 can still
 * have rows in them, and a restore leaves out the rows of a table that is not here. Taking them out safely would need
 * more code than they are.
 */
import type { PGlite } from '@electric-sql/pglite';

export const SCHEMA_VERSION = 2;
const KEY = 'schema_version';

export const TABLES = `
create table if not exists users (
  id          uuid primary key default gen_random_uuid(),
  igsid       text unique,
  ig_username text unique,
  name        text not null,
  slot        int unique not null check (slot between 1 and 10),
  created_at  timestamptz default now()
);
create table if not exists reels (
  id            uuid primary key default gen_random_uuid(),
  mid           text unique not null,
  sender_id     text, sender_name text,
  kind          text,
  reel_video_id text,
  caption text, note text, transcript text,
  status        text not null default 'new',
  error         text,
  received_at   timestamptz default now(),
  raw           jsonb,
  permalink     text,
  user_id       uuid references users(id),
  source        text,
  media_via     text
);
create table if not exists reel_frames (
  reel_id  uuid references reels(id) on delete cascade,
  idx      int, jpeg_b64 text,
  primary key (reel_id, idx)
);
create table if not exists pins (
  id          uuid primary key default gen_random_uuid(),
  reel_id     uuid references reels(id) on delete set null,
  place_name  text, region text,
  lat double precision, lng double precision,
  category    text, blurb text, time_needed text,
  confidence  real,
  manual      boolean default false,
  created_at  timestamptz default now(),
  country     text,
  geo_source  text,
  precision   text
);
-- Where Claude found the place's name (tag | caption | note | voiceover | on_screen | visual) and the words; the map
-- checks the words against the reel's text before it trusts a place. Added after the first local stores existed.
alter table pins add column if not exists evidence       text;
alter table pins add column if not exists evidence_quote text;
-- How the model read the reel (the map's trace): prompt version, model, tier, calls, seconds, images, tokens, and the
-- places it named before any correction. npm run reels -- report holds the map as it is now against it.
alter table reels add column if not exists read jsonb;
create table if not exists trips (
  id       uuid primary key default gen_random_uuid(),
  name     text not null,
  country  text not null,
  owner_id uuid not null references users(id),
  created_at timestamptz default now()
);
-- ISO alpha-2 list, first = main country.
alter table trips add column if not exists countries text[] not null default '{}';
update trips set countries = array[upper(country)] where countries = '{}' and country is not null;
create table if not exists trip_members (
  trip_id uuid references trips(id) on delete cascade,
  user_id uuid references users(id),
  primary key (trip_id, user_id)
);
create table if not exists trip_exclusions (
  trip_id uuid references trips(id) on delete cascade,
  pin_id  uuid references pins(id) on delete cascade,
  primary key (trip_id, pin_id)
);
create table if not exists geocode_cache (
  q text not null, cc text not null, results jsonb not null,
  fetched_at timestamptz not null default now(),
  primary key (q, cc)
);
create table if not exists kv (k text primary key, v text);
-- People not in users who DMed the bot: the bot asks their name once, the map lets them in (Accept) or not (Ignore).
create table if not exists join_requests (
  igsid      text primary key,
  username   text,
  name       text,
  status     text not null default 'new' check (status in ('new', 'ignored')),
  asked_at   timestamptz,
  first_at   timestamptz not null default now()
);
-- Both igsid columns hold a sender id. Instagram's is a plain number and sits in users.igsid; every other channel's
-- starts with the channel ("telegram:123") and is linked to its person here, only by the owner (Accept in the map, or setup).
create table if not exists user_links (
  sender_id  text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  username   text,
  linked_at  timestamptz not null default now()
);
-- Messages of people who are not let in yet, for channels that hand out a message only once (Telegram). Stored as reels
-- after Accept, deleted on Ignore and after 30 days.
create table if not exists held_messages (
  id        text primary key,
  sender_id text not null,
  raw       jsonb not null,
  held_at   timestamptz not null default now()
);
create index if not exists reels_status_idx on reels (status);
create index if not exists reels_user_received_idx on reels (user_id, received_at);
create index if not exists pins_reel_id_idx on pins (reel_id);
create index if not exists pins_country_idx on pins (country);
-- Routed travel times (travel_time), so the same leg is asked once. key = "profile:lat,lng;lat,lng" (4 decimals).
create table if not exists route_cache (
  key        text primary key,
  minutes    real not null,
  km         real not null,
  fetched_at timestamptz not null default now()
);
`;

// Once, for a database from before the number: what earlier versions left behind. Trip plans moved into the map's own
// storage (2026-12-11), and a placed or skipped reel keeps no frames.
const CLEAN_UP = `
drop trigger if exists pins_keep_plan_place on pins;
drop function if exists pins_keep_plan_place();
drop table if exists trip_items;
drop table if exists trip_days;
drop table if exists trip_stops;
drop table if exists trip_wish;
drop function if exists bump_plan_rev();
drop trigger if exists trips_countries on trips;
drop function if exists trips_fill_countries();
alter table trips drop column if exists start_date;
alter table trips drop column if exists end_date;
alter table trips drop column if exists start_place;
alter table trips drop column if exists end_place;
alter table trips drop column if exists transport;
alter table trips drop column if exists prefs;
alter table trips drop column if exists phase;
alter table trips drop column if exists plan_rev;
delete from reel_frames f using reels r where r.id = f.reel_id and r.status in ('placed', 'skipped');
`;

/** Make or upgrade the tables when the database's number is not this version's. `beforeUpgrade`: save its rows first. */
export async function ensureSchema(db: PGlite, beforeUpgrade?: () => Promise<void>): Promise<void> {
  const known = (await db.query(`select 1 from pg_tables where schemaname = 'public' and tablename = 'kv'`)).rows.length > 0;
  const has = known ? Number((await db.query<{ v: string }>('select v from kv where k = $1', [KEY])).rows[0]?.v ?? 0) : 0;
  if (has === SCHEMA_VERSION) return;
  if (has > SCHEMA_VERSION) {
    throw new Error('This database was last used by a newer Clip2Trip. Update this one (install the new clip2trip extension, or pull the repo), then quit and reopen the Claude app.');
  }
  if (known) await beforeUpgrade?.();
  await db.transaction(async (tx) => {
    await tx.exec(TABLES);
    if (known && has < 1) await tx.exec(CLEAN_UP);
    await tx.query('insert into kv (k, v) values ($1, $2) on conflict (k) do update set v = excluded.v', [KEY, String(SCHEMA_VERSION)]);
  });
}
