/**
 * The project was called ReelsBot until 2026-12. Everything an install made back then is still read from here:
 * settings in .env or the environment, the app folder, the test copy and the Claude config entry. Nothing is
 * moved or rewritten on disk; what is new gets the new name.
 */
import { existsSync } from 'node:fs';

const OLD_SETTING = {
  HOME: 'REELSBOT_HOME',
  CHANNELS: 'REELSBOT_CHANNELS',
  PORT: 'REELSBOT_PORT',
  SQL_TOOLS: 'REELSBOT_SQL_TOOLS',
  TRY_HOME: 'REELSBOT_TRY_HOME',
  TRY_PORT: 'REELSBOT_TRY_PORT',
  EXTENSION: 'REELSBOT_EXTENSION',
  KEY_HINT: 'REELSBOT_KEY_HINT',
  NO_LOGIN: 'REELSBOT_NO_LOGIN',
  DB: 'REELS_DB',
  BACKUPS: 'REELS_BACKUPS',
  MAP_CACHE: 'REELS_MAP_CACHE',
} as const;

/** CLIP2TRIP_<name>, else what it was called before. An empty value counts as not set. */
export function setting(name: keyof typeof OLD_SETTING, env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env[`CLIP2TRIP_${name}`]?.trim() || env[OLD_SETTING[name]]?.trim() || undefined;
}

/** `path`, unless only the folder under the old name exists: an existing install stays where its data is. */
export function keepOldFolder(path: string, old: string): string {
  return !existsSync(path) && existsSync(old) ? old : path;
}

/** The Claude config with our server under its current name, and without the entry under the old one. */
export function withServer<T extends Record<string, any>>(config: T, name: string, entry: unknown): T {
  const { reelsbot: _old, ...others } = config.mcpServers ?? {};
  return { ...config, mcpServers: { ...others, [name]: entry } };
}

export const hasOldServer = (config: Record<string, any>): boolean => !!config.mcpServers?.reelsbot;
