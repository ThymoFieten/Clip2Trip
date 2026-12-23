# Choosing the AI model

Clip2Trip needs a model for two jobs: reading each reel (frames, caption, note, voiceover) to find the places in it,
and drafting trip days and routes in the Plan tab. You pick the model in `npm run setup`. Run `npm run setup -- --ai`
to switch.

| Choice | Cost | Runs where | Map opens in | Reads frames |
|---|---|---|---|---|
| **Claude in claude.ai** (default) | your Claude plan, nothing extra | Anthropic, through the claude.ai artifact | the Claude desktop app | yes |
| **Your own API key**: OpenAI, OpenRouter, Groq, Together, Gemini, Anthropic API | the provider's prices (Gemini and Groq have free tiers) | the provider | your browser (`npm start`) | if the model has vision |
| **Your ChatGPT plan** (experimental) | a paid ChatGPT plan, nothing extra | OpenAI | your browser (`npm start`) | yes |
| **Your own hardware**: Ollama, LM Studio, vLLM | free | this computer (or your own server) | your browser (`npm start`) | if the model has vision |

## How it fits together

- **Claude in claude.ai**: the map is a published claude.ai artifact. It asks Claude through the artifact's `sample`
  capability, and it reaches this computer's Clip2Trip server through the Claude desktop app (`host:clip2trip`). This
  path is the same as it always was.
