/** The folder of the test copy (npm run try), and the Gemini key it was given: setup offers to use that one again. */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { keepOldFolder, setting } from './legacy.js';

export const tryHome = (): string => resolve(setting('TRY_HOME') || keepOldFolder(join(homedir(), 'Clip2Trip-test'), join(homedir(), 'ReelsBot-test')));

export function tryKey(provider: string, home = tryHome()): string | null {
  try {
    const env = parseEnv(readFileSync(join(home, '.env'), 'utf8'));
    return (env.LLM_PROVIDER === provider && env.LLM_API_KEY?.trim()) || null;
  } catch {
    return null;
  }
}
