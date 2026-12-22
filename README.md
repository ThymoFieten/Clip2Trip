# Clip2Trip

![Clip2Trip: send a reel, get a pin, plan the trip](docs/brand/banner.png)

Send travel reels and TikToks to a bot on Instagram or Telegram, and they turn into pins on a world map you can plan a
trip from.

You and your friends share reels with the bot the way you would share them with a person. Press **Update** on the
map and the reels are pulled onto your own computer. **Process** then has an AI model look at each reel's frames and
caption, name the places in it, and pin them on the map. Pin coordinates come from OpenStreetMap. Each person has
their own list. A trip merges the lists of its members, and a place that several people saved shows once.

There is no server to host. The data lives in a small Postgres database on your computer
([PGlite](https://pglite.dev)). You choose the model during setup ([docs/ai-providers.md](docs/ai-providers.md)):
- **Claude in claude.ai** (default): the map is a [Claude artifact](https://claude.ai) that runs in the Claude
  desktop app, and the AI work is billed to the viewer's Claude plan.
- **Your paid ChatGPT plan** (experimental): sign in with ChatGPT once; `npm start` serves the map in your browser.
- **Your own API key** (OpenAI, OpenRouter, Groq, Together, Gemini, the Anthropic API) or **your own hardware**
  (Ollama, LM Studio, vLLM): `npm start` serves the same map in your browser, and the key never leaves your computer.

```
Phone ──share reel──▶ Bot on Instagram and/or Telegram (you pick in setup)
                              ▲
                              │ Instagram API / Telegram Bot API (read the bot's messages)
                              │
Map artifact ──Update──▶ local MCP server `clip2trip` (scripts/mcp.ts, started by the Claude desktop app)
 (Claude desktop app)         │  yt-dlp + ffmpeg: frames and caption of each reel
     │                        ▼
     │                 data/pglite (embedded Postgres)
     │
     └──Process──▶ Claude reads frames + caption → places → OpenStreetMap → pins
```

## Features

- Two ways to reach the bot: Instagram, Telegram or both. One person can use both and keep one list.
- Reels, carousels and pasted links (Instagram, TikTok and YouTube Shorts links work through yt-dlp).
- Text sent within 3 minutes of a reel becomes that reel's note ("go at low tide!").
- Several places per reel, with the country checked and approximate pins marked as such.
- People, trips and countries as filters; you can fix a pin by hand.
- A trip planner in the map's **Plan** tab: dates, preferences, a wishlist, the route and a timed plan per day,
  drafted with your AI model and adjusted by hand.
- The map on your phone: a switch in Settings. With Claude it works anywhere; with another model on your own Wi-Fi, or from
  anywhere with Tailscale ([how](docs/ai-providers.md#the-map-on-your-phone)).
- Optional voiceover transcripts through the [Groq](https://groq.com) free tier (Whisper).

## Requirements

- One of: the **Claude desktop app** with a Claude plan (the map runs there and talks to a local server), **or** an
  API key for another model, **or** a local model (Ollama, LM Studio). See [docs/ai-providers.md](docs/ai-providers.md).
- **Node.js 22** or newer. **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** too: `npm run setup` downloads it if you
  don't have it.
- A bot, one of these or both:
  - **Telegram**: a bot from @BotFather, free, a few minutes ([docs/telegram-setup.md](docs/telegram-setup.md)).
  - **Instagram**: a **Meta developer app** and a **professional Instagram account** to act as the bot. Both are free
    ([docs/meta-setup.md](docs/meta-setup.md)).

## Getting started

1. Make the bot: [on Telegram](docs/telegram-setup.md), [on Instagram](docs/meta-setup.md), or both.
2. Install, connect the bot, add people and register the server: [docs/local-app.md](docs/local-app.md).
3. Pick the model (setup step 5). With Claude, publish the map from a Claude chat:
   [docs/publish-artifact.md](docs/publish-artifact.md). With any other model, run `npm start` and open the address it prints.
   `npm run try` starts a separate copy with sample reels, to test a model first.

## Limitations

Telegram:

- **Messages wait 24 hours at most.** Telegram deletes what the bot hasn't picked up by then, so open the Claude app at
  least once a day while people are sending.
- **Private chats only**, no groups.

Instagram:

- **Shared posts can't be read.** They arrive empty. The bot replies asking for the post's link, but only
  within Instagram's 24-hour reply window.
- **Meta only promises the newest 20 messages per chat.** In our test every message could be read, also 12 weeks back
  (77 in one chat), and Update reads up to 500 per chat. To be safe, don't leave a busy chat for weeks.
- **Licensed music isn't downloaded.** Reels that use it are read from their frames and caption only.

**Your friends' reels are theirs too.** Everyone you give the map's link sees the places, captions, notes and first names
of everyone on it ([details](docs/publish-artifact.md)). Tell people before they join.

## Development

```
npm install
npm run typecheck
npm test
npm run test:e2e
```

`test:e2e` clicks through the whole app in your installed Chrome or Edge, with fake messages, places and AI.

| Path | What |
|---|---|
| `artifact/map.html` | the map: one self-contained page, published as a Claude artifact |
| `artifact/tools/build-geo.mjs` | builds the inline world and country shapes for the map |
| `lib/local/channels/` | how people reach the bot: one module per channel (Instagram, Telegram) behind one interface |
| `lib/local/` | the rest of the app: store, inbox rules, media, geocoding, travel times |
| `lib/` | note pairing, AI providers, the standalone web server and ffmpeg helpers |
| `scripts/mcp.ts` | the local MCP server the map talks to |
| `scripts/` | the `npm run` commands (`setup`, `ig-login`, `reels`) |
| `test/` | `node:test` tests; `test/e2e/` drives a real browser |


## License

[MIT](LICENSE)
