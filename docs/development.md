# Developing Clip2Trip

How to add or change something without breaking the rest. Read [architecture.md](architecture.md) first: it is one page and explains the parts.
Setting up, the tests and what makes a good pull request are in [CONTRIBUTING.md](../CONTRIBUTING.md).

- [The map's code in five minutes](#the-maps-code-in-five-minutes)
- [Recipes](#recipes)
- [Version numbers](#version-numbers)
- [Keeping it fast](#keeping-it-fast)
- [Common mistakes](#common-mistakes)

## The map's code in five minutes

**One state, one way to draw.** Everything the page knows is in `state` ([base/state.js](../artifact/src/base/state.js)). There is no framework: a
click changes `state` (after saving, if something has to be saved) and then calls a `render…` function, which draws that part again from scratch.
`renderAll()` draws everything and is always safe to call.

```
click → save (write / changeDoc) → change state → renderAll() or a smaller render…()
```

**The logic doesn't know the screens.** Code in `plan/`, `reels/`, `store/` and `phone/` never imports from `screens/` or `plan-screens/` (`npm run lint` refuses it). It says what
happened with `tell("plan")` or `tell("toast", "Saved.")`, and the screen that shows it says `listen("plan", renderPlan)`. All names are listed in
[base/tell.js](../artifact/src/base/tell.js). So this code can be tested without screens, and a screen can change without touching it. The code in
`map/` still calls screens directly; do it the new way when you change something there.

**Elements** are made with `h("div", { class: "row", onclick: fn }, "text", child)` from [base/elements.js](../artifact/src/base/elements.js). Text never
becomes HTML that way. Don't use `innerHTML` for anything that comes from a reel, a person or a model.

**Four modes.** `state.mode` says where the data comes from; [store/mode.js](../artifact/src/store/mode.js) decides it. Something new has to make sense in each:

| Mode | When | Can change |
|---|---|---|
| `sql` | the server on this computer answers | everything |
| `cloud` | a phone or another view on claude.ai, without the server: a copy of the pins | trips and plans only |
| `mock` | sample data | everything, but nothing is saved |
| `none`, `pending` | nothing is connected (yet) | nothing |

A guest (`state.guest`) looks at someone else's map, and `canPlan()` says whether this person may change trips.

**Two kinds of storage.** They are apart on purpose, because plans also work with the computer off:

| What | Where | Save it with |
|---|---|---|
| people, reels, pins | the database on the computer | `write([{ type: … }])` in [store/server.js](../artifact/src/store/server.js) |
| trips and plans | documents in the page's storage (with `npm start`: the same database, through [docs.ts](../lib/web/docs.ts)) | `patchTrip()` and `writeDay()` in [plan/sync.js](../artifact/src/plan/sync.js) |

Never write a plan document directly. `patchTrip` and `writeDay` refuse to overwrite a change from another device.

**One pin per place.** Two people can save the same place, so what you see is a merged place. `viewGroups()`, `leadOf()` and `placeOf()` in
[store/merged-places.js](../artifact/src/store/merged-places.js) go from a pin to its place. `visiblePins()` gives one pin per place, with the filters on.

## Recipes

There is no build step to run: whoever needs the page puts `artifact/src` together itself ([build-page.mjs](../artifact/tools/build-page.mjs)).
While `npm start` runs, start it again to see a change.

### A new panel or screen

1. Make `artifact/src/screens/<name>.js` with a `render<Name>()` that fills `$("panelBody")` and sets `$("panelEyebrow")`.
2. Add an `@include` line for it in [page.html](../artifact/src/page.html), next to the other screens.
3. Add its name to the list in `renderAll()` ([top-bar.js](../artifact/src/screens/top-bar.js)).
4. Open it with `openPanel("<name>")`. A button in the bar gets its click in [boot.js](../artifact/src/boot.js).
5. Should a reload come back to it? Then add it to `saveView()` and `restoreView()` in [panel.js](../artifact/src/screens/panel.js).

### A new change to a pin or reel

1. Server: add a `type` to `CHANGE` in [map-api.ts](../lib/local/map-api.ts) with a zod check for each field, and its case in `apply()`. All changes of
   one call are saved together or not at all.
2. Page: add an `op…` function in [pin-changes.js](../artifact/src/store/pin-changes.js) that calls `write()` and then changes `state` the same way.
3. Count `API` up in both ([version numbers](#version-numbers)): an older server refuses a type it doesn't know.
4. Test the server side in `test/map-api.test.ts`.

### A new field on a pin or reel

1. Add the column in [schema.ts](../lib/local/schema.ts) (`alter table … add column if not exists`) and count `SCHEMA_VERSION` up. Existing databases are upgraded
   when they open, after a copy of their rows is saved.
2. Reading: pins come along by themselves (`p.*`); a reel's column has to be in `Q_REELS` in `map-api.ts`.
3. Page: clean it in `normPin` or `normReel` ([base/rows.js](../artifact/src/base/rows.js)). Nothing else in the page checks what the server sends.
4. Should a phone see it? Then it has to be in the copy ([phone/pin-copy.js](../artifact/src/phone/pin-copy.js)).

### A new field on a trip or day

These are documents, so there is no table to change. Clean and default it in `normPlan` ([plan/model.js](../artifact/src/plan/model.js)). Plans saved before your
change don't have the field: that has to be fine.

### A new server tool

1. Register it in [tools.ts](../lib/local/tools.ts). Set `readOnlyHint: true` when it only reads: the Claude app then runs it without asking.
2. For a web lookup, take `use` and open the database only around your own reads and writes, never during the web call. Free public services go through
   `politeFetch` (one request a second per host).
3. Add it to `TOOLS` in [build-mcpb.ts](../scripts/build-mcpb.ts) (a test tells you when you forget), and to `PHONE_TOOLS` in
   [server.ts](../lib/web/server.ts) if a phone may use it.
4. Call it from the page with `call("<tool>", args, true)`; leave out `true` when it changes something.

### A new question to the AI model

1. Put the question, the call and the check of the answer in one file, like [plan/wishlist.js](../artifact/src/plan/wishlist.js). `askJson()` asks and asks once more
   when the answer isn't JSON.
2. Check everything that comes back: known ids only, numbers in range, texts cut to length. The model suggests; the page decides.
3. Don't save an answer without a click, unless the person pressed a button that says so.
4. Show errors with `draftCopy()` or `sampleCopy()`, which know every error code.
5. Try it on a real model: [evals.md](evals.md).

### A new AI provider

If it has an OpenAI-compatible address, it already works with `LLM_PROVIDER=openai` and `LLM_BASE_URL`. Otherwise:

1. Write `lib/llm/<name>.ts` that returns a `Provider` ([types.ts](../lib/llm/types.ts)). Turn its errors into `LlmError` codes: the page's behaviour depends on them.
2. Add it to `ProviderId` in `types.ts`, to `PROVIDERS` and `IDS` in [config.ts](../lib/llm/config.ts), and to `build()` in [index.ts](../lib/llm/index.ts).
3. Add it to the setup ([setup.ts](../lib/llm/setup.ts)) and to [ai-providers.md](ai-providers.md).

### A new channel for messages

One file in [lib/local/channels](../lib/local/channels) that exports a `ChannelDef`, and its line in `index.ts`. Sender ids start with the channel's name
(`telegram:123`). Who is let in, notes and replies are the same for all channels and are already done in `channel.ts`.

### Running another program

Use `runProgram()` in [lib/run.ts](../lib/run.ts). It collects the output and stops the program after a time limit.

## Version numbers

| Number | Where | Count it up when |
|---|---|---|
| `API` | [map-api.ts](../lib/local/map-api.ts) and [problems.js](../artifact/src/store/problems.js), the same in both | the map needs something an older server can't do |
| `SCHEMA_VERSION` | [schema.ts](../lib/local/schema.ts) | `TABLES` changes |
| `PAGE_BUILD` | [problems.js](../artifact/src/store/problems.js) | you publish the map on claude.ai |

The page and the server are updated apart from each other. A person can have a new page with an old server or the other way round, so both have to keep working.

## Keeping it fast

Measured in December 2026 with 1,500 pins from 750 reels, in Chromium on a 4-core cloud machine:

| What | Time |
|---|---|
| Draw everything (`renderAll`) | 2 ms |
| A letter typed in search | 5 ms |
| One step while dragging a pin (places are merged again) | 2 ms |
| `load_map` in the server | 34 ms |

What keeps it that way:

- **No search through a list inside a loop over a list.** For one pin, `state.pins.find(…)` is fine. For all of them, make a `Map` first.
- **Ask for the view once.** `viewGroups()` compares all pins with what it remembers, so call it before a loop and not in it.
- **`state.reels` is replaced, never changed in place.** `reelById()` keeps an index per list. A `push` would leave the new reel out of it. (Changing a field
  of a reel is fine.)
- **Hold the database briefly.** Only one process can have it open. Never keep it during a download, a web call or a question to a model.
- **Phones get compressed answers** over Wi-Fi (`finish()` in [server.ts](../lib/web/server.ts)). The computer's own browser doesn't: there it would only cost time.

## Common mistakes

- **"The map has no … to stand in for"** in a test: `loadSrc` knows the page's functions by name. After renaming one, rename it in the tests and in `bench/` too.
- **Two functions with the same name** in different files of `artifact/src` break the whole page, because all files share one scope. A test catches it.
- **Code outside a function** runs in the order of `page.html`. A constant made from another file's constant needs that file higher in the list.
- **A line that `build-demo` changes** is gone: the demo page is made from the map by replacing a few exact lines ([build-demo.mjs](../artifact/tools/build-demo.mjs)).
- **Browser tests fail with an empty map**: the map library comes from a CDN (`cdn.jsdelivr.net`, `cdnjs.cloudflare.com`). Behind a strict firewall those have to be allowed.
