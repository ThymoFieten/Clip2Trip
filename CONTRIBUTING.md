# Contributing

Bug reports, fixes and small improvements are welcome. For anything bigger, open an issue first, so we can agree on it before you
spend an evening on it.

## Getting it running

You need Node.js 22 or newer, and Chrome or Edge for the browser tests.

```
npm install
npm run try
```

`npm run try` opens a separate map with public sample reels and asks which AI model to use. It never touches a real map or bot.
Without a model, `npm run try nokey` still opens the map, and `npm run build-demo` makes the demo page with places and a trip in it
(`dist/demo/index.html`).

## How the code fits together

A server on the user's computer fetches and stores. The map, one web page, asks the AI model, checks its answers and draws the result.
Read [docs/architecture.md](docs/architecture.md) first: it is one page, with a picture.

| You want to change | Start in |
|---|---|
| how the map looks or works, or a question to the AI model | `artifact/map.html` |
| when a place counts as proven, or a day as possible | `artifact/src/` |
| what happens with a message to the bot | `lib/local/channels/channel.ts` |
| how a video is downloaded | `lib/local/media.ts` |
| what the map can read or save | `lib/local/map-api.ts` |
| an AI provider | `lib/llm/` |
| the guided setup | `scripts/setup.ts`, and `lib/llm/setup.ts` for the AI part |

Good to know:

- `artifact/map.html` holds a copy of the files in `artifact/src/`. Change them in `artifact/src/`, then run `npm run build-page`.
- Some tests cut pieces out of `map.html` by its comment lines. If a test says `block "…" not found`, you changed such a line.
- **A new channel** (another app people can send from) is one file in `lib/local/channels/` that fetches messages and sends a
  reply, plus a line in `index.ts`. The rules about people and notes work by themselves.

## Tests

```
npm run typecheck
npm run lint
npm test
npm run test:e2e
```

`test:e2e` clicks through the whole app in your own Chrome or Edge. It needs internet, because the page loads its map library from a CDN. None of the
tests need a key, a bot or an account.

One file, or one test by (part of) its name:

```
node --import tsx --test test/merge.test.ts
node --import tsx --test --test-name-pattern "contact sheets" test/try.test.ts
```

The tests call no real bot, AI model or place search. These helpers in `test/helpers/` stand in for them:

| Helper | What it gives you |
|---|---|
| `fake-telegram.ts` | a Telegram in memory: put messages in, see what the bot answers |
| `fake-llm.ts` | an AI model on your own computer that answers what you tell it to, and remembers what it was asked |
| `mem-store.ts` | an empty database for each test |
| `map-page.ts` | the map's own code, without a browser |
| `tmp.ts` | a temporary folder that is cleaned up afterwards |

For the browser tests, `test/e2e/world.ts` puts these together into a complete app with a fake internet. To watch the browser, set
`HEADED=1`. For a picture of a step that fails, set `E2E_SHOTS` to a folder.

**Changed a question to the AI model?** The tests can't tell whether the answers got better. Try it with a real model: `npm run try compare` reads the sample reels, and
`npm run try plan` plans sample trips and lists what is wrong with them. Compare before and after with the same model. Both use your own key or plan
([more](docs/ai-providers.md#trying-a-model)).

## A good pull request

- does one thing, and says why;
- has a test that fails without your change;
- passes the four commands above;
- updates the guide in `docs/` if a user will notice the difference;
- shows a screenshot if it changes how the map looks, in light and dark, and on a phone;
- adds no new package unless there is no simple way without it.

## What fits

- Everything runs on the user's own computer. There is no server to host, and none is planned.
- No provider that costs money may be required.
- One owner per map. Comments, votes and likes between friends are left out on purpose.

## Reporting a bug

Say what you did, what you expected and what happened, and which AI model and bot (Instagram or Telegram) you use. In the map, Settings →
Troubleshooting → **Copy report** gives useful details. It has no keys or tokens, but it can name accounts and places, so read it before you post it.

**Never paste your `.env` file, a token or your friends' messages.** For a security problem, don't open a public issue: use **Report a
vulnerability** in the repository's Security tab.
