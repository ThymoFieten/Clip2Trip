/** Short messages, busy buttons, and the progress of Process. */
import { $ } from "../base/browser.js";
import { h } from "../base/elements.js";
import { state, senderName } from "../base/state.js";
import { noteProblem, mcpCopy } from "../store/problems.js";
import { jobText } from "../reels/process.js";
import { renderPins } from "../map/view.js";
import { renderTop } from "./top-bar.js";
import { UNDO_MS } from "../plan/undo-by-hand.js";
import { renderRoute } from "../plan/on-map.js";
import { renderPlan } from "../plan-screens/overview.js";
import { listen } from "../base/tell.js";

// ---------- Misc UI ----------
let toastTimer;
export function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.classList.remove("has-act"); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, Math.min(20000, Math.max(5000, msg.length * 60))); // long texts need reading time
}
listen("toast", toast);
// A save that can be taken back: the toast carries "Undo" for UNDO_MS. run = the undo (refuses when the plan changed since).
export function undoToast(msg, run) {
  const t = $("toast");
  const act = h("button", { class: "toast-act", type: "button", onclick: () => {
    t.hidden = true; clearTimeout(toastTimer);
    busy(null, async () => { await run(); toast("Undone."); if (state.panel === "plan") renderPlan(); renderRoute(); renderPins(); });
  } }, "Undo");
  t.replaceChildren(h("span", { text: msg }), act); t.classList.add("has-act"); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, UNDO_MS);
}
export async function busy(btn, fn) {
  if (btn) btn.disabled = true;
  try { await fn(); }
  catch (e) { noteProblem("save", e); toast(e && (e.code === "no_id" || e.code === "plain") ? e.message : (e && e.code === "server_unavailable" ? "The save may or may not have gone through. Reload to check. " : "Couldn't save. ") + mcpCopy(e)); }
  finally { if (btn && btn.isConnected) btn.disabled = false; }
}
export function renderJob() {
  const job = state.job; if (!job || state.panel !== "inbox") { renderTop(); return; }
  const s = $("jobStream"); if (s) s.textContent = jobText(job).slice(-400) || "Thinking…";
  const p = $("jobProg"); if (p) p.textContent = `${Math.min(job.done + 1, job.total)}/${job.total}`;
  const w = $("jobWho"); if (w && job.current) w.textContent = `Reading ${job.current.kind === "ig_post" ? "post" : "reel"} from ${senderName(job.current)}…`;
  const b = $("jobBar"); if (b) b.style.width = Math.round((job.done / job.total) * 100) + "%";
  renderTop();
}
listen("job", renderJob);

