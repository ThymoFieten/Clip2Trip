/** The folder of the test copy (npm run try, npm run test-model), and the key it was given: setup offers to use that one again. */
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { setting } from './util.js';

export const tryHome = (): string => resolve(setting('TRY_HOME') || join(homedir(), 'Clip2Trip-test'));

export function tryKey(provider: string, home = tryHome()): string | null {
  try {
    const env = parseEnv(readFileSync(join(home, '.env'), 'utf8'));
    return (env.LLM_PROVIDER === provider && env.LLM_API_KEY?.trim()) || null;
  } catch {
    return null;
  }
}

/**
 * Makes the test copy's folder the only one this process knows: every setting of the real setup is taken out of the
 * environment first, so nothing can reach the real map, database or bot. Ends the process when the folder is inside the repo.
 */
export function useTryHome(home = tryHome()): string {
  mkdirSync(home, { recursive: true });
  const repo = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
  if ((realpathSync(home) + sep).startsWith(repo.endsWith(sep) ? repo : repo + sep)) {
    console.error('The test folder must be outside the Clip2Trip folder (CLIP2TRIP_TRY_HOME).');
    process.exit(1);
  }
  for (const k of Object.keys(process.env)) if (/^(IG_|LLM_|CLIP2TRIP_|GROQ_|TELEGRAM_)/.test(k)) delete process.env[k];
  process.env.CLIP2TRIP_HOME = home;
  return home;
}
