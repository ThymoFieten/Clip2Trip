# How Clip2Trip works

For anyone who wants to change the code, or is just curious. How to use the app is in [local-app.md](local-app.md).

## The picture

```mermaid
flowchart TB
  friends["Friends' phones"] -->|"reels, links, notes"| bot["Your bot on<br/>Instagram or Telegram"]

  subgraph computer["Your computer"]
    direction TB
    server["Clip2Trip server<br/>fetches messages, makes still frames,<br/>saves every change"]
    db[("Database<br/>people, reels, pins")]
    server <--> db
  end

  bot -->|"new messages"| server
  video["The reel's public page"] -->|"video and caption"| server
  ai["The AI model<br/>you picked"] <-->|"frames and text in,<br/>places out"| map["The map<br/>asks the AI, checks its answers,<br/>plans trips"]
  map <-->|"load, save, update"| server
  osm["OpenStreetMap and<br/>route planners"] -->|"places, streets, travel times"| server
```

Three parts matter most:

- **The server** ([lib/local](../lib/local)) runs on your computer. It fetches messages, downloads each video, takes still frames from it and
  stores everything. It makes no decisions about places.
- **The map** ([artifact/src](../artifact/src)) is one web page. It writes the questions for the AI model, checks the answers and draws the
  result. The trip planner is in it too. It is written as small files; [build-page.mjs](../artifact/tools/build-page.mjs) puts them together whenever the page is needed.
- **The AI model** only reads and suggests. It can't change anything itself.

There is no server on the internet to run or pay for.

## Two ways to run it

The same page and the same server tools, connected in two ways:

| | With a Claude plan | With any other model |
|---|---|---|
| The map is | a page on claude.ai (an "artifact"), opened in the Claude desktop app | a page on your own computer (`npm start`) |
| It reaches the server through | the Claude app, which starts [scripts/mcp.ts](../scripts/mcp.ts) | a small web server, [lib/web/server.ts](../lib/web/server.ts) |
| It reaches the model through | claude.ai, on the viewer's own plan | the web server, which calls the provider ([lib/llm](../lib/llm)) |
| Trips are kept in | the page's own storage on claude.ai | the database on your computer |

The map doesn't know the difference. On claude.ai the page gets an object `window.claude`; with `npm start`,
[artifact/runtime/standalone.js](../artifact/runtime/standalone.js) provides the same object.

## From reel to pin

1. **A message comes in.** [lib/local/channels](../lib/local/channels) reads the bot's messages. Each channel only knows its own API. The rules that are the
   same for all, such as who is let in and which note belongs to which reel, are in `channel.ts`.
2. **The reel is downloaded.** [lib/local/media.ts](../lib/local/media.ts) gets the video with yt-dlp and takes about one frame per second with ffmpeg. The
   video is deleted right away. If there is no video, the cover picture and the caption are used.
3. **The model reads it.** The map puts the frames together on a few larger images and asks which places are in the reel. For each place the model
   must say where it read the name, and quote it.
4. **The map checks the quote.** Is it really in the caption, note or voiceover, and does it contain the place's name? Words that were only
   on screen can't be looked up, so there the map only checks that they contain the name. ([evidence.js](../artifact/src/evidence.js))
5. **OpenStreetMap gives the spot.** The map looks the name up and picks the result that fits
   ([geomatch.js](../artifact/src/geomatch.js)). The model's own idea of the location is only a hint.
6. **Pin or question.** With a checked quote and a match, the reel gets its pins. Otherwise it waits under **Need a spot**.

So a name the model made up normally ends as a question, and not as a pin. The weak spot is text on screen, where the map has to take the model's word. So
when the name stands nowhere else, the pin gets the dashed look and says **check the name**, until you press **Looks right** or a second reel names the place.

## Planning

The planner asks for one thing at a time: an area's places, the route, or one day. Each question holds everything the model needs, so it needs no tools. The
map then checks the answer with fixed rules ([daycheck.js](../artifact/src/daycheck.js)): does the drive fit between two activities, does anything overlap, is
it more driving than you want? If a day can't work, the model gets one chance to fix it. What is still wrong is shown as a warning.

Two facts don't come from the model's memory ([facts.js](../artifact/src/plan/facts.js)):

- **Trains, buses and ferries** get the times of the timetable (`travel_time`, from Transitous). For a date whose timetable isn't out yet, the same weekday
  two or three weeks from now counts, and the ride says so. There is no free timetable for flights, so a flight is only checked against the distance.
- **Closing days** come from the opening hours on OpenStreetMap ([hours.js](../artifact/src/plan/hours.js)). A place is kept off the days it is shut.

Where neither knows anything, the plan says to check it.

## The AI model

[lib/llm](../lib/llm) has one file per kind of provider and one shape for all of them (`Provider` in
[types.ts](../lib/llm/types.ts)): a question with text and images goes in, text comes out. The questions and the checks are in the map, so they are the same
for every model. Where a provider can force an answer into a given JSON shape, the map sends that shape along; elsewhere it asks for JSON in words.

A Claude plan doesn't go through here, because the page asks claude.ai directly.

## Keeping it safe

- **Fixed operations only.** The map can't send database commands. It sends changes such as "move this pin", and
  [map-api.ts](../lib/local/map-api.ts) checks each one and runs them together or not at all.
- **Keys stay in the server.** They never reach the page or the log.
- **Only this computer.** The web server answers nobody else, unless you turn on **Show map on phone**. Then only phones that scanned the code get in.
- **One writer at a time.** The Claude app and `npm start` can both be open. They share the database by taking turns ([lock.ts](../lib/local/lock.ts),
  [shared-store.ts](../lib/local/shared-store.ts)).

## Where to find things

| Folder | What is in it |
|---|---|
| [artifact/](../artifact) | the map, the demo page and the build tools |
| [artifact/src/](../artifact/src) | the map's source, see below |
| [lib/local/](../lib/local) | the server: channels, downloads, database, backups, lookups |
| [lib/llm/](../lib/llm) | the AI providers |
| [lib/web/](../lib/web) | the web server of `npm start`, and phone access |
| [bench/](../bench) | the test of an AI model (`npm run test-model`): sample trips, answers and scoring ([how it is set up](evals.md)). The app itself never uses it |
| [scripts/](../scripts) | one file per `npm run` command |
| [test/](../test) | the tests; `test/e2e/` clicks through the app in a real browser |

The map's source, `artifact/src/`:

| Where | What is in it |
|---|---|
| `page.html` | the HTML, and the list of all other files in their order |
| `css/` | the styles |
| `merge.js`, `geomatch.js`, `evidence.js`, `daycheck.js` | the rules: what is one place, which spot is it, is the quote real, does a day fit |
| `base/` | map data, constants, countries, the shared `state`, small helpers |
| `store/` | where the data comes from, calls to the server, loading and saving |
| `reels/` | reading a reel: the question, the answer and its checks |
| `map/` | the street map, and the pins and routes on it |
| `screens/` | the bar, menus, list, place card, inbox and settings |
| `plan/` | the trip planner; it knows nothing of the screens, and neither do `store/`, `reels/` and `phone/` |
| `plan-screens/` | the planner's screens |
| `phone/` | the copies of pins and map that a phone reads |
| `boot.js` | starts it all |

Want to change something? [development.md](development.md) has the steps for each kind of change, and [CONTRIBUTING.md](../CONTRIBUTING.md) how to set up and test.
