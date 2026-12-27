# Clip2Trip

[![CI](https://github.com/ThymoFieten/Clip2Trip/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/ThymoFieten/Clip2Trip/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-5cc3bd)](LICENSE)

**You saved 214 travel clips. This turns them into a trip.**

<!-- VIDEO, launch day: in the public repo, edit this file on github.com and drop docs/video/demo.mp4 on the empty line BELOW this comment.
     (Not accepted there? Drop it in the text box of a new issue in the same repo and copy the link; the issue needn't be posted.)
     The link starts with https://github.com/user-attachments/assets/ and stays alone on its line, with an empty line above and below.
     Look at Preview: a player with sound? Then delete the VIDEO FALLBACK part. No player? Then delete the link. -->



<!-- VIDEO FALLBACK: start -->
<a href="docs/video/demo.mp4"><img src="docs/video/demo-loop.webp" width="100%" alt="Demo: clips fly into a chat with a bot, land as pins on a world map and become a trip through Japan by train"></a>

*[Watch the whole video, with sound](docs/video/demo.mp4) (35 s).*
<!-- VIDEO FALLBACK: end -->

*The app is real and sped up; the people, clips and trips are samples.*

Send travel reels and TikToks to your own bot on Instagram or Telegram, the way you would send them to a friend. An AI model
finds the places in them and puts them on your map. Then plan the trip from those pins, in any country.

The app is free and open source, and there is nothing to host: it runs on your own computer. You pick the AI, and that may cost money:
Claude and ChatGPT (experimental) use your paid plan, an API key such as Gemini has the provider's prices and sometimes a free tier, and a
model on your own hardware is free ([compare them](docs/ai-providers.md)).

**[Try the demo](https://thymofieten.github.io/Clip2Trip/)**: the real map, with a trip round Iceland and places from public travel TikToks. Nothing to install.

## What you get

<img align="right" width="400" src="docs/images/feature-map.webp" alt="World map with sample places in many countries">

### Every reel becomes a pin

One reel can put several places on the map. Filter by person, trip, country or kind of place. Wrong spot? Move the pin.

<br clear="both">

<img align="right" width="400" src="docs/images/feature-plan.webp" alt="Trip plan for the Iceland ring road: the route on the map, with nights, days and drives beside it">

### A plan for every day

Set your dates and what you like. Your AI drafts the route and the days from your pins, with times and drives. Change anything by hand.

<br clear="both">

<img align="right" width="400" src="docs/images/feature-together.webp" alt="A day in Kyoto: times and places, with who saved each one">

### Plan it together

Up to 10 people, each with their own list. A trip brings the lists of its members together and shows who saved what.

<br clear="both">

<img align="right" width="400" src="docs/images/feature-not-sure.webp" alt="The inbox with two reels under Need a spot, each with the reason and a Place on map button">

### It says when it isn't sure

No name in the reel, or not on OpenStreetMap? Then the reel waits under **Need a spot** with the reason, and you place it or skip it.

<br clear="both">

<img align="right" width="400" src="docs/images/feature-phone.webp" alt="Two phones with the Iceland trip: the route, and the first day with its times">

### The map on your phone

Look up the plan while you are out. With Claude that works with your computer off; with another model your computer has to be on
([how](docs/ai-providers.md#the-map-on-your-phone)).

<br clear="both">

More, like notes with a reel and voiceover transcripts: [docs/local-app.md](docs/local-app.md).

## How it works

<p align="center">
<img width="260" src="docs/images/how-it-works-1.webp" alt="1. A friend sends a reel. Its caption: you woke up at 4 for Mount Fuji.">
<img width="260" src="docs/images/how-it-works-2.webp" alt="2. Your AI reads it, and has to show where it read the name. Not sure? The reel waits under Need a spot until you tell it where.">
<img width="260" src="docs/images/how-it-works-3.webp" alt="3. OpenStreetMap finds the spot. 4. You give it a day: Sunday 4, 09:00.">
</p>

Your computer picks up the messages, takes the caption and still frames from each reel, and keeps the reels and pins in a small
database of its own. The frames and the text go to the AI you picked, so with a model on your own hardware they stay with you. The map opens in
the Claude desktop app if you use Claude, and in your browser with any other model ([more](docs/ai-providers.md)).

### Under the hood

- **The AI has to show its source.** For each place it says where it read the name and quotes it. The map checks the quote, and
  OpenStreetMap gives the location ([from reel to pin](docs/architecture.md#from-reel-to-pin)).
- **Plans are checked by code.** Fixed rules look for overlaps, drives that don't fit and closing days, and the AI gets one chance to fix a day.
- **Prompts are tested like code.** Old and new prompts do the same tasks several times, and some tasks are held back ([how](docs/evals.md)).
- **One interface for every AI.** Claude, ChatGPT, Gemini, a local model and others get the same questions and the same checks.
- **Tested in a real browser.** On every change, unit tests run on Windows and Linux, and browser tests click through the app with fake messages, places and AI.

I built this with Claude Code: I decide what it should do and how it should work, and Claude writes most of the code.

## Getting started

You need [Node.js](https://nodejs.org) 22 or newer. Get the code with git, or with **Code → Download ZIP**, and put it in a folder you
will keep (not in OneDrive, Dropbox or iCloud).

```
git clone https://github.com/ThymoFieten/Clip2Trip.git
cd Clip2Trip
npm install
```

**Windows says "running scripts is disabled on this system"?** Use the Command Prompt (cmd) instead of PowerShell, or type `npm.cmd` where it says `npm`.

### Try it without a bot

```
npm run try
```

This opens a separate map with ten public sample reels. It asks which AI model you want to use; then press **Process** in the inbox and watch
the places appear. A Claude plan doesn't work here, only in a map of your own ([why](docs/ai-providers.md#trying-a-model)).

### Set up your own

```
npm run setup
```

Setup asks for the AI model, the bot and your name, and tests each answer. Stop whenever you like: it goes on where you left off. For the bot you choose:

- **Instagram**: friends share a reel like they do with anyone. You need an extra Instagram account, a Facebook Page and a free Meta
  developer app; about 20 minutes ([guide](docs/meta-setup.md)).
- **Telegram**: a bot from @BotFather in a few minutes, but your friends need Telegram ([guide](docs/telegram-setup.md)).

You can use both. With Claude you also [publish the map once](docs/publish-artifact.md), with a prompt that setup gives you.
An AI agent such as Claude Code can do much of the clicking: ask it to follow [docs/agent-setup.md](docs/agent-setup.md).

Then send the bot a reel and press **Update** on the map.

## Good to know before you start

- **Telegram keeps messages for 24 hours.** Open the app at least once a day while people are sending ([more](docs/telegram-setup.md)).
- **Instagram's login needs renewing about every 90 days.** The map warns you two weeks before ([more](docs/meta-setup.md)).
- **Shared Instagram posts arrive empty.** Reels work; for a post, the bot asks for the link.
- **Reels with licensed music** are read from their frames and caption only.
- **Everyone who can open your map sees what is on it**: places, captions, notes and first names. Tell people before they join ([details](docs/publish-artifact.md)).
- **Not affiliated with Instagram, TikTok or YouTube.** Reels are fetched with yt-dlp, which their terms restrict ([what the app does and doesn't do](docs/platform-terms.md)).

## Development

```
npm run typecheck
npm run lint
npm test
npm run test:e2e
```

`test:e2e` clicks through the whole app in your installed Chrome or Edge, with fake messages, places and AI. How to help: [CONTRIBUTING.md](CONTRIBUTING.md).
How it fits together: [docs/architecture.md](docs/architecture.md).

## License

[MIT](LICENSE)

Demo video and pictures: satellite imagery [EOxCloudless 2016](https://cloudless.eox.at) by EOX IT Services GmbH (contains modified
Copernicus Sentinel data 2016), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), colours adjusted. Terrain:
[Mapzen terrain tiles](https://registry.opendata.aws/terrain-tiles/). Maps: [OpenFreeMap](https://openfreemap.org),
© [OpenMapTiles](https://openmaptiles.org), data from [OpenStreetMap](https://www.openstreetmap.org/copyright).
