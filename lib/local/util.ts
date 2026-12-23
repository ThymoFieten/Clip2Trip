/** Small things every part of the local app uses. No imports here, so anything may import it. */

/** What went wrong, as text. */
export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** The same, cut to fit a database column, a toast or a log line. */
export const errMsg = (e: unknown): string => errText(e).slice(0, 300);

type Setting = 'HOME' | 'CHANNELS' | 'PORT' | 'SQL_TOOLS' | 'TRY_HOME' | 'TRY_PORT' | 'EXTENSION' | 'KEY_HINT' | 'NO_LOGIN' | 'DB' | 'BACKUPS' | 'MAP_CACHE';
/** CLIP2TRIP_<name> from .env or the environment. An empty value counts as not set. */
export const setting = (name: Setting, env: NodeJS.ProcessEnv = process.env): string | undefined => env[`CLIP2TRIP_${name}`]?.trim() || undefined;

/** What the web clients need of `fetch` (tests pass a fake). */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** How this app names itself to public services. */
export const UA = 'Clip2Trip/1.0 (self-hosted trip map)';
const nextCall: Record<string, number> = {};
/** GET from a free public service (OpenStreetMap, OSRM, Transitous): at most one request a second per host. */
export async function politeFetch(url: string, fetchImpl: FetchLike, timeoutMs = 30_000): Promise<Response> {
  const host = new URL(url).host;
  const at = Math.max(Date.now(), nextCall[host] ?? 0);
  nextCall[host] = at + 1100;
  if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()));
  return fetchImpl(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
}
