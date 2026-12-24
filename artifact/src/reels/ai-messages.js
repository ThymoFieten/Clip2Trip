/** The AI model's name in texts, and what to say when it fails. */
import { state } from "../base/state.js";

// ---------- Claude (sample) ----------
export function sampleCopy(code) {
  switch (code) {
    case "cancelled": return "Stopped. The current reel went back to the queue.";
    case "rate_limited": return `${aiName()} usage limit reached for now. The current reel went back to the queue; try again later.`;
    case "not_granted": return `${aiName()} access was declined for this page, so processing is off in this view.`;
    case "sampling_disabled": case "not_declared": case "capability_disabled": case "capability_removed": return `${aiName()} is not available in this view.`;
    case "session_expired": return "Your claude.ai session expired. Sign in again, then retry.";
    // Standalone (npm start, artifact/runtime/standalone.js): the model set up in .env.
    case "no_key": return aiProblem() || "The AI model needs a key first (LLM_API_KEY in .env).";
    case "plan_unavailable": return "This ChatGPT account may not use its plan in other apps (or not from this country). Choose another account or AI model with npm run setup.";
    case "quota_exhausted": if (onChatgptPlan()) return `Your ChatGPT plan's limit is reached, or the limit you set for Clip2Trip. The reels stay in the queue; a look at chatgpt.com/settings/usage shows which one.`;
      return `${aiName()}'s quota is used up. The reels stay in the queue; a daily quota comes back ` + (state.sample && state.sample.provider && state.sample.provider.id === "gemini" ? "at midnight Pacific time (9:00 in Amsterdam)." : "once a day.");
    case "provider_auth": if (onChatgptPlan()) return "ChatGPT did not accept the sign-in. Run npm run chatgpt-login, then restart the map.";
      return `${aiName()} refused the key (LLM_API_KEY in .env). A new key can take a minute to start working. Still refused? Enter it again and restart the map.`;
    case "provider_config": return "The AI model no longer exists, or its name or address is wrong. Run npm run setup ai to choose another one, then restart the map. With Ollama, the model may still have to be downloaded.";
    case "request_too_large": return `This is more than ${aiName()} accepts in one request. A bigger plan or another model can take it.`;
    case "timeout": return "The AI model took too long (LLM_TIMEOUT_S in .env). The current reel went back to the queue.";
    default: return `${aiName()} could not answer (` + (code || "error") + ").";
  }
}
export const STOP_CODES = new Set(["rate_limited", "cancelled", "not_granted", "sampling_disabled", "not_declared", "capability_disabled", "capability_removed", "session_expired", "queue_overflow", "quota_exhausted", "no_key", "plan_unavailable", "provider_auth", "provider_config", "timeout"]);
// The model's name when it is not Claude in claude.ai (standalone runtime), for Settings and the report.
export const aiLabel = () => (state.sample && state.sample.provider && state.sample.provider.label) || "Claude";
// The same inside a sentence ("Gemini wasn't sure about this spot"): every text that names the model uses this.
export const aiName = () => (state.sample && state.sample.provider && state.sample.provider.name) || "Claude";
// Standalone without a key yet: what to do first (the server's words); null when reels can be read.
export const aiProblem = () => (state.sample && state.sample.provider && state.sample.provider.problem) || null;
// The viewer's own ChatGPT plan (npm run chatgpt-login): a sign-in instead of a key, a plan limit instead of a quota.
export const onChatgptPlan = () => !!(state.sample && state.sample.provider && state.sample.provider.id === "chatgpt");
export const HIDE_CODES = new Set(["not_granted", "sampling_disabled", "not_declared", "capability_disabled", "capability_removed"]);

