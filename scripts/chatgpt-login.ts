/**
 * Use your own ChatGPT plan for the map (docs/ai-providers.md): sign in once, in your browser.
 *   npm run chatgpt-login          sign in (again), then one tiny test with an image
 *   npm run chatgpt-login other    sign in with another ChatGPT account or workspace
 *   npm run chatgpt-login logout   end the sign-in and delete it from this computer
 * The sign-in is kept in the app folder, never printed. Choosing ChatGPT as the map's model is `npm run setup`.
 */
import { useRepoRoot } from '../lib/local/app.js';
import { redact } from '../lib/local/diag.js';
import { openUrl } from '../lib/local/open-url.js';
import { chatgptModels } from '../lib/llm/chatgpt.js';
import { signIn, signOut, USAGE_URL } from '../lib/llm/chatgpt-auth.js';
import { createProvider, probe, readLlmConfig } from '../lib/llm/index.js';
import { pickPlanModels, probeLine } from '../lib/llm/setup.js';
import { errText } from '../lib/local/util.js';

useRepoRoot();
const words = process.argv.slice(2).map((w) => w.replace(/^--/, ''));

async function main(): Promise<number> {
  if (words.includes('logout')) {
    const confirmed = await signOut();
    console.log('Signed out: the ChatGPT sign-in is deleted from this computer.');
    if (!confirmed) console.log(`OpenAI did not confirm it. To be sure, disconnect Clip2Trip in your ChatGPT settings (${USAGE_URL}).`);
    return 0;
  }
  const who = await signIn({
    other: words.includes('other'),
    onRetry: (why) => console.log(`${why}. OpenAI registered Clip2Trip but did not accept the first code, so your browser opens once more: sign in again there. If that page only offers an upgrade, choose Cancel: this plan cannot be used.`),
    open: (url, shown) => {
      console.log(`\nSign in and allow Clip2Trip in your browser. If it does not open by itself, open this address:\n\n${shown}\n`);
      openUrl(url);
    },
  });
  console.log(`Signed in as ${who.email}. You're using your ChatGPT plan; manage it at ${USAGE_URL}`);

  const models = await chatgptModels();
  if (!models.length) {
    console.log('This account has no models for use in other apps.');
    return 1;
  }
  console.log(`Models: ${models.map((m) => m.id).join(', ')}`);
  const pick = pickPlanModels(models);
  console.log(`\nTesting ${pick.quick} with a tiny image…`);
  const provider = createProvider(readLlmConfig({ LLM_PROVIDER: 'chatgpt', LLM_MODEL: pick.model, LLM_MODEL_QUICK: pick.quick }))!;
  const r = await probe(provider, { tier: 'quick' });
  if (!r.ok) {
    console.log(`No answer (${r.code ?? 'error'}): ${redact(r.error ?? '')}`);
    return 1;
  }
  console.log(`It works. ${probeLine(r)}`);
  if (process.env.LLM_PROVIDER?.trim() !== 'chatgpt') console.log('\nTo use it: npm run setup (step 5) for your map, or npm run try provider for the test copy. Choose "ChatGPT".');
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`\n${redact(errText(e))}`);
    process.exit(1);
  },
);
