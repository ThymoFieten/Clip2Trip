import { Store } from '../../lib/local/store.js';

// Starting a PGlite database takes seconds, so a test file starts one and every test gets it emptied. Each call
// returns its own handle (plan-fixture.ts keeps trips per handle). The database is never closed: the process ends.
let base: Promise<Store> | null = null;

export async function memStore(): Promise<Store> {
  const s = await (base ??= Store.open(':memory:'));
  const tables = await s.execute(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public' and tablename <> 'kv'`);
  await s.execute(`truncate ${tables[0]!.t} restart identity cascade; delete from kv where k <> 'schema_version'`);
  return Object.create(s);
}
