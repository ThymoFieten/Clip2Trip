# Run Clip2Trip on your own computer

**Coming from ReelsBot** (the old name): your data, `.env` and backups are used as they are, and the old setting names
and folders keep working. Only the server has a new name, `clip2trip`: install the new extension and remove the
`reelsbot` one (or run `npm run setup`, which replaces the config entry), then use a map published after the rename.

No server, no Vercel, no Supabase. Everything lives in `data/pglite/` (a small Postgres database
in a folder, git-ignored). The map's **Update** button asks Instagram and/or Telegram for the bot's new
messages when you press it. (They are also picked up every 15 minutes while the Claude app is open, so the bot
answers people in time; the reels themselves are downloaded and read when you press Update.) The map only works in the **Claude desktop
app** (it talks to a small local server the app starts for you).

## Once

1. Install [Node.js 22](https://nodejs.org). yt-dlp (required) can come from setup: when it is missing,
   `npm run setup` offers to download the official build (checked against the release's checksums) into the app
   folder, where it updates itself weekly. Or install it yourself (`winget install yt-dlp`, `brew install yt-dlp`,
   `pip install yt-dlp`); setup saves its full path in `.env` so the Claude app finds it.
2. In the Clip2Trip folder: `npm install`
3. `npm run setup` and follow it. It walks through five steps and checks each one; run it again any time,
   steps that are done are skipped (`npm run setup -- --check` only checks):
   1. tools (Node, packages, yt-dlp) and the data folder: when the Clip2Trip folder is in OneDrive, Dropbox or
      iCloud, a new install keeps its database in the app folder (`%LOCALAPPDATA%\Clip2Trip`, `~/Library/Application
      Support/Clip2Trip`, `~/.local/share/clip2trip`) instead; an existing one gets the steps to move it;
   2. how people send places: Instagram, Telegram or both (`npm run setup -- --channels` asks again later).
      For Telegram it asks for the bot's token ([telegram-setup.md](telegram-setup.md)) and skips the two
      Instagram parts below if you don't use Instagram.
      Instagram, the Meta app: short instructions ([meta-setup.md](meta-setup.md) has the details), then it asks for the
      app ID, secret and redirect address and writes them to `.env`;
   3. Instagram, logging in as the bot: open the link, log in as the **bot**, press Allow, paste the address you land on.
      A 60-day token goes into `.env`; every Update renews it;
   4. you: your name and your own Instagram username (person 1 on the map), and for Telegram a one-time link
      that connects your own account;
   5. the Claude desktop app: it shows the `mcpServers.clip2trip` entry it wants to add and asks first (the old
      config is kept as `.bak`). Then quit the Claude app fully (tray icon → Quit) and open it again.

   Run it from the folder you will keep (the entry points at this folder's files).

   **Or: the server as a desktop extension** (instead of step 5). `npm run build-mcpb` makes
   `dist/clip2trip.mcpb` (for this computer's system; ~40 MB, with its own packages; its version is the latest release on
   `main`, or `-- --version x.y.z`). Remove the `clip2trip`
   entry (or the old `reelsbot` one, and the old `reelsbot` extension) from the app first; setup keeps a `.bak` of
   `claude_desktop_config.json`. Otherwise the app runs two servers. Install it from Claude app → Settings → Extensions → Advanced settings → Install Extension (Windows
   may not open `.mcpb` files with Claude on a double-click), pick the Clip2Trip folder (where `.env` and `data/`
   are), quit Claude from the tray, reopen it and open the map. It runs on the app's own Node, so no separate
   `node.exe` shows up. If the map says the server is not connected, uninstall the extension and run
   `npm run setup` again.


## Every day

Open the map in the Claude desktop app (publish it once first: [publish-artifact.md](publish-artifact.md)) and
press **Update**. It pulls new DMs and their video frames (the server keeps downloading in the background and the map checks in every ~40 s until all are in),
then **Process N new reels** lets Claude place them. Claude does not rate its own certainty: for every place
it says where the name comes from (the 📍 tag, the caption, the sender's note, the voiceover, text on screen,
or "recognised from the images") and quotes the words. The map checks each quote against the reel's text.
A reel is pinned automatically only when a checked name is also found on OpenStreetMap; anything else waits
in **Need a spot** as a guess, with the reason. The card says where each name came from. Claude Haiku reads
each reel first; only a reel where Haiku names nothing checkable is retried with the default model.

**Friends join by DM.** **Invite someone** (at the bottom of the inbox, and in Settings) copies a message with the link to the bot.
Someone who is not on the map yet sends the bot anything. Within 15 minutes (or on
the next Update) the bot says what it is and asks their name (once; on Instagram only within 24 h of their message), and **Want to join** in the map's inbox shows
them with that name. **Accept** puts them on the map (up to 10 people) and fetches what they already sent;
**Ignore** keeps them out, and they are never mentioned again (**Show ignored people** → Bring back).
To have the bot introduce itself as yours ("I'm Robin's travel bot"), put `CLIP2TRIP_OWNER_NAME=Robin` in `.env`; everyone who
writes to the bot then reads that name. The bot also tells them when it has their name, and at the first Update after **Accept** that they are in (on Instagram only
within 24 h of their last message). The link lets people send reels, not see the map: you share that separately.
`npm run reels -- add-user <Name> <instagram username>` still adds someone ahead of time.

**One person, two channels.** When someone already on the map also writes on the other channel, they show up in **Want
to join** once more. Pick **Same person as …** there and both accounts fill one list. This is never done automatically,
also not when the names match. It can't be undone in the map, so check the username first.

Instagram DMs sent while the computer was off are picked up when the Claude app opens, up to 500 per chat
(Meta only promises the newest 20, but in our test all 77 in a chat could be read). Telegram deletes messages the app hasn't picked up within 24 hours;
after such a gap the next Update says that some may be lost ([telegram-setup.md](telegram-setup.md)).

By hand (the Claude app can stay open: its servers hold the database only while they are busy, and the command
waits up to 15 s for them): `npm run reels -- fetch` pulls once
(`--no-replies`: the bot never sends anything), `-- status` and `-- users` show what is stored.

**Backups.** People, reels and pins live in one database folder, `data/pglite`. Trips and their plans live in the map's
own storage on claude.ai (with `npm start`: in the same database); each Update also copies the changed ones to this
computer (one copy a day, the newest 5 per trip). The map's Settings → Trip plans makes a copy now or puts one back.
The `clip2trip` server saves a copy of it once a day (when the Claude app starts and after an Update, if the
last copy is over a day old) as one file in `data/backups`, keeping the newest 30 (~0.1 MB each with a few
hundred pins: everything except the video frames, which are downloaded again when needed). `npm run reels -- backup` makes one now and lists them; `-- status` shows the last one.
To go back to one: quit the Claude app (tray icon), then `npm run reels -- restore <file name>`. The database
as it was is kept next to it as `data/pglite.before-restore-<time>`; delete that folder once all looks right.

`npm run reels -- report` shows how well the model read your reels: per prompt version and model, how many were
placed and how many of those you corrected by hand afterwards (moved, renamed or deleted a pin), with the calls,
seconds and tokens per reel. `-- report --key` prints the corrected reels as JSON, an answer key for testing a new
prompt or model. Reels read before 2026-12-20 have no trace and are not counted.

If the repo is in a synced folder (OneDrive, Dropbox), the backup files sync fine, but the live database
folder is better kept outside it: set `CLIP2TRIP_DB` (and optionally `CLIP2TRIP_BACKUPS`) in `.env` to a local path,
quit the app, and move `data/pglite` there.

## Planning a trip: the Plan tab in the map

Pick the trip in the map's first chip row, then **🗓 Plan** (second row) or **Open the plan** in the trip panel.

Trips and plans live in the map page's own storage on claude.ai, not in `data/pglite`: the tab is the same, live, on
every device, also a phone with the computer off. The computer copies the pins into that storage after each load
and pin change, so a phone shows the map too (pins change only at the computer; Settings → Show map on phone switches this off). While the map is open at the computer it also copies
the base map around the pins (towns and main roads, no small streets), so keep it open a few minutes the first time. The owner and
anyone invited as an Editor change trips and plans; everyone else you share the map with sees them, pins included
([who can do what](publish-artifact.md)). Claude's work runs on the viewer's
Claude plan through the map; the computer only times the travel.

Travel times come from free open services, no key needed: OSRM for driving, taxi, walking and cycling (cached in
the database), Transitous for public transport (real timetables where a country publishes them; NZ long-distance
coaches and the Cook Strait ferries are missing, so Claude estimates those), and a distance estimate for flights.
Away from the computer every travel time is an estimate ("~"); the computer times the driving ones the next time the
map opens there.

- **Days**: one row per day of the trip; locked days are marked, unplanned ones are dashed, a fork (two ways to
  spend the day, decided on the day itself, e.g. by the weather) has an A/B switch.
- **Day card**: the schedule with the travel legs between the activities (a "~" time is estimated), a driving bar
  against your limit, a busy bar against your pace, warnings, tips. Places from reels open their pin
  ("📍 Saved place"); places Claude added show as dashed diamonds on the map.
- **Google Maps**: **Open day in Google Maps** under a day's schedule opens its stops in order, ready to navigate; a place's card
  and its ⋯ menu open that one place. A link has one travel mode and few stops (fewer on a phone), so some days give a short
  list of links, one for each bus or train ride. Flights and ferries are in that list without a link. Every stop has its name and its spot (a saved
  café, hotel or activity whose spot is only an estimate is looked up by name); the way
  between a town's middle and a place in that town is left out unless you planned it, since the map doesn't know your hotel. Google sees the places only when you open a link.
- **Dates and places**: a new trip first asks for its first and last day, where it starts and ends (a saved place, or
  at the computer any town) and how you get around; change them later with **✎ Dates and places**.
- **Route**: the stops in order with the travel between them, nights used against nights available. The trip's
  planner can change it here: − / + nights per stop, ▲▼ to reorder, ✕ to remove, **Add** a stop (one of your saved
  places; at the computer also any town). Changes stay on screen (dashed) until **Save route**. Warnings say what
  doesn't fit: nights not placed or too many, drives over your limits, a planned day losing its stop, a must-see far
  from every stop. **✨ Plan route** (or **✨ Rework**) asks Claude for the order and nights from your saved places,
  with at most two alternatives and their trade-off; pick one, **Use this route**, adjust, save. Travel times marked
  "~" are estimates; at the computer the driving ones are timed on save (or the next time the map opens there). A
  leg with a "getting there" note (ferry, train, flight) shows that note instead.
- **Bookings**: what to book ahead, with costs per person against your budget (a fork counts its dearer option).

**Planning a day with Claude**: open a day (unplanned days too) and press **✨ Draft** (or **✨ Redo** on a planned
draft day), optionally with a wish ("hot pools in the afternoon"). Claude looks up the day (where it starts, where you
sleep, your pace and limits, the days around it) and your saved places nearby, and drafts a timed day. It shows as a
dashed schedule in the panel and as a line on the map; nothing is saved yet. Warnings say what doesn't fit (pace,
driving, a place marked skip or already on another day). Tweak it with the chips (Lighter, Fuller, Start later, Less
driving, Rain plan) or ask for a change in your own words; Claude reworks its own draft. **Accept** saves it as a
draft day, **Accept and lock** also locks it. At the computer Claude can ask the Clip2Trip server for real driving
times; elsewhere it estimates them (shown with "~") and the computer checks them the next time the map opens there.
Each draft uses your Claude plan (a few messages, about 20-40 seconds).

Small edits without Claude: lock or unlock a day, and ▲▼ to swap an activity with its neighbour (they keep their
time slot). Travel legs the planner only estimated get real routed times when the map is open on the computer
(locked days stay as they are and show the difference).

## What people send the bot

On Instagram (Telegram has its own table in [telegram-setup.md](telegram-setup.md)):

| They send | What happens |
|---|---|
| A reel (Share → the bot) | Video frames (1 per second), caption, optional voiceover transcript (`GROQ_API_KEY`) |
| A text message within 3 min of a reel | Becomes that reel's note (either order) |
| A post or carousel (Share → the bot) | Instagram does not give the app shared posts. Within 15 minutes (while the Claude app is open) the bot replies: *"I can't open shared posts … tap Share → Copy link, then paste the link here"* (only within 24 h of their message) |
| A pasted reel/post link (with or without text) | Same as a shared reel; a carousel gives one frame per photo plus frames of its videos |
| A TikTok (in TikTok: Share → Copy link, then paste it in the chat with the bot) | Same as a reel: frames, caption, pins; the card says "Open video in TikTok". Short links (`vm.tiktok.com`, `tiktok.com/t/…`) work. Photo posts give one frame per slide (up to 20) and the whole caption. TikTok has no DM API the app can use, see [tiktok-research.md](tiktok-research.md) |

If yt-dlp cannot read a link (private account, removed post), the app falls back to the public
embed page's video, then to the cover image and caption.

## Adding another channel

A channel is one module in `lib/local/channels/` that implements `ChannelDef` and `Channel` from `channel.ts`: fetch new
messages (who sent it, when, which links and words), send a reply, and say which sender ids are its own. Add it to
`CHANNELS` in `index.ts`. The rules that are the same everywhere (people, join requests, notes, dedupe, asking for a
link, "Pinned N places") live in `runChannel` and need no changes. Sender ids start with the channel's name
(`telegram:123`); only Instagram's are plain numbers.
