/**
 * The database as plain rows: what a backup holds (backup.ts). Video frames are left out: they are only there until a
 * reel is read, and can be downloaded again. So are marks that mean nothing later (who is reading what right now) and
 * the key phones connect with. Rows fit a later version's tables too: columns that are new keep their default.
 */
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { SCHEMA_VERSION } from './schema.js';

export interface Export {
  format: 'clip2trip-rows';
  schema: number;
  at: string;
  tables: Record<string, Record<string, unknown>[]>;
}

const LEFT_OUT = new Set(['reel_frames']);
const PASSING = /^(lease:|fetch:|claim:|phone_|schema_)/;

export async function exportRows(db: PGlite, now = new Date()): Promise<Export> {
  const names = (await db.query<{ t: string }>(`select tablename as t from pg_tables where schemaname = 'public' order by 1`)).rows.map((r) => r.t);
  const tables: Export['tables'] = {};
  for (const t of names.filter((n) => !LEFT_OUT.has(n))) {
    const rows = (await db.query<{ j: Record<string, unknown> }>(`select to_jsonb(x) as j from "${t}" x`)).rows.map((r) => r.j);
    tables[t] = t === 'kv' ? rows.filter((r) => !PASSING.test(String(r.k))) : rows;
  }
  return { format: 'clip2trip-rows', schema: SCHEMA_VERSION, at: now.toISOString(), tables };
}

/** Fill a fresh database (its tables made by ensureSchema) with exported rows: all or nothing. */
export async function importRows(db: PGlite, from: Export): Promise<void> {
  if (from?.format !== 'clip2trip-rows' || typeof from.tables !== 'object') throw new Error('This is not a Clip2Trip backup.');
  if (from.schema > SCHEMA_VERSION) throw new Error('This backup was made by a newer Clip2Trip. Update this one first.');
  await db.transaction(async (tx) => {
    await tx.exec(`set local session_replication_role = 'replica'`); // rows point at each other: any order will do
    for (const [t, rows] of Object.entries(from.tables)) {
      const cols = (await columns(tx, t)).filter((c) => rows.some((r) => c in r));
      if (!cols.length) continue; // an empty table, or one this version no longer has
      const list = cols.map((c) => `"${c}"`).join(', ');
      await tx.query(`insert into "${t}" (${list}) select ${list} from jsonb_populate_recordset(null::"${t}", $1::jsonb)`, [JSON.stringify(rows)]);
    }
    // Waiting for Claude, but their frames are not in a backup: the next Update downloads them again.
    await tx.exec(`update reels set status = 'processing' where status = 'new' and permalink is not null`);
  });
}

async function columns(tx: Transaction, table: string): Promise<string[]> {
  const r = await tx.query<{ c: string }>(`select column_name as c from information_schema.columns where table_schema = 'public' and table_name = $1`, [table]);
  return r.rows.map((x) => x.c);
}
