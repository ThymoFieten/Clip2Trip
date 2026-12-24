/** Calls to the server on the computer: reading, saving, and whether it is there. */
import { SERVER } from "../base/constants.js";
import { sleep } from "../base/browser.js";
import { clip, str } from "../base/values.js";
import { state } from "../base/state.js";
import { normBots } from "../base/rows.js";
import { noteProblem, API, mcpCopy } from "./problems.js";
import { loadData } from "./load.js";
import { outboxTake, outboxSent, outboxReturn } from "./outbox.js";
import { clickGated } from "../reels/process.js";
import { queuePinCopy } from "../phone/pin-copy.js";
import { toast } from "../screens/toast.js";
import { toolValue } from "../screens/update.js";
import { decideMode } from "../boot.js";

// The server's tools for the map's data (lib/local/map-api.ts): load_map and reel_frames are read-only (the app runs
// them without asking); save_changes takes a list of fixed kinds of change, never SQL. A server without these tools
// is older than this page (it had execute_sql/query): say so instead of a bare error.
const isOldServer = (e) => !!e && e.code === "tool_error" && /load_map|reel_frames|save_changes/.test(String(e.message || "")) && /not ?found|unknown/i.test(String(e.message || ""));
export async function call(tool, args, read = false, signal) {
  const opts = { cache: false };
  if (read && signal) opts.signal = signal; // never pass a signal on writes (outcome would be unknown)
  let tries = 0;
  for (;;) {
    try {
      const v = toolValue(await state.mcp.callTool(SERVER, tool, args, opts));
      if (v == null || typeof v !== "object") throw { code: "tool_error", message: "Unreadable answer from " + tool };
      return v;
    } catch (e) {
      if (read && tries === 0 && e && e.retryable === true) { // one retry, reads only
        tries++; await sleep(Math.min(e.retryAfterMs || 0, 15000) + 600 + Math.random() * 900); continue;
      }
      if (isOldServer(e)) { const o = { code: "old_server", message: e.message }; noteProblem(tool, o); throw o; }
      if (!read && e && e.code === "cancelled") { // never our own Stop: writes get no signal
        // The desktop app runs a tool that changes data only right after a click in the page (2026-12-20); a write
        // that comes later, after reading or a download, is refused. Read results then wait in the outbox.
        const o = clickGated(e) ? { code: "needs_click", message: clip(String(e.message || ""), 200) }
          : { code: "save_cancelled", message: "The Claude app cancelled " + tool + (e.message ? ": " + clip(String(e.message), 200) : "") };
        if (o.code !== "needs_click") noteProblem(tool, o);
        throw o;
      }
      if (!noHostEver(e)) noteProblem(tool, e); // a phone has no computer: not a problem to report
      throw e;
    }
  }
}
// Writes go through here: a list of changes, saved in one transaction (all or nothing). In sample-data mode nothing
// leaves the page. Answers { pins: the place_reel pin ids that exist now, claimed: the claim_reels ids this page holds }.
const saveLog = (window.__clip2tripSaves = []);
export let lastWriteAt = 0; // when write() last called save_changes (the outbox listener waits for a control's own write)
export async function write(changes, opts = {}) {
  saveLog.push(changes);
  if (state.mode === "mock") {
    await sleep(120);
    return { pins: changes.flatMap((c) => (c.type === "place_reel" ? c.pins.map((p) => p.id) : [])), claimed: changes.flatMap((c) => (c.type === "claim_reels" ? c.reel_ids : [])) };
  }
  if (state.mode !== "sql") throw { code: state.mode === "cloud" ? "needs_computer" : "server_not_connected", message: "not connected" };
  // Results waiting in the outbox go along in the same transaction: a write that runs is one made in a click.
  const box = opts.box === false ? [] : outboxTake();
  lastWriteAt = Date.now();
  let r;
  try { r = await call("save_changes", { changes: box.map((x) => x.change).concat(changes) }, false); outboxSent(box); }
  catch (e) {
    outboxReturn(box);
    if (!box.length || (e && e.code === "needs_click")) throw e;
    r = await call("save_changes", { changes }, false); // a waiting result must never make the person's own change fail
  }
  queuePinCopy(); // phones see pins through the copy in storage
  const ids = (v) => (Array.isArray(v) ? v.map(str) : []);
  return { pins: ids(r.pins), claimed: ids(r.claimed) };
}
// Everything the map needs in one call (one reply of ~330 KB for ~300 pins).
export async function loadRows() {
  const j = await call("load_map", {}, true);
  if (!Array.isArray(j.reels) || !Array.isArray(j.pins)) throw { code: "tool_error", message: "Unexpected answer from load_map" };
  return { reels: j.reels, pins: j.pins, meta: { users: j.users || [] }, reqs: j.requests || [], bots: normBots(j.bots), botReady: typeof j.bot_ready === "boolean" ? j.bot_ready : null, api: Number(j.api) || 1, plans: Array.isArray(j.plans) ? j.plans : [] };
}
// Page and server are updated apart from each other: say once when they don't fit, and leave out what the server can't do.
export function checkApi(api) {
  const first = state.api !== api; state.api = api;
  if (!first || api === API) return;
  const m = apiText(); noteProblem("version", { message: m }); toast(m);
}
export const apiText = () => (state.api < API
  ? "The Clip2Trip app on your computer is older than this map, so some things are off. Install the new clip2trip extension (or pull the repo), then quit and reopen the Claude app."
  : "This map is older than the Clip2Trip app on your computer. Reload it; if this stays, publish the new map.");
// No computer behind this view. On a phone the page still gets the tools (they are declared), but every call is refused;
// right after the desktop app starts its local servers get the same error code for ~30 s, so only the message tells them apart.
export const noHost = (e) => !!e && ["server_not_connected", "not_granted", "capability_disabled", "capability_removed"].includes(e.code);
export const noHostEver = (e) => noHost(e) && (e.code !== "server_not_connected" || /on this surface|no local tools/i.test(String(e.message || "")));
let hostTries = 0;
// While the copy is on screen: ask the server again by itself a few times, and go over to it once it answers.
export function awaitHost() {
  if (state.host !== "late") return;
  if (hostTries >= 4) { if (state.realDb) toast(mcpCopy({ code: "server_not_connected" }) + (state.pins.length ? " Showing the saved copy." : "")); return; }
  if (!hostTries && state.realDb) toast("Your computer's Clip2Trip server isn't connected yet. Showing the saved copy until it is.");
  setTimeout(tryHost, 4000 * ++hostTries);
}
export async function tryHost() {
  if (state.host !== "late") return;
  try { await state.mcp.callTool(SERVER, "server_info", {}, { cache: false }); }
  catch (e) { if (noHost(e)) { awaitHost(); return; } } // any other error: something answered
  state.host = null; decideMode(); await loadData();
}
