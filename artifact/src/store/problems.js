/** What went wrong since the page opened, and what to say about it. */
import { lsGet, lsSet } from "../base/browser.js";
import { clip } from "../base/values.js";
import { state } from "../base/state.js";
import { renderSettings } from "../screens/settings.js";

// ---------- Data access ----------
// What went wrong since this page opened (Settings → Map status), newest last; the same problem in a row counts up.
// Copy report puts these together with the server's own log (server_info) for an issue or a chat.
export const API = 3; // the server this page was made for (lib/local/map-api.ts API)
export const PAGE_BUILD = "2026-12-25.1"; // bump when publishing, so a report says which page it came from
// Kept in this browser for a day, so a report made after the page reloaded still has what went wrong in the run.
const LS_PROBLEMS = "clip2trip.problems";
export const problems = (window.__clip2tripProblems = (() => {
  try { return JSON.parse(lsGet(LS_PROBLEMS) || "[]").map((p) => ({ ...p, t: new Date(p.t) })).filter((p) => Date.now() - p.t < 864e5).slice(-50); } catch { return []; }
})());
export function noteProblem(where, e) {
  if (e && typeof e === "object") { if (e.__noted || e.code === "cancelled" || e.name === "AbortError") return; try { e.__noted = true; } catch { /* frozen */ } }
  const code = (e && typeof e === "object" && e.code) || "";
  const msg = clip((e && typeof e === "object" ? e.message || (e.reason && e.reason.message) : e) || String(e), 300);
  const last = problems[problems.length - 1];
  if (last && last.where === where && last.code === code && last.msg === msg) { last.n++; last.t = new Date(); }
  else { problems.push({ t: new Date(), where, code: String(code), msg, n: 1, page: PAGE_BUILD }); if (problems.length > 50) problems.shift(); }
  lsSet(LS_PROBLEMS, JSON.stringify(problems));
  if (state.panel === "settings") renderSettings();
}
addEventListener("error", (ev) => noteProblem("page", ev.error || ev.message));
addEventListener("unhandledrejection", (ev) => noteProblem("page", ev.reason));
export function mcpCopy(e) {
  const code = e && e.code;
  switch (code) {
    case "server_not_connected": return "The Clip2Trip server is not running. Open this page in the Claude desktop app on your computer; if it is open there, check that the clip2trip extension is on, then restart the app. First time? Run npm run setup in the Clip2Trip folder.";
    case "needs_reauth": return "Restart the Claude desktop app so it reconnects to the Clip2Trip server.";
    case "selection_required": return "Choose the clip2trip server for this page (the app asks once), then reload.";
    case "not_in_manifest": case "consent_required": return "Clip2Trip access is turned off for this page. Allow it from the page's permissions, then reload.";
    case "blocked_by_policy": case "approval_required": return "Your organization blocks local tools here.";
    case "not_granted": case "capability_disabled": case "capability_removed": return "Connectors are not available in this view.";
    case "tool_error": return "Clip2Trip answered with an error: " + clip((e && e.message) || "unknown", 240);
    case "server_unavailable": return "The Clip2Trip server did not answer in time. Try again in a moment.";
    case "cancelled": return "Stopped.";
    case "needs_click": return "Saving needs a click in the map: press Save.";
    case "save_cancelled": return "The Claude app cancelled the save before it reached Clip2Trip (was its Allow prompt closed or left unanswered?). Nothing was lost: press Process again and choose Allow, or Always allow.";
    case "old_server": return "Your Clip2Trip server is older than this map. Update it (install the new clip2trip extension, or pull the repo), then quit and reopen the Claude app.";
    case "needs_computer": return "Changing pins needs the computer: open the map in the Claude desktop app there. Trips and plans can be changed here.";
    default: return "Clip2Trip call failed (" + (code || "error") + "): " + clip((e && e.message) || String(e), 200);
  }
}
