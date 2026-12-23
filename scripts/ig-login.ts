/**
 * Log the bot in again and keep its token in .env (IG_ACCESS_TOKEN, IG_TOKEN_EXPIRES). It is never printed.
 *   npm run ig-login            asks for the extended token of your Meta app (docs/meta-setup.md, step 4)
 * With a Meta app from before 2026 (IG_APP_ID, IG_APP_SECRET and IG_REDIRECT_URI in .env):
 *   npm run ig-login            prints a login link; paste back the address you land on
 *   npm run ig-login refresh    extend the saved token by another 60 days, no login
 */
import { useRepoRoot } from '../lib/local/app.js';
import { isPageToken } from '../lib/local/instagram.js';
import { askPageLogin, pageEnv } from '../lib/local/page-login.js';
import { createPrompter } from '../lib/local/prompt.js';
import { interactiveLogin, refreshToken, saveEnv, saveToken } from '../lib/local/token.js';
import { commandWords } from '../lib/local/words.js';
import { errText } from '../lib/local/util.js';

useRepoRoot(); // .env of the repo, wherever this is run from (the MCP server reads that one too)

function fail(text: string): never {
  console.error(`\n${text}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const cur = process.env.IG_ACCESS_TOKEN?.trim();
  const page = cur ? isPageToken(cur) : !process.env.IG_APP_ID?.trim();
  if (commandWords().has('refresh')) {
    if (!cur) fail('No IG_ACCESS_TOKEN in .env yet. Run npm run ig-login first.');
    if (page) fail('This login cannot be extended by itself. Run `npm run ig-login` and paste a new token (docs/meta-setup.md, step 4).');
    const t = await refreshToken(cur);
    saveToken(t);
    console.log(`Token refreshed. Valid until ${t.expiresAt.toISOString().slice(0, 10)}.`);
    return;
  }
  const rl = createPrompter();
  try {
    if (page) {
      console.log('Make a new token and extend it: docs/meta-setup.md, step 4.\n');
      const login = await askPageLogin({ ask: rl.ask, askSecret: rl.askSecret, say: (t) => console.log(`        ${t}`) });
      if (!login) return console.log('\nNothing changed.');
      saveEnv(pageEnv(login));
      console.log(`\nLogged in as @${login.username}. Saved to .env.${login.renewBy ? ` Do this again before ${login.renewBy.toISOString().slice(0, 10)}.` : ''}`);
      return;
    }
    const t = await interactiveLogin(rl.ask);
    console.log(`\nSaved to .env. Valid until ${t.expiresAt.toISOString().slice(0, 10)}.`);
  } finally {
    rl.close();
  }
}

main().catch((e) => fail(errText(e)));
