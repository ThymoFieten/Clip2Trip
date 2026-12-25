/** Claude Code (the `claude` command) on this computer: testing a model on a Claude plan goes through it (npm run test-model). */
import { spawn } from 'node:child_process';

export type ClaudeCode = 'ready' | 'missing' | 'signed out';

/** Asks `claude` itself; only its exit code is looked at, so nothing about the account is read. */
export function claudeCode(command = 'claude'): Promise<ClaudeCode> {
  return new Promise((done) => {
    const child = spawn(command, ['auth', 'status'], { stdio: 'ignore', timeout: 20_000, windowsHide: true });
    child.on('error', () => done('missing'));
    child.on('close', (code) => done(code === 0 ? 'ready' : 'signed out'));
  });
}

/** What to do when it isn't ready. */
export const claudeCodeHelp = (state: Exclude<ClaudeCode, 'ready'>): string =>
  state === 'missing' ? 'it needs Claude Code, which is not on this computer: https://claude.com/claude-code' : 'Claude Code is not signed in: run claude auth login';