- **Any other model**: `npm start` runs a small web server on this computer
  ([lib/web/server.ts](../lib/web/server.ts)). It serves the same map page and offers the same server tools. The page's
  model calls go through the server to the model in `.env` ([lib/llm](../lib/llm)). You need neither claude.ai nor
  the Claude desktop app.
  - The key stays in `.env` and in the server process. The page, the log and the problem report never see it.
  - The server only answers this computer (127.0.0.1), unless you turn on [Show map on phone](#the-map-on-your-phone). It
    refuses other websites and needs a token that is put into the page it serves.

The map builds the prompts and checks the answers itself, whatever the model. A place is pinned only when the quote
the model gives really appears in the reel's text and OpenStreetMap finds the name. A small model's mistakes
therefore end up in "Need a spot" instead of as wrong pins. A model without vision gets the caption, note and
transcript only. Its "I saw it on screen" claims count as guesses.

## The map on your phone

Both kinds of map have a switch in Settings → **Show map on phone**. They work differently:

| | Claude in claude.ai | Any other model (`npm start`) |
|---|---|---|
| At first | on | off |
| How | the computer copies your places and a street map around them into the map's storage on claude.ai | your computer lets the phone open the map itself; you scan a QR code once |
| Where it works | anywhere, also with the computer off | while `npm start` runs, on the same Wi-Fi; from anywhere with Tailscale |
| What you can do | see places, plan trips | everything, also Update, reading reels and changing pins |
| Switched off | the copied places and street map are deleted, also for friends you shared the map with (trip plans stay) | the phone link closes, and every phone has to scan again |

With `npm start`:

1. Open the map on the computer, then Settings → Show map on phone. Windows may ask whether Node.js may use the network: allow it.
2. Scan the code with the phone's camera. The phone stays connected, also after a restart.

**It doesn't open?** The phone must be on the same Wi-Fi. Guest, hotel and campus networks often keep devices apart.
Windows often marks home Wi-Fi as "public" and then blocks this: in Windows Settings → Network & internet → Wi-Fi → your
network, choose Private network.

**Away from home:** install [Tailscale](https://tailscale.com) on the computer and the phone and sign in to the same account (its
Personal plan is [free for non-commercial use](https://tailscale.com/pricing)). Reload the map: Settings then shows a second code, "Anywhere
(Tailscale)". The computer still has to be on. Not tried with a real phone yet.

**Who can get in:** only a phone that scanned the code. It holds a secret key, and the server answers private
networks only, never the internet. A connected phone can do what you can, including using your AI model, so don't share
the link. On Wi-Fi the connection isn't encrypted, so use a network you trust; Tailscale encrypts it.

**Not chosen:** a public tunnel such as [Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) would
put the map on the public internet under an address that changes at each start, and is meant for testing. A copy that
works with the computer off needs hosting (which Clip2Trip avoids) or https, so only the claude.ai map has it.

## The `.env` lines

Setup writes these, and you can also edit them by hand:

| Variable | Meaning |
|---|---|
| `LLM_PROVIDER` | `claude` (default), `openai` (any OpenAI-compatible endpoint), `ollama`, `gemini`, `anthropic`, `chatgpt` |
| `LLM_BASE_URL` | the endpoint (each provider has a default, see below) |
| `LLM_MODEL` | the model |
| `LLM_MODEL_QUICK` | optional cheaper model for the first read of each reel (default: `LLM_MODEL`) |
| `LLM_API_KEY` | the key (not needed for Ollama or a local LM Studio/vLLM) |
| `LLM_VISION` | `yes` / `no` / `auto`: does the model take images (setup tests it and writes yes or no) |
| `LLM_MAX_IMAGES` | contact sheets per reel (default 4, Ollama and Groq 2); each sheet is 4+ frames |
| `LLM_MAX_TOKENS` | longest answer (default 4096; 16384 for Gemini, OpenAI and the Anthropic API, whose thinking counts as output) |
| `LLM_TIMEOUT_S` | seconds per call (default 180, Ollama 900) |
| `LLM_NUM_CTX` | Ollama's context window (default 16384) |

`GROQ_API_KEY` (voiceover transcripts, optional) is separate and works with every choice.

After a change, stop `npm start` (Ctrl+C) and start it again.

**Answer shape (2026-12-20).** For reel reading, the wishlist and the trip outline the map sends the JSON schema of the
answer along, and the server passes it on where the provider can enforce it: Anthropic `output_config.format`,
OpenAI-compatible and Gemini `response_format: json_schema` (strict), Ollama `format`, ChatGPT `text.format`. An
endpoint that rejects it is asked again in plain JSON mode and not sent a schema again. Day plans and routes go
without one (their shapes are large). A model's refusal comes back as `refused`, which the map does not retry. Token
counts, where the provider gives them, are in the `[ai]` log line and in each reel's trace (`npm run reels -- report`).

## Per provider

**Ollama (free, on your own computer).** Install it from [ollama.com](https://ollama.com). Then pull a model that
reads images:

```
ollama pull qwen2.5vl:3b
```

That download is about 3 GB. `qwen2.5vl:7b` (about 6 GB) reads on-screen text better;
`gemma3:4b` also works. Setup lists what you have pulled and suggests one. With 4 GB of video memory or less, part of
the model runs on the processor, and a reel can take minutes. A text-only model such as `llama3.1` works too, reading captions only.

**OpenAI-compatible.** Choose this for OpenAI, OpenRouter, Groq, Together, LM Studio or vLLM. Give the base address:

- OpenAI: `https://api.openai.com/v1` (default)
- OpenRouter: `https://openrouter.ai/api/v1`, where models are named like `google/gemma-4-31b-it:free`
- Groq: `https://api.groq.com/openai/v1`, with `qwen/qwen3.8-27b` (the only one there that reads images). See the free tiers below.
- Together: `https://api.together.xyz/v1`
- LM Studio: `http://localhost:1234/v1` (no key)
- vLLM: `http://localhost:8000/v1` (no key)

Setup shows the models the endpoint lists. Model names change often: pick a current one that takes images.

**Gemini.** Get a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) (free tier, no card). Clip2Trip uses
Gemini's OpenAI-compatible endpoint (`https://generativelanguage.googleapis.com/v1beta/openai`). Defaults:
`gemini-helium`, with `gemini-3.5-flash-lite` for the first read of each reel. A new key can take a minute to work.

**Anthropic API.** Get a key at [console.anthropic.com](https://console.anthropic.com), which is paid per use.
Defaults: `claude-sonnet-5-5`, with `claude-haiku-5-5` for the first read of each reel. Choose this when you want
Claude without claude.ai; with a Claude plan, the default choice costs nothing extra.

**Your ChatGPT plan (experimental).** Choose ChatGPT in setup, or run `npm run chatgpt-login`: your browser opens, you
sign in and allow Clip2Trip, and reels then count towards your own plan. No API key. It uses OpenAI's
[preview for open-source apps that run on your own computer](https://developers.openai.com/siwc/token-sharing-open-source).

- **Which plans:** a **free account does not work**: on 2026-12-20 OpenAI's page refused one ("you can't continue with
  this workspace and plan") and offered an upgrade. The same account with **ChatGPT Go works** (tried the
  same day, in the Netherlands). OpenAI's docs also mention Plus and Pro; we have not tried those. The sign-in ends with a small test that tells you. Without a paid plan, use a free Gemini key.
- **Models:** setup lists what your account may use and suggests one, with a smaller one for the first read of each reel.
  Go offered `gpt-6-luna` and `gpt-5.6-luna`.
- **Tried on 2026-12-20** with `gpt-6-luna` on ChatGPT Go, on the ten `npm run try` reels (`compare`): 9 placed, 1 needs a
  spot, 0 failed; 43 places, 42 with checked evidence, 25 found on OpenStreetMap; 10 calls, about 13 seconds per reel.
- **Limits:** see and cap what Clip2Trip uses at [chatgpt.com/settings/usage](https://chatgpt.com/settings/usage). At the
  limit the map stops and keeps the remaining reels as "new". Only if you allow credits there does it go on after that.
- **Where the sign-in lives:** `chatgpt.json` in the app folder (`%LOCALAPPDATA%\Clip2Trip` on Windows), not in `.env` and
  outside cloud sync. The map page and the log never see it. The test copy (`npm run try`) uses the same one.
- **Another account:** `npm run chatgpt-login other`. **Sign out:** `npm run chatgpt-login logout`.

**Why not a Gemini plan?** Google has no such sign-in, and using the Gemini CLI's login in other software is
[against its terms](https://github.com/google-gemini/gemini-cli/discussions/20632). Use the free API key above.

## Free tiers compared (checked 2026-12-19)

One reel is one or two requests with up to 4 contact sheets and about 4,000 characters of prompt.

| | Gemini | Groq | OpenRouter `:free` |
|---|---|---|---|
| Model with images | `gemini-helium`, `gemini-3.5-flash-lite` ([prices](https://ai.google.dev/gemini-api/docs/pricing)) | only `qwen/qwen3.8-27b`, at most 3 images, of which 2 fit the free limit ([vision](https://console.groq.com/docs/vision)) | a few; they come and go |
| Free limits | per project, only shown in [AI Studio](https://aistudio.google.com/rate-limit), not published ([limits](https://ai.google.dev/gemini-api/docs/rate-limits)) | 10 requests and 8,000 tokens a minute (7,000 of them input, 1,000 output, each image counts as about 2,048), 100 requests and 200,000 tokens a day, so about 30 reels ([limits](https://console.groq.com/docs/rate-limits)) | 20 a minute, 50 a day without credits ([limits](https://openrouter.ai/docs/api_reference/limits)) |
| Card needed | no | no | no |
| Your data | in the EEA, Switzerland and the UK not used to improve Google's products ([terms](https://ai.google.dev/gemini-api/terms)) | not kept by default, not trained on ([data](https://console.groq.com/docs/your-data)) | depends on the provider behind the model; some train on it ([logging](https://openrouter.ai/docs/guides/privacy/provider-logging)) |
| Fits ten reels | yes, as far as the docs tell | barely: about one reel a minute with 2 sheets; planner prompts are too big | only just, and the models are often busy |

**Groq's free tier, tried on 2026-12-19** with `qwen/qwen3.8-27b`, in the map, on the ten `npm run try` reels: 7 placed (26
places), 3 need a spot, 0 failed, about a minute per reel. An answer may be at most 1,000 tokens, so two reels with
many places were cut off after six; the map now asks again for the missing ones (one more request each). A paid Groq plan has higher limits; `LLM_MAX_IMAGES=3` then uses all three images.

**Recommended for a free try: Gemini.** Two things to know. Google's pricing page says free use is used to improve its
products, while its terms exempt the EEA; the terms are the binding text. The same terms ask for a *paid* key when you
offer an app to other people in the EEA, so use the free key for your own testing, not as the default for a group.

When a limit is hit, the map waits as long as the provider asks and goes on. When the day's quota is used up it stops,
says so, and keeps the remaining reels as "new".

## What differs from the claude.ai path

- **Phones:** both work on a phone, in different ways: see [The map on your phone](#the-map-on-your-phone).
- **Friends looking along:** a claude.ai map can be shared as view-only. The standalone map has no view-only link.
- **Separate trip plans:** trips and plans made in the standalone map are kept in the local database (`doc:` rows in
  `kv`). Plans made in the claude.ai artifact stay in the artifact's storage. Switching does not move them.
- **Planner tools:** the planner gives the model the day's data inline instead of as tools it can call. The plan is
  the same; it is a little less precise on very long trips.
- **Quick tier:** with only `LLM_MODEL` set, the "ask a bigger model when the first read finds nothing" step is
  skipped, since it would ask the same model again. Set `LLM_MODEL_QUICK` to a cheaper model to get it back.
- **Wording:** the map names the model that is in use ("Gemini pins them"); Settings → AI shows it in full.

- **@handles:** many captions name a place only by its Instagram handle. The prompt asks the model to find out whose
  account it is. A model that can search the web, or knows the place, does this well; another one leaves such places
  out or in "Need a spot". OpenStreetMap is no fallback: tried on 2026-12-19, its free search servers answered 2 of 8
  lookups by Instagram account, in over 35 seconds each, without one match.

## Testing a model

**`npm run try`** starts a separate test copy with ten public travel reels, to see what a model makes of them. It lives
in `Clip2Trip-test` in your home folder, with its own database and its own `.env`, on http://127.0.0.1:8791. It has no
Instagram login, so it can't touch your real map or message anyone. The first start downloads the reels and asks for a
Gemini key.

| Command | What it does |
|---|---|
| `npm run try` | start the test copy (Ctrl+C stops it) |
| `npm run try key` | enter the Gemini key again |
| `npm run try provider` | choose another provider |
| `npm run try compare` | read all ten reels once and print a table; also saved in `Clip2Trip-test/results` |
| `npm run try compare <model>` | the same with another model of that provider |
| `npm run try reset` | delete the test pins and start the reels over |
| `npm run try plan` | the planning benchmark: varied trips planned and scored (below) |

The table counts, per reel, the places found, those with checked evidence, those found on OpenStreetMap, and the time.

### The planning benchmark

**`npm run try plan`** plans five varied trips (\*) with the model, `npm run try plan all` all fourteen, and scores the
plans on what the travellers would notice. `npm run try plan list` shows who travels, how, and what each trip tests. It
runs the map's own planner code (prompts, answer checks, OpenStreetMap lookups, road routing), cut out of
`artifact/map.html`, so a change to a prompt shows in the score. Nothing touches the real map.

| Trip (`only <id>`) | What it tests |
|---|---|
| `nz`\* NZ North Island, campervan, 7 nights | driving limits, musts on the way, the Tongariro Crossing (early start, own day, shuttle to book), rest days |
| `jp` Japan by rail, 6 nights | no car, timed trains, the Ghibli Museum closed on Tuesdays, a market that closes early, the flight home |
| `ib` Lisbon + Barcelona with a toddler | a flight day between countries, the daily nap (13:00-15:00), relaxed pace, no hikes, Monday/Sunday closures |
| `sco` Scotland in 4 nights | more musts than nights: leave Orkney out rather than drive 8 hours |
| `par` Paris weekend by train | fixed train times, packed pace, closures, swapping a sight, a free evening |
| `bike`\* Danube by bike, a fit couple | at most 70 km a day, no car, closures; then a sore knee: part by train |
| `bak`\* Vietnam alone, 23, hostels | a small budget with prices, a night train, a flight home; then a change of plan with new friends |
| `isl` Greek islands, honeymoon in July | ferries with times, midday heat, a sunset; then the ferry is cancelled |
| `gen`\* Switzerland, 6 to 81, one in a wheelchair | step-free places, a waterfall with stairs, dinner on time; then a slow morning, and a wish that can't be done |
| `frd`\* Slovenia, five friends, one car | a zipline not everyone wants (split up), a fair share for each, a budget; then thunder |
| `hut` Iceland hut to hut, on foot | days without a road, a bus at both ends, rivers to wade; then a storm |
| `win` Tromsø in February, 68, no licence | short days, northern lights, a place without a bus, no walks on ice; then clouds, and whales that have left |
| `sri` Sri Lanka, five saved places for 11 days | fitting ideas marked as extra, the hill train booked, early starts |
| `rom` Rome over Easter, four friends | closed on the holidays, food first; then a morning that is sold out |

Stages (`stage <list>`), each scored on its own so one bad answer doesn't spoil the next:
`wish` (must/nice/skip against the key), `route` (nights, musts reached, driving limits, detours, nights where there is
a lot to do), `days` (Build days on a good route), `rework` (a fixed day, then two wishes after each other: the second
must not undo the first, and the rest of the day stays), and `e2e` (the model's own route, then Build days; not in the default run).

Every check is a fixed rule, no model judges another: every day planned, every reachable must on a day, no place
twice, nothing they skip, each day from last night's stop to tonight's, no day that can't work (the map's own day
check), places near the day, the pace, easy days and long days, outdoor things in daylight (sunrise and sunset for the
place and date), what sells out flagged to book, trains and flights with times, no car on a public-transport trip,
places open on that weekday, early starts where a place needs one, mostly their own saved places, added places that
exist on OpenStreetMap, plus each trip's own (the nap, the flight home, the train back). For kinds of travellers:
a must someone can't do is swapped for a version that fits or left out with a word about it; who skips something gets
something else and the day says so; everyone gets a fair share of what they saved; where no bus goes a taxi or tour with
price and booking note; the budget is soft (up to 10% over costs little if the plan shows it, more or unseen costs a
lot); at most so many km a day by bike or on foot; ideas nobody saved marked as extra when there are few saved places.
A changed wish should change the minimum: what it doesn't touch stays within the hour, and the answer says what it drops. A check's weight says how
much it would bother them: 3 = the trip breaks, 2 = clearly off, 1 = polish. The score per stage is the weighted
share passed, and a failed weight-3 check also cuts the whole stage by up to half: one missing highlight matters more
than twenty small things done right. Also checked: time for lunch on full days, enough time per place, no zigzag, and
that the planner's own steps (the trip outline) worked.

`npm run try plan claude [model]` uses Claude through the `claude` CLI on your Claude plan (signed in with
`claude auth login`; default `sonnet`, no JSON schema, like `sample` in claude.ai); otherwise the test copy's model
(`npm run try key`). `offline` skips OpenStreetMap and routing. The report (`results/plan-<time>-<model>.md`) lists
what went wrong, worst first, and the change since the last run of the same model (saying when the prompts changed since); `-calls.jsonl` has
every prompt and answer. The default run plans 36 days, about 100 model calls (`all`: about 270); the first five trips
(30 days, about 80 calls) took 5 minutes with `claude` (four stages at a time, `parallel <n>`) and about 2% of the weekly
limit of a Claude Pro plan on 2026-12-21. `claude` stops by itself at 95% of that
limit. `only par stage days,rework` is a cheap first try (about 8 calls). `replay <calls.jsonl>` scores the answers of an earlier
run again after a check changed, without a model. One run is one sample: expect a few points of difference between two runs of the same prompts. `test/plan-bench.test.ts` checks the scoring
itself with a scripted model: a good plan scores high and each broken one is caught by the check about it.

`npm run setup -- --check` sends the setup's image test to the model in `.env`. For a fuller check, the live test also
runs the map's own reel prompt:

```powershell
$env:LLM_LIVE='1'; $env:LLM_PROVIDER='ollama'; $env:LLM_MODEL='qwen2.5vl:3b'; node --import tsx --test test/llm-live.test.ts
```

Without `LLM_LIVE=1` that test is skipped, so `npm test` never calls a real model.
