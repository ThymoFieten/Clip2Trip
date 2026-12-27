/** Where the data comes from: the server on this computer, the copy in storage, or the sample data (docs/development.md, "Four modes"). */
import { LS_MOCK, MOCK } from "../base/constants.js";
import { lsGet } from "../base/browser.js";
import { state } from "../base/state.js";
import { applyBaseStyle } from "../map/styles.js";
import { tell } from "../base/tell.js";

export function decideMode() {
  const pref = lsGet(LS_MOCK); // "1" = force sample data, "0" = off, null = default
  if (MOCK && pref === "1") state.mode = "mock";
  else if (state.mcp && (!state.host || state.host === "up" || (state.host === "late" && !state.realDb))) state.mode = "sql";
  else if (MOCK && pref !== "0") state.mode = "mock";
  else if (state.realDb) state.mode = "cloud"; // a phone: pins from the computer's copy, plans in storage
  else state.mode = state.capsResolved ? "none" : "pending";
  applyBaseStyle(); tell("mode");
}
