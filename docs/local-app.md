# Using Clip2Trip

Not installed yet? Start with [Getting started](../README.md#getting-started).

- [Using the app](#using-the-app): new reels, friends, planning a trip
- [Backups](#backups)
- [Advanced](#advanced): commands, settings, where things are kept

**"While the app runs"** below means: while the **Claude desktop app** is open (if Claude is your AI model), or while **`npm start`**
runs in a window (with any other model).

## Using the app

### New reels

1. Send your bot a reel, or let a friend do it.
2. Open the map: in the Claude desktop app under **Artifacts**, or at the address `npm start` prints.
3. Press **Update**. The map fetches the new messages, your AI model reads each reel, and the places appear on the map.

While the app runs, it also looks for new messages every 15 minutes, so the bot can answer people in time. The reels themselves
are read when you press Update.

**Why some reels wait.** The model has to show where it read a place's name: in the caption, the 📍 tag, the note, the voiceover or the
text on screen. The map looks for those words in the reel's text, and for the name on OpenStreetMap. (Words on
screen it can't look up. Those pins are dashed and say **check the name**: open one and press **Looks right**, or **Move pin**.) Only when both work out does the place get a normal pin.
Everything else waits in the inbox under **Need a spot**, with the reason. For each one you can:

- press **Looks right** if the guess is good;
- press **Place on map** and tap the right spot;
- open **More** and tell the model where it is, in your own words;
- press **Skip** if it isn't a place.

**Process** in the inbox reads reels that are still waiting, for example after your model reached its limit.

**Something wrong?** Settings → **Troubleshooting** shows recent problems. **Copy report** copies them, without keys or tokens, for a bug report.

**Fixing a pin.** Click it, then **Edit** (name, category, time needed), **Move** or **Delete pin**.

### What people can send

This is for Instagram. For Telegram, see [its own table](telegram-setup.md#what-to-send).

| They send | What happens |
|---|---|
| A reel (Share → the bot) | the model gets still frames, the caption and, if you turned that on, the [voiceover](#voiceover) |
| A text within 3 minutes of a reel | becomes that reel's note, whichever came first |
| A post or carousel (Share → the bot) | Instagram doesn't let apps read these. The bot asks for the link instead (only within 24 hours of the message) |
| A link to a reel or post | the same as a shared reel; a carousel gives its photos |
| A link to a TikTok or YouTube Short | the same as a reel. In TikTok: **Share → Copy link**, then paste it in the chat with the bot |

- **There is no TikTok bot.** Messages sent inside TikTok can't be read, so send a TikTok to your Instagram or Telegram bot instead. TikTok does
  have an API for messages, but only for business accounts and approved apps, and not for accounts registered in the EEA, the UK or
  Switzerland ([respond.io's overview](https://respond.io/help/tiktok/tiktok-overview), checked December 2026). Clip2Trip doesn't use it.
- **TikTok photo posts** work too: up to 20 slides and the caption. If TikTok changes its page, only the cover may come through.
- **Reels with licensed music** are read from their frames and caption only.
- **Private or removed videos** can't be opened. When a video can't be downloaded, the map falls back to the cover picture and the caption.

### Letting friends in

1. Press **Invite someone**, in the inbox or in Settings, and send them the message it copies.
2. They send the bot something. The bot asks their name (on Instagram only within 24 hours of their message).
3. They show up in your inbox under **Want to join**. Press **Accept**, and what they already sent comes in too.

There is room for 10 people. **Ignore** keeps someone out; **Show ignored people** and **Bring back** undo that.

The invite lets someone *send* reels. To let them *see* the map, share it as well ([who can do what](publish-artifact.md)).

**Instagram and Telegram for one person.** If someone on the map also writes on the other channel, they appear under **Want to join**
again. Choose **Same person as …** and both accounts fill one list. This can't be undone in the map, so check the username first.

### Planning a trip

Your saved places become a trip in five steps. You can do each of them by hand, or ask your AI model and change what it suggests.
What it suggests is saved only when you say so; **Build days** is the exception, and you can change those days afterwards.

**1. Make the trip.** Open the menu at the top left that says whose places you see, and choose **New trip**. Give it a name, a country and the
people who go. The trip shows the places of all of them, and new ones join by themselves. With the trip picked, two buttons appear:
**Plan**, and **Trip** for the details.

**2. Say when, and how you travel.** In **Trip**, fill in the dates, the start and the end, and how you get around. Then your pace, how much
driving a day is fine, sleep, budget and what to skip. Under **Every day**, write what the model should always know: "we travel with a
toddler". Changes save by themselves.

**3. Choose the places.** In **Plan → Places** you go through your places one area at a time: **Must**, **Nice** or **Skip**. **Suggest** asks the
model for its picks, with a reason for each. **Use them** takes them over; you can change any of them.

**4. Plan the route.** Press **Plan route** (later **Edit route**) under **Itinerary**.

- By hand: type a stop and press **Add**. **−** and **+** set the nights; drag a stop to move it, or use its **⋯** menu.
- With the model: type a wish if you have one and press **Plan route** (later **Rework**). It may give a few options.
  **Use this route** saves the one you pick.

**5. Fill the days.** **Build days** plans all open days, one after the other, and saves each one. Or open a single day:

- **Draft** plans that day. You can add a wish first, such as "hot pools in the afternoon". It shows as a draft: type what you
  want different and press **Ask**, press **Try again** for a new one, or **Accept** to save it.
- **Redo** changes a day that is already planned.
- **Add something** puts in a place or anything else yourself, with a time and a length.
- Drag an activity to move it. Its **⋯** menu has the rest, such as **Take out of the day**.

Other things to know:

- **Warnings** say what doesn't fit: too much driving, too full, two things at once.
- **Re-check** on a day means the route changed after you planned it. Keep the day as it is, or let the model redo it.
- **Bookings** lists what to book ahead and what it costs per person. Tick what is done.
- **Open day in Google Maps** opens the day's stops in order. Google Maps takes only a few stops at a time and one way of
  travelling, so some days get several links. Google sees those places only when you open a link.
- **"~"** before a travel time means it is an estimate. The map gets real driving times when it is open on your computer.
- **Trains, buses and ferries** get their times from timetables that are free to use, and say **by the timetable**. **Usual timetable** means that the one
  for your date isn't out yet. Not every country has them, and flights never do: those stay an estimate, so check them before you count on them.
- **Closing days** come from the opening hours on OpenStreetMap. Not every place has them, and holidays are often missing.

**Together.** With Claude, everyone you share the map with sees the plan, also when your computer is off. Someone you invite as **Editor**
can change it ([who can do what](publish-artifact.md)). With another model the plan is on your computer, and on
[your own phone](ai-providers.md#the-map-on-your-phone).

## Backups

**People, reels and pins** are saved to a file once a day while the app runs, in `data/backups`. The newest 30 are kept. The still
frames are left out; they are downloaded again when needed.

```
npm run reels backup
```

makes one now and lists the ones you have. To go back to one:

1. Quit the Claude app fully (tray icon → Quit), or stop `npm start` with Ctrl+C.
2. Run `npm run reels restore <file name>`.
3. Start the app again and look around. The data from before is kept next to it, as `data/pglite.before-restore-<time>`. Delete that folder
   when all is well.

**Trips and their plans** are copied to your computer at each Update: one copy a day, the newest 5 of each trip. In the map,
Settings → **Trip plans** has **Copy now** and **Put a copy back**.

These files are on this computer only. For a second copy, put `data/backups` on another drive now and then.

## Advanced

### Voiceover

The model can also read what is *said* in a reel. That needs a key from [Groq](https://console.groq.com), which turns speech into text
and has a free tier. Put it in `.env` as `GROQ_API_KEY`. The sound of each new reel then goes to Groq.

### Commands

| Command | What it does |
|---|---|
| `npm run setup` | the guided setup. It skips what is done, so run it again any time |
| `npm run setup check` | looks at every step and lists what is missing; changes nothing |
| `npm run setup ai` | choose another AI model |
| `npm run setup channels` | choose Instagram, Telegram or both again |
| `npm start` | the map in your browser (any model except a Claude plan) |
| `npm run try` | a separate map with sample reels, to [try a model](ai-providers.md#trying-a-model) |
| `npm run test-model` | [test](ai-providers.md#testing-it) how well your model reads reels and plans trips |
| `npm run reels status` | what is stored, and the last backup |
| `npm run reels users` | who is on the map and who wants to join |
| `npm run reels add-user <Name> <instagram username>` | add someone before they write |
| `npm run reels fetch` | fetch new messages without the map; add `no-replies` and the bot answers nobody |
| `npm run reels backup`, `restore <file>` | see [Backups](#backups) |
| `npm run reels report` | how often you had to correct your model's pins; add `key` for the corrected reels as JSON |

The `reels` commands work while the Claude app is open, except `restore`.

### Settings in `.env`

Setup writes the file `.env` in the Clip2Trip folder. It holds your keys and tokens, so never share it. The settings are explained in
[.env.example](../.env.example), and the ones for the AI model in [ai-providers.md](ai-providers.md#settings-in-env). Two you may want:

- `CLIP2TRIP_OWNER_NAME=Robin` lets the bot introduce itself as "Robin's travel bot".
- `CLIP2TRIP_MAP_URL` is the link of your published map. Setup fills it in.

### Where things are kept

- **Your data** is in `data/pglite`, a small database in a folder. With Claude, trips and plans are in the map's own storage on
  claude.ai. With another model they are in the same database.
- **yt-dlp**, the program that downloads the videos, is in the app folder: `%LOCALAPPDATA%\Clip2Trip` on Windows, `~/Library/Application
  Support/Clip2Trip` on a Mac, `~/.local/share/clip2trip` on Linux. Setup checks the download, and it updates itself every week. If you
  already have yt-dlp, that one is used.
- **The Claude app** gets one entry, `clip2trip`, in its settings file `claude_desktop_config.json`. The old version is kept as `.bak`.
  Claude starts Clip2Trip from the folder where you ran setup, so don't move that folder afterwards without running setup again.
- **Start with Windows** (for `npm start`): setup can put `Clip2Trip.cmd` in your Startup folder. Delete that file to stop it.

**OneDrive, Dropbox and iCloud** can damage a database that is in use. A new install in such a folder keeps its data in the app
folder instead. If you already have data there, `npm run setup` shows how to move it.

### Clip2Trip as a Claude desktop extension

This replaces the entry in Claude's settings file. Most people don't need it.

1. Run `npm run build-mcpb`. It makes `dist/clip2trip.mcpb`, for this computer only.
2. Remove the `clip2trip` entry from `claude_desktop_config.json`. Otherwise Claude runs it twice.
3. In the Claude app: Settings → Extensions → Advanced settings → Install Extension. Pick the file, then your Clip2Trip folder.
4. Quit Claude fully and open the map again.

If the map says the server isn't connected, uninstall the extension and run `npm run setup`.
