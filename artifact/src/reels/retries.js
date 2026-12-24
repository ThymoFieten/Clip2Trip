/** Waiting and trying again after a short failure. */
import { sleep } from "../base/browser.js";
import { aiName } from "./ai-messages.js";
import { askClaude } from "./read.js";
import { rateLimited } from "../map/pieces.js";
import { renderJob } from "../screens/toast.js";

// A short hiccup must not end a run: wait and try again a few times.
const RATE_WAITS = [20000, 60000];
export const RETRY_CODES = new Set(["upstream_error", "invalid_json", "empty_completion", "frames_failed"]);
export async function askPatiently(reel, frames, job, tier, extra) {
  for (let i = 0; ; i++) {
    try { return await askClaude(reel, frames, job, tier, extra); }
    catch (e) {
      if (!e || e.code !== "rate_limited" || e.waited || e.reason === "usage_limit" || i >= RATE_WAITS.length || job.cancelled) throw e;
      job.text = `${aiName()} is busy. Trying again in ${RATE_WAITS[i] / 1000} s…`; renderJob();
      for (let t = 0; t < RATE_WAITS[i] && !job.cancelled; t += 500) await sleep(500);
      if (job.cancelled) throw e;
      job.text = "";
    }
  }
}
// Only for calls that are safe to repeat (they replace what they wrote before).
// Every tool call waits and tries again when the app says "rate limit" (the street map's pieces use the same limit;
// map_files has its own queue for that).
export function patientMcp(m) {
  if (!m || typeof m.callTool !== "function") return m || null;
  const patient = async (server, tool, args, opts) => {
    for (let i = 0; ; i++) {
      try { return await m.callTool(server, tool, args, opts); }
      catch (e) { if (tool === "map_files" || i >= 3 || !rateLimited(e)) throw e; await sleep(1000 * 2 ** i); }
    }
  };
  // A new object, not a Proxy: the app's capability object is frozen, and a Proxy may not change a frozen property.
  const w = { callTool: patient };
  for (const k of Object.keys(m)) if (k !== "callTool") w[k] = typeof m[k] === "function" ? m[k].bind(m) : m[k];
  return w;
}
export async function retryCall(fn) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (i >= 2 || !(e && (e.retryable === true || e.code === "server_unavailable"))) throw e;
      await sleep(1500 * (i + 1));
    }
  }
}
