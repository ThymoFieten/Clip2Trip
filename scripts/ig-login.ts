/**
 * Log in as the bot once and keep a 60-day token in .env (IG_ACCESS_TOKEN, IG_TOKEN_EXPIRES).
 * Needs IG_APP_ID, IG_APP_SECRET and IG_REDIRECT_URI in .env (docs/meta-setup.md).
 *   npm run ig-login            log in (prints a link; paste back the address you land on)
 *   npm run ig-login -- --refresh   extend the saved token by another 60 days, no login
 * The token is written to .env only, never printed.
 */
import { createInterface } from 'node:readline/promises';
import { useRepoRoot } from '../lib/local/app.js';
import { interactiveLogin, refreshToken, saveToken } from '../lib/local/token.js';
import { errText } from '../lib/local/util.js';

useRepoRoot(); // .env of the repo, wherever this is run from (the MCP server reads that one too)

function fail(text: string): never {
  console.error(`\n${text}`);
  process.exit(1);
}

async function main(): Promise<void> {
  if (process.argv.includes('--refresh')) {
    const cur = process.env.IG_ACCESS_TOKEN?.trim();
    if (!cur) fail('No IG_ACCESS_TOKEN in .env yet. Run without --refresh first.');
    const t = await refreshToken(cur);
    saveToken(t);
    console.log(`Token refreshed. Valid until ${t.expiresAt.toISOString().slice(0, 10)}.`);
    return;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const t = await interactiveLogin((q) => rl.question(q));
    console.log(`\nSaved to .env. Valid until ${t.expiresAt.toISOString().slice(0, 10)}.`);
  } finally {
    rl.close();
  }
}

main().catch((e) => fail(errText(e)));
