# Publishing the map (Claude artifact)

Only with Claude as the AI model; with any other, `npm start` shows the map and there is nothing to publish.

The map is one self-contained page that you publish once on your own claude.ai account. It reads and writes your data through the
`clip2trip` server on your computer, so new reels and pins need the **Claude desktop app** there.

1. Run `npm run setup`. Its last step writes the page to `dist/map/index.html` and puts a ready prompt on your clipboard.
2. In the Claude desktop app, open **Code**, start a new session and choose the Clip2Trip folder. (A normal chat can't publish a file from
   your disk.) Paste the prompt and send it. Claude looks through the page first, which is long, so this can take a while and uses some
   of your plan.
3. Claude answers with a link. Paste it into setup, then open the map in the desktop app under **Artifacts** and press **Update**.

What the page may use is in [artifact/capabilities.json](../artifact/capabilities.json), and Claude declares exactly that:

- `sample` with images: Claude reads the reels. Without `images` it gets only the text and misses every place that is only shown on screen.
  It runs only when you press a button in the map, and it is billed to the viewer's Claude plan.
- `mcp`: the tools of the server `host:clip2trip`.
- `db` and `user`: trips and plans, and the copy of the places for your phone, live in the page's own storage. The rules let Editors
  change trips and nothing else.

The desktop app asks you to confirm each call to a tool that can write (`save_changes`, `pull`). Reads
(`load_map`, `reel_frames`, `geocode`, `travel_time`, `route_line`, `suggest_places`, `map_files`, `server_info`) run without asking.
`save_changes` takes only fixed kinds of change (place a reel, move/edit/delete a pin, …); the map sends no SQL.
If the map says "Your Clip2Trip server is older than this map", update the Clip2Trip folder and restart the Claude app.

**Who can see what.** The artifact is private until you share its link. Whoever can open it, then also sees the copy in
its storage: your trips, and unless you switch off Settings → **Show map on phone**, all places with their captions, notes
and reel links, and the first names of everyone on the map. Tell the friends who join, and invite them by email instead of making the page public.

**Planning together.** The share menu's level decides what someone can do:

| Level | Trips and plans | Pins and new reels |
|---|---|---|
| Viewer | looks | looks |
| Editor | makes, changes and deletes them | looks |
| You | everything | everything, at your computer |

Editor also lets someone publish a new version of the page itself, so give it only to people you trust. The levels hold for
the whole page: there is no way to share one trip and hide another. AI drafts run on the Claude plan of whoever presses
the button, and travel times stay estimates until you open that trip at your computer.

**A new version of the map** (after an update of Clip2Trip, or your own change in `artifact/src`, after `npm run build-page`): ask Claude, in a session in the same way, to
"run `npm run prepare-map` and publish the map to my link" and give it the link, so it stays the same. That command

- writes the page to `dist/map/index.html`: `map.html` without comments and spare spaces, about 30% smaller;
- says which version is live and its SHA-256. The artifact's `list_files` gives the live one, so nobody has to read the live page to
  see that it was not changed meanwhile;
- says whether the capabilities changed, and which `git diff` shows what is new.

After publishing, `npm run prepare-map published <version id>` remembers it in `data/map-published.json`. Publish in the session that
made the change: a new one has to read the page again. To click through that smaller page first, run the browser tests with
`E2E_PUBLISHED=1`.

