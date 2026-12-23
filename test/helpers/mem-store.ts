import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureSchema } from '../../lib/local/schema.js';
import { Store } from '../../lib/local/store.js';

// Making a new PGlite database takes seconds, loading a copy of a finished one half a second. So the first test file
// keeps its empty database in node_modules/.cache and the others start from that. The name says what it was made from:
// another PGlite or a change in schema.ts makes a new one. Tests of the start itself use Store.open.
const schema = readFileSync(new URL('../../lib/local/schema.ts', import.meta.url));
const pglite = readFileSync(join(dirname(createRequire(import.meta.url).resolve('@electric-sql/pglite')), '../package.json'));
const cache = fileURLToPath(new URL('../../node_modules/.cache/clip2trip-test/', import.meta.url));
const file = join(cache, `empty-${createHash('sha256').update(schema).update(pglite).digest('hex').slice(0, 16)}.tar`);

async function emptyDb(): Promise<PGlite> {
  let copy: Buffer<ArrayBuffer> | null = null;
  try { copy = readFileSync(file); } catch { /* the first time */ }
  if (copy) {
    const db = new PGlite({ loadDataDir: new Blob([copy]) });
    try { await db.waitReady; return db; } catch { await db.close().catch(() => {}); } // a damaged copy: made again below
  }
  const db = new PGlite();
  await ensureSchema(db);
  const part = `${file}.${process.pid}`;
  try {
    const dump = Buffer.from(await (await db.dumpDataDir('none')).arrayBuffer());
    mkdirSync(cache, { recursive: true });
    writeFileSync(part, dump);
    renameSync(part, file); // whole or not at all: other test files are reading it
  } catch { rmSync(part, { force: true }); /* another test file was first, or the disk is full: only slower */ }
  return db;
}

async function openStore(): Promise<Store> {
  const db = await emptyDb();
  await ensureSchema(db);
  return new (Store as unknown as new (db: PGlite, dir: string, lock: null) => Store)(db, ':memory:', null);
}

// A test file starts one database and every test gets it emptied. Each call returns its own handle (plan-fixture.ts
// keeps trips per handle).
let base: Promise<Store> | null = null;

export async function memStore(): Promise<Store> {
  const s = await (base ??= openStore());
  const tables = await s.execute(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public' and tablename <> 'kv'`);
  await s.execute(`truncate ${tables[0]!.t} restart identity cascade; delete from kv where k <> 'schema_version'`);
  return Object.create(s);
}

// A database left open keeps the process alive for 10 s after the last test.
after(async () => (await base?.catch(() => null))?.db.close());
