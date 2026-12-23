/**
 * The Instagram bot's token: read from .env, refreshed when due, and the warnings about it. An Instagram token lasts 60
 * days and is refreshed here; a Page token (new Meta apps) has no end date, but Meta names a date to log in again by.
 */
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { tokenDaysLeft as daysLeft } from './diag.js';
import { isPageToken } from './instagram.js';
import { needsRefresh, refreshToken, saveToken } from './token.js';
import { setting } from './legacy.js';
import { errMsg } from './util.js';

const RELOADED = ['IG_ACCESS_TOKEN', 'IG_TOKEN_EXPIRES', 'TELEGRAM_BOT_TOKEN', 'CLIP2TRIP_CHANNELS', 'REELSBOT_CHANNELS', 'CLIP2TRIP_OWNER_NAME'] as const;
/** Which of them .env has had since this process started: only those are cleared when they are gone from it. */
const fromFile = new Set<string>();

/** Right after .env was loaded: note which settings came from it. */
export function rememberEnv(file = '.env'): void {
  try {
    const env = parseEnv(readFileSync(file, 'utf8'));
    for (const k of RELOADED) if (env[k] && process.env[k] === env[k]) fromFile.add(k);
  } catch {
    /* no .env */
  }
}

/**
 * The token lines as they are in .env now: the desktop app runs several servers, and another one (or
 * `npm run ig-login`) may have refreshed or replaced the token since this process loaded .env. The other channels'
 * settings are read again too, so a bot added with `npm run setup` works without restarting the app, and one taken out of .env stops.
 */
export function reloadToken(file = '.env'): void {
  try {
    const env = parseEnv(readFileSync(file, 'utf8'));
    for (const k of RELOADED) {
      if (env[k]) {
        process.env[k] = env[k];
        fromFile.add(k);
      } else if (fromFile.delete(k)) delete process.env[k];
    }
  } catch {
    /* no .env: keep what is in process.env */
  }
}

/** Whole days until the token in .env runs out, null when its expiry is unknown. */
export const tokenDaysLeft = (now = Date.now()): number | null => daysLeft(process.env.IG_TOKEN_EXPIRES, now);

/** Warn this many days before the token runs out (when refreshing it keeps failing). */
const TOKEN_WARN_DAYS = 14;

export const TOKEN_DEAD =
  "The bot's Instagram login has run out. In the Clip2Trip folder run `npm run ig-login`, then press Update again.";

/** The bot token, refreshed (and saved to .env) when it has under 50 days left. */
export async function botToken(log: (l: string) => void = console.error): Promise<string> {
  reloadToken();
  const t = process.env.IG_ACCESS_TOKEN?.trim();
  if (!t) throw new Error(setting('NO_LOGIN') || 'No bot token yet. Run `npm run setup` in the Clip2Trip folder: it connects the bot.');
  if (isPageToken(t) || !needsRefresh(process.env.IG_TOKEN_EXPIRES)) return t; // past its date a Page token may still work: try
  const left = tokenDaysLeft();
  if (left !== null && left < 0) throw new Error(TOKEN_DEAD);
  try {
    const fresh = await refreshToken(t);
    saveToken(fresh);
    process.env.IG_ACCESS_TOKEN = fresh.token;
    process.env.IG_TOKEN_EXPIRES = fresh.expiresAt.toISOString();
    log(`[token] refreshed, valid until ${fresh.expiresAt.toISOString().slice(0, 10)}`);
    return fresh.token;
  } catch (e) {
    log(`[token] refresh failed (${errMsg(e)}); using the current token`);
    return t;
  }
}

/** A warning for the map when the token runs out soon (refreshing failed), else null. */
export function tokenWarning(now = Date.now()): string | null {
  const left = tokenDaysLeft(now);
  if (left === null || left >= TOKEN_WARN_DAYS) return null;
  if (isPageToken(process.env.IG_ACCESS_TOKEN)) {
    const when = left < 0 ? 'has passed' : left === 0 ? 'is today' : `is in ${left} day${left === 1 ? '' : 's'}`;
    return `Meta wants you to renew the bot's Instagram login every 90 days, and that date ${when}. Run \`npm run ig-login\` in the Clip2Trip folder.`;
  }
  return `The bot's Instagram login runs out in ${Math.max(0, left)} day${left === 1 ? '' : 's'} and could not be renewed. Run \`npm run ig-login\` in the Clip2Trip folder.`;
}
