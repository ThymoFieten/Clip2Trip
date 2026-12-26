# Choosing the AI model

Clip2Trip uses an AI model for two jobs: reading each reel to find the places in it, and suggesting routes and days for a trip. You pick the
model in `npm run setup`, and can change it later with `npm run setup ai`. The map and its checks are the same for every model.

## Your options

| | What you need | Cost | Where the map opens | Where your reels go |
|---|---|---|---|---|
| **Your Claude plan** | the Claude desktop app and a paid Claude plan | nothing on top of the plan | the Claude desktop app | Anthropic |
| **Your ChatGPT plan** (experimental) | a paid ChatGPT plan | nothing on top of the plan | your browser | OpenAI |
| **An API key**: Gemini, OpenAI, Anthropic, OpenRouter, Groq, Together and others | a key from that provider | their prices; some have a free tier with limits | your browser | that provider |
| **A model on your own computer**: Ollama, LM Studio, vLLM | a few GB of disk space, and preferably a good graphics card | free | your browser | to no AI company: your computer reads them |

Some questions that help you choose:

- **Do you already pay for Claude or ChatGPT?** Then you can use that plan.
- **Should friends see the map from their own phone or computer?** That works with a Claude plan, where the map is a page on claude.ai that you
  can share. With the other options the map is on your computer, and on [your own phone](#the-map-on-your-phone).
- **Don't want an AI company to see your reels?** Use a model on your own computer. (Place names are still [looked up online](#what-happens-with-your-data).)
- **Not sure how well a model does?** Try it on [sample reels](#trying-a-model), or [test it](#testing-it).

"Your browser" means: run `npm start` and open the address it prints. The map works as long as that window stays open.

## What a model needs

- **Images.** Many reels name a place only in the picture. A model that can't see images still works, but it gets only the caption, the note
  and the voiceover, and misses those places.
- **Answers in JSON**, a fixed format that programs can read. Most current models can do this. Setup tests it.
- **Room for the question.** For a reel that is about 4,000 characters of text and up to 4 images with still frames on them. For
  planning a trip it is up to about 11,000 characters.
- **Room for the answer.** Up to about 5,000 characters. A limit of 1,000 tokens is too short for reels with many places.

It doesn't need tools or web access. The map checks every answer: it looks for the quoted words in the caption, the note and the voiceover, and
looks the place up on OpenStreetMap. What fails goes to **Need a spot**. It can't check words that were only on screen, so there a model that
reads images badly can still give a wrong pin.

## Trying a model

```
npm run try
```

This opens a separate map with ten public sample reels. It asks which model you want, and then you press **Process** in the inbox and see what the model
makes of them. It has its own folder (`Clip2Trip-test` in your home folder) and no bot, so it can't touch your real map or message anyone.

**A Claude plan can't be used here.** It only works in a map that you published on claude.ai, and this map runs in your browser. To see what Claude does,
run `npm run setup`, or use an Anthropic API key. The test below does work with a Claude plan.

| Command | What it does |
|---|---|
| `npm run try` | start it (Ctrl+C stops it) |
| `npm run try provider` | choose another model, or enter a key again |
| `npm run try reset` | remove the test pins and start the reels over |

### Testing it

```
npm run test-model
```

This tests the model that setup chose, on the two jobs the map has for it: reading reels and planning trips. It ends with what works, and what to change
if something doesn't: for example a longer time limit, longer answers or fewer images. It tells a setup that needs a change apart from a model that makes
mistakes.

The quick test reads 3 sample reels and plans a weekend in Paris: about 10 to 25 questions. `npm run test-model full` reads ten sample reels and seventeen
written ones and plans five trips, about 90 to 220 questions. With a paid key that costs money. It says so first, and asks before it starts.

It only reads which model your setup uses, and changes nothing there. If you have no setup yet, it tests the model you chose in `npm run try`
(`npm run test-model try` always takes that one). The results are about your own setup, and stay on your computer in `Clip2Trip-test/results`.

**With a Claude plan** the test asks through [Claude Code](https://claude.com/claude-code), which must be installed and signed in. That is close to the map on
claude.ai, but not the same. It counts towards the limit of your plan, and stops when 95% of your week is used.

`npm run test-model help` shows more words, for people who change Clip2Trip; [evals.md](evals.md) says how the test is set up.

## Setting up each one

Setup asks for what it needs, suggests a model and tests it with one tiny image. Press Enter for the suggestion, or type the name of any other
model.

For Gemini, the Anthropic API and OpenAI, setup gets the provider's current list: the newest model of each kind, and "Show all" for the
rest. A newer model is never chosen for you, because it can cost more. `npm run setup check` tells you when there is a newer one, or when yours is
no longer there. For Anthropic and OpenAI it also says when yours is going away; Google's list doesn't show that.

### Your Claude plan

Install the [Claude desktop app](https://claude.ai/download) and sign in. Setup connects Clip2Trip to it, and you
[publish the map once](publish-artifact.md). Reading reels and planning count towards the plan of whoever presses the button.

### Your ChatGPT plan

Choose ChatGPT in setup. Your browser opens, and you sign in and allow Clip2Trip. This uses OpenAI's
[sign-in for open-source apps](https://developers.openai.com/siwc/token-sharing-open-source), which is new and can still change.

- A free account was refused when we tried it, and ChatGPT Go worked. OpenAI decides which plans and countries can use it; the
  test at the end of setup tells you.
- See and limit what Clip2Trip uses at [chatgpt.com/settings/usage](https://chatgpt.com/settings/usage).
- The sign-in is kept in the file `chatgpt.json` in the app folder (`%LOCALAPPDATA%\Clip2Trip` on Windows). `npm run try` uses the same one.
- `npm run chatgpt-login other` switches to another account, and `npm run chatgpt-login logout` signs out.

### Gemini

Make a key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey). There is a free tier with limits
([prices](https://aistudio.google.com/docs/pricing)). A new key can take a minute to work. A Gemini *subscription* can't be used: Google has no sign-in
for that.

### Anthropic API

Make a key at [console.anthropic.com](https://console.anthropic.com). You pay per use, separately from a Claude plan.

### OpenAI, OpenRouter, Groq, Together and others

Choose "An API key of OpenAI, …" in setup. It works with every service that follows OpenAI's format. Setup asks for the address:

| Service | Address |
|---|---|
| OpenAI | `https://api.openai.com/v1` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| Groq | `https://api.groq.com/openai/v1` |
| Together | `https://api.together.xyz/v1` |
| LM Studio, on this computer | `http://localhost:1234/v1` (no key) |
| vLLM, on this computer | `http://localhost:8000/v1` (no key) |

Setup then lists the models it finds there that can see images. Free tiers can be small: check the limits of
[Groq](https://console.groq.com/docs/rate-limits) and [OpenRouter](https://openrouter.ai/docs/api_reference/limits) against
[what a model needs](#what-a-model-needs).

### Ollama

Install it from [ollama.com](https://ollama.com), then download a model that can see images. For example:

```
ollama pull qwen2.5vl:3b
```

That one is about 3 GB; `qwen2.5vl:7b` is 6 GB. Setup lists what you have. A model that doesn't fit in the memory of
your graphics card runs partly on the processor, and a reel can then take minutes.

## When a limit is reached

At a limit per minute, the map waits and goes on by itself. When the day's limit or the credit is used up, it stops and says so. The reels that are left
stay in the inbox, and **Process** reads them later.

## What happens with your data

For each reel, the model gets the still frames, the caption, the note and the voiceover text. For planning it gets your saved places, the first names
of the people on the trip and what you wrote about it. A key stays in `.env` on your computer and never reaches the map page or the log.

| Provider | What they say about using it for training |
|---|---|
| Claude plan | only if you allow it in your [privacy settings](https://privacy.claude.com/en/articles/10023580-is-my-data-used-for-model-training), or when a chat is flagged for safety |
| Anthropic API | [not by default](https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training) |
| ChatGPT plan | [yes, unless you turn it off](https://help.openai.com/en/articles/5722486-how-your-data-is-used-to-improve-model-performance): Settings → Data controls → Improve the model for everyone |
| OpenAI API | [not by default](https://developers.openai.com/api/docs/guides/your-data) |
| Gemini, free tier | yes, but [not if you are in the EEA, Switzerland or the UK](https://aistudio.google.com/docs/terms) |
| Gemini, paid | [no](https://aistudio.google.com/docs/terms) |
| Groq | [reels are not kept by default](https://console.groq.com/docs/your-data) |
| OpenRouter | [depends on the company behind the model](https://openrouter.ai/docs/guides/privacy/provider-logging); you can shut out those that train |
| Your own computer | the reels go to no AI company |

**With every choice**, also a model of your own, place names go to OpenStreetMap search services and the points of a route to free route planners, to
find the spot and the travel time. If you turned on [voiceover](local-app.md#voiceover), the sound of each reel goes to Groq.

Google also asks for a *paid* key when you offer an app to other people in the EEA. Terms change, so read them yourself if this matters
to you. And tell your friends which one you use, because it reads their reels too.

## The map on your phone

Settings → **Show map on phone** works with every model, in two different ways:

| | Your Claude plan | Any other model (`npm start`) |
|---|---|---|
| At first | on | off |
| How | your computer puts a copy of your places and a street map around them on claude.ai | your phone opens the map on your computer; you scan a code once |
| Where it works | anywhere, also with the computer off | on the same Wi-Fi while `npm start` runs; elsewhere with Tailscale |
| What you can do | see places, plan trips | everything |
| When you switch it off | the copy is deleted, also for friends you share the map with; trips stay | every phone has to scan again |

With Claude, open the map in the Claude app on your phone, under Artifacts. The first time, keep it open on the computer for a few minutes, so
that the street map can be copied.

With `npm start`:

1. On the computer, open Settings and turn on **Show map on phone**. If Windows asks whether Node.js may use the network, allow it.
2. Scan the code with your phone's camera. The phone stays connected, also after a restart.

**It doesn't open?** The phone must be on the same Wi-Fi. Guest, hotel and campus networks often keep devices apart. Windows also blocks
it when it thinks your home Wi-Fi is "public": go to Windows Settings → Network & internet → Wi-Fi → your network, and choose Private
network.

**Away from home:** install [Tailscale](https://tailscale.com) on the computer and the phone, and sign in to the same account on both. Reload the
map, and Settings shows a second code, **Anywhere (Tailscale)**. The computer must stay on. We haven't tried this one with a real phone yet.

**Who can get in:** only a phone that scanned the code, and never from the open internet. Such a phone can do everything you can, so don't share the link.
On Wi-Fi the connection isn't encrypted, so use a network you trust. Tailscale does encrypt it.

## Changing to another model later

Run `npm run setup ai`. Your people, reels and pins stay. Trips don't move between a Claude map and the map of `npm start`, because
they are kept in different places.

## Settings in `.env`

Setup writes these. After a change by hand, stop `npm start` with Ctrl+C and start it again.

| Setting | Meaning |
|---|---|
| `LLM_PROVIDER` | `claude` (a Claude plan; also when it is empty), `chatgpt`, `gemini`, `anthropic`, `ollama`, or `openai` for every service in OpenAI's format |
| `LLM_BASE_URL` | the address of the service, if it isn't the usual one |
| `LLM_MODEL` | the model |
| `LLM_MODEL_QUICK` | optional: a cheaper model that reads each reel first. The main one is then asked only when the first finds nothing it can prove |
| `LLM_API_KEY` | the key |
| `LLM_VISION` | can the model see images: `yes`, `no` or `auto` |
| `LLM_MAX_IMAGES` | the most images per reel (4; for Ollama and Groq 2). Each image holds at least four frames |
| `LLM_MAX_TOKENS` | the longest answer (4096; for Gemini, OpenAI and Anthropic 16384, because their thinking counts too) |
| `LLM_TIMEOUT_S` | how many seconds to wait for an answer (180; for Ollama 900) |
| `LLM_NUM_CTX` | only for Ollama: how much text the model can take in at once (16384 tokens) |

The suggested model of each provider is in [lib/llm/config.ts](../lib/llm/config.ts). How the map talks to a model is in
[architecture.md](architecture.md#the-ai-model).
