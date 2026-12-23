/**
 * The standalone map's own storage (what the claude.ai artifact's `db` holds there): trips and their plans, as JSON
 * documents by path ("trips/<id>", "trips/<id>/days/<n>"). Kept in the local store's kv table as `doc:<path>`, with a
 * change counter `doc_rev` the page polls (artifact/runtime/standalone.js), so a second tab or a phone sees changes too.
 * The poll is answered from memory while the database's change stamp stays the same: it opens nothing.
 * A write can say what the page based it on (`was`); when the document is something else by now, nothing of that write
 * is saved and the answer says `conflict`.
 */
import { z } from 'zod';
import type { UseStore } from '../local/shared-store.js';

export const DOC_PREFIX = 'doc:';
const REV = 'doc_rev';
const PATH = /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_.:-]+)*$/;
/** A writer that crashed never changed the stamp: look in the database itself this often anyway. */
const RECHECK_MS = 5 * 60_000;

const DATA = z.record(z.string(), z.unknown()).nullable();
const DOC_WRITE = z.object({
  ops: z
    .array(
      z.object({
        path: z.string().max(300).regex(PATH),
        /** null deletes the document. */
        data: DATA,
        /** The document this write was made from (null: there was none). Left out: write whatever is there. */
        was: DATA.optional(),
      }),
    )
    .min(1)
    .max(500),
});

interface DocsAnswer {
  rev: number;
  /** All documents, only when they changed since `since` (else omitted). */
  docs?: Record<string, unknown>;
}

export interface DocStore {
  read(since?: number): Promise<DocsAnswer>;
  /** Writes and deletes, all or nothing; answers the new change counter. */
  write(input: unknown): Promise<{ rev: number; conflict?: string }>;
}

/** `stamp`: the database's change stamp (readRev), '' when there is none. */
export function docStore(use: UseStore, stamp: () => string, now = Date.now): DocStore {
  let kept: { stamp: string; at: number; rev: number; docs: Record<string, unknown> } | null = null;

  async function load() {
    const was = stamp(); // before reading, so a write meanwhile makes the next read look again
    const { rev, rows } = await use(async (s) => ({ rev: Number((await s.getKv(REV)) ?? 0), rows: await s.listKv(DOC_PREFIX) }), { read: true });
    const docs: Record<string, unknown> = {};
    for (const { k, v } of rows) {
      try {
        docs[k.slice(DOC_PREFIX.length)] = JSON.parse(v);
      } catch { /* a broken row is skipped, never fatal */ }
    }
    return (kept = { stamp: was, at: now(), rev, docs });
  }

  return {
    async read(since) {
      const d = kept && kept.stamp && kept.stamp === stamp() && now() - kept.at < RECHECK_MS ? kept : await load();
      return since === d.rev ? { rev: d.rev } : { rev: d.rev, docs: d.docs };
    },
    async write(input) {
      const { ops } = DOC_WRITE.parse(input);
      kept = null;
      return use((s) =>
        s.db.transaction(async (tx) => {
          const one = async (sql: string, p: unknown[]) => (await tx.query<{ v: string }>(sql, p)).rows[0]?.v ?? null;
          for (const op of ops) {
            if (op.was === undefined) continue;
            const v = await one('select v from kv where k = $1', [DOC_PREFIX + op.path]);
            if ((v === null ? 'null' : JSON.stringify(JSON.parse(v))) !== JSON.stringify(op.was)) {
              return { rev: Number((await one('select v from kv where k = $1', [REV])) ?? 0), conflict: op.path };
            }
          }
          for (const op of ops) {
            if (op.data === null) await tx.query('delete from kv where k = $1', [DOC_PREFIX + op.path]);
            else await tx.query('insert into kv (k, v) values ($1, $2) on conflict (k) do update set v = excluded.v', [DOC_PREFIX + op.path, JSON.stringify(op.data)]);
          }
          const rev = await one(`insert into kv (k, v) values ($1, '1') on conflict (k) do update set v = (kv.v::bigint + 1)::text returning v`, [REV]);
          return { rev: Number(rev) };
        }),
      );
    },
  };
}
