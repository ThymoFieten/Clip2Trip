# Clip2Trip

**You saved 214 travel reels. This turns them into a trip.**

<a href="docs/video/demo.mp4"><img src="docs/video/demo-loop.webp" width="100%" alt="Demo: reels fly into a chat with a bot, land as pins on a world map and become day-by-day trips in Japan, Iceland and Peru"></a>

*[Watch it with sound](docs/video/demo.mp4) (26 s). The app is real and sped up; the people, reels and trips are samples.*

Send travel reels and TikToks to your own bot on Instagram or Telegram, the way you would send them to a friend. Press
**Update** on the map: an AI model looks at each reel's frames and caption, names the places in it, and pins them where
OpenStreetMap says they are. Then plan the trip from those pins, day by day, in any country.

- **Free and open source.** There is nothing to host: it runs on your own computer.
- **Your choice of AI:** Claude, ChatGPT, Gemini, any other API key, or a model on your own hardware.
- **Together:** everyone has their own list, and a trip merges the lists of its members.

**[Try the demo](https://thymofieten.github.io/Clip2Trip/)**: the real map with places from public travel TikToks and a trip round Iceland. Nothing to install.

<table><tr>
<td width="72%"><img src="docs/images/plan.jpg" alt="Trip plan for the Iceland ring road: the route on the map, the days and drives beside it"></td>
<td width="28%"><img src="docs/images/phone.jpg" alt="A day in Kyoto on a phone: times, places and who saved them"></td>
</tr></table>

## How it works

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
     └──(same click)──▶ Claude reads frames + caption → places → OpenStreetMap → pins
```

## Features

- Two ways to reach the bot: Instagram, Telegram or both. One person can use both and keep one list.
- Reels, carousels and pasted links (Instagram, TikTok and YouTube Shorts links work through yt-dlp).
- Text sent within 3 minutes of a reel becomes that reel's note ("go at low tide!").
- Several places per reel, with the country checked and approximate pins marked as such.
- People, trips and countries as filters; you can fix a pin by hand.
- A trip planner in the map's **Plan** tab: dates, preferences, a wishlist, the route and a timed plan per day,
  drafted with your AI model and adjusted by hand.
- The map on your phone: a switch in Settings. With Claude it works anywhere, also with your computer off (reading new reels
  still needs the computer). With another model your computer must be on, and the phone on the same Wi-Fi or connected through Tailscale ([how](docs/ai-providers.md#the-map-on-your-phone)).
- Optional voiceover transcripts through the [Groq](https://groq.com) free tier (Whisper).

## Getting started

You need [Node.js](https://nodejs.org) 22 or newer. Get the code with git, or with **Code → Download ZIP** on GitHub, and put it
in a folder you will keep (not in OneDrive, Dropbox or iCloud).

```
git clone https://github.com/ThymoFieten/Clip2Trip.git
cd Clip2Trip
npm install
```

**Windows says "running scripts is disabled on this system"?** That is PowerShell's default setting, and it stops npm in every project.
Use the Command Prompt (cmd) instead, or type `npm.cmd` where it says `npm`.

### Look around first

```
npm run try
```

This opens a separate map with ten public sample reels, for which you need no bot. It asks for a free
[Gemini key](https://aistudio.google.com/apikey) (no card needed); then press **Process** in the inbox and watch the places appear.

### Set up your own

```
npm run setup
```

Setup takes you through it, tests each answer and goes on where you stopped when you run it again. An AI
agent such as Claude Code can do much of the clicking: ask it to follow [docs/agent-setup.md](docs/agent-setup.md).

1. **Tools.** It downloads [yt-dlp](https://github.com/yt-dlp/yt-dlp), which reads the reels.
2. **The AI model** that reads the reels: Claude (needs the Claude desktop app and a paid Claude plan), Gemini (a free key),
   your ChatGPT plan, a model on your own computer (Ollama, LM Studio), or another API key ([all of them](docs/ai-providers.md)).
3. **The bot** your friends send reels to:

   | | What you need | Time | Good to know |
   |---|---|---|---|
   | **Instagram** | an extra Instagram account, a Facebook Page and a free Meta developer app ([guide](docs/meta-setup.md)) | about 20 min | friends share a reel like they do with anyone; messages wait for you |
   | **Telegram** | a bot from @BotFather ([guide](docs/telegram-setup.md)) | a few minutes | friends need Telegram; unread messages are gone after 24 hours |

   You can use both, or add the other one later.
4. **You**, as the first person on the map.
5. **The map.** With Claude it is a page in the Claude desktop app, which you
   [publish once](docs/publish-artifact.md) with a prompt that setup gives you. With any other model it opens in your browser with `npm start`.

Then send the bot a reel and press **Update**. How to use the map, let friends in and plan a trip: [docs/local-app.md](docs/local-app.md).

## Limitations

Telegram:

- **Messages wait 24 hours at most.** Telegram deletes what the bot hasn't picked up by then, so open the Claude app (or
  run `npm start`) at least once a day while people are sending.
- **Private chats only**, no groups.

Instagram:

- **Renew the login every 90 days.** The map warns you two weeks before.
- **Shared posts can't be read.** They arrive empty. The bot replies asking for the post's link, but only
  within Instagram's 24-hour reply window.
- **Meta only promises the newest 20 messages per chat.** In our test every message could be read, also 12 weeks back
  (77 in one chat), and Update reads up to 500 per chat. To be safe, don't leave a busy chat for weeks.
- **Licensed music isn't downloaded.** Reels that use it are read from their frames and caption only.

**Your friends' reels are theirs too.** Everyone you give the map's link sees the places, captions, notes and first names
of everyone on it ([details](docs/publish-artifact.md)). Tell people before they join.

**Not affiliated with Instagram, TikTok or YouTube.** Reel videos are fetched with yt-dlp, which their terms restrict. What the app does and
doesn't do: [docs/platform-terms.md](docs/platform-terms.md).

## Development

```
npm install
npm run typecheck
npm test
npm run test:e2e
```

`test:e2e` clicks through the whole app in your installed Chrome or Edge, with fake messages, places and AI. How to help: [CONTRIBUTING.md](CONTRIBUTING.md).
How well the planner plans: [14 trips, scored](docs/planning-benchmark/README.md).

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

Demo video: satellite imagery [EOxCloudless 2016](https://cloudless.eox.at) by EOX IT Services GmbH (contains modified
Copernicus Sentinel data 2016), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), colours adjusted. Terrain:
[Mapzen terrain tiles](https://registry.opendata.aws/terrain-tiles/). Maps: [OpenFreeMap](https://openfreemap.org),
© [OpenMapTiles](https://openmaptiles.org), data from [OpenStreetMap](https://www.openstreetmap.org/copyright).
