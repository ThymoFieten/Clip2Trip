# Publishing the map (Claude artifact)

The map is `artifact/map.html`: one self-contained page that you publish once as a Claude artifact. It reads
and writes your data through the local `clip2trip` server, so it works only in the **Claude desktop app**, on a
computer where `npm run setup` has registered that server (see [local-app.md](local-app.md)).

1. In the Claude desktop app, open a chat and attach `artifact/map.html`.
2. Ask Claude to publish it as an artifact with these capabilities:
   - `sample` with images, declared as `{images: true}`: Claude reads the reels. Without `images` it gets only the text and
     misses every place that is only shown on screen. It runs only when you press a button in the map, and it is billed
     to the viewer's Claude plan.
   - `mcp`, server `host:clip2trip`, tools `load_map`, `reel_frames`, `save_changes`, `pull`, `geocode`, `travel_time`, `route_line`, `suggest_places`, `map_files` and `server_info`.
   - `db` (reading: anyone who can view; writing: only you) and `user`: trips and plans, and the copy of the places for
     your phone, live in the page's own storage.
3. Open the artifact link in the desktop app and press **Update**.

The desktop app asks you to confirm each call to a tool that can write (`save_changes`, `pull`). Reads
(`load_map`, `reel_frames`, `geocode`, `travel_time`, `route_line`, `suggest_places`, `map_files`, `server_info`) run without asking.
`save_changes` takes only fixed kinds of change (place a reel, move/edit/delete a pin, …); the map sends no SQL.
The map needs a server from 2026-12-14 or later: an older one gets "Your Clip2Trip server is older than this map".

**Who can see what.** The artifact is private until you share its link. Whoever can open it, then also sees the copy in
its storage: your trips, and unless you switch off Settings → **Show map on phone**, all places with their captions, notes
and reel links, and the first names of everyone on the map. Tell the friends who join, and share the link with them only.

After you change `map.html`, publish it again as a new version of the same artifact, so the link stays the same.

