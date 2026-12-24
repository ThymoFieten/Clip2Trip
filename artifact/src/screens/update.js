/** Update: fetching new messages through the server. */
import { SERVER } from "../base/constants.js";
import { $, sleep } from "../base/browser.js";
import { clip } from "../base/values.js";
import { state, toProcess } from "../base/state.js";
import { noteProblem, mcpCopy } from "../store/problems.js";
import { lastWriteAt } from "../store/server.js";
import { loadData } from "../store/load.js";
import { outboxTake, outboxReturn, outboxSent, outbox, sendOutbox } from "../store/outbox.js";
import { aiName } from "../reels/ai-messages.js";
import { processNew, clickGated } from "../reels/process.js";
import { renderAll } from "./top-bar.js";
import { changedPlans } from "../plan/copies.js";
import { toast } from "./toast.js";

// ---------- Update: pull new DMs through the local server ----------
// A tool's JSON answer, whatever wrapper the runtime puts around it.
export function toolValue(p, depth = 0) {
  if (p == null || depth > 6) return null;
  if (typeof p === "string") { try { return JSON.parse(p); } catch { return null; } }
  if (Array.isArray(p)) {
    const t = p.find((b) => b && b.type === "text" && typeof b.text === "string");
    return t ? toolValue(t.text, depth + 1) : p;
  }
  if (typeof p === "object") {
    if ("payload" in p) { const v = toolValue(p.payload, depth + 1); if (v != null) return v; }
    if (p.structuredContent) return p.structuredContent;
    if (Array.isArray(p.content)) return toolValue(p.content, depth + 1);
    return p;
  }
  return null;
}
export function renderUpdate() {
  const b = $("updateBtn"); if (!b) return;
  b.hidden = state.mode !== "sql";
  const u = state.updating;
  b.disabled = !!u;
  b.classList.toggle("busy", !!u); b.setAttribute("aria-busy", String(!!u)); // the arrows spin while a pull runs
  const narrow = innerWidth < 820;
  $("updateLbl").textContent = !u ? "Update" : narrow ? (u.left ? `${u.ready}/${u.ready + u.left}` : "…") : u.left ? `Updating… ${u.ready} ready, ${u.left} to go` : u.ready ? `Updating… ${u.ready} ready` : "Updating…";
}
// One button (decision A, 2026-12-13): Update also reads the reels waiting for Claude, starting with the ones already
// there and taking in each round's downloads (processNew waits for them while state.updating is set). Claude still
// only runs on this click, never on page load or a timer.
function autoProcess() { if (state.sample && !state.job && toProcess().length) processNew(); }
export async function runUpdate() {
  if (state.mode !== "sql" || state.updating) return;
  const t = { reels: 0, notes: 0, posts: 0, postReplies: 0, replies: 0, ready: 0, failed: 0, unknown: new Set(), gaps: new Set(), notices: new Set(), tokenWarning: null };
  state.updating = { ready: 0 }; renderUpdate();
  autoProcess();
  try {
    // One pull, in the click: the desktop app runs a tool that changes data only right after one (2026-12-20). It
    // answers within ~40 s and the server goes on downloading; the page then watches with load_map (read-only) until
    // no reel is downloading any more, and the new reels are read as they come in.
    const plans = await Promise.race([changedPlans().catch((e) => (noteProblem("plan copies", e), [])), sleep(1000).then(() => [])]);
    const box = state.api >= 3 ? outboxTake() : [], args = {}; // results read earlier go along (an older server would drop them)
    if (plans.length) args.plans = plans;
    if (box.length) args.results = box.map((x) => x.change);
    let r;
    try { r = toolValue(await state.mcp.callTool(SERVER, "pull", args, { cache: false })) || {}; }
    catch (e) { outboxReturn(box); throw clickGated(e) ? { code: "needs_click", message: String(e.message || "") } : e; }
    if (r.resultsSaved) outboxSent(box); else outboxReturn(box);
    t.reels += r.reels || 0; t.notes += r.notes || 0; t.posts += r.posts || 0; t.postReplies += r.postReplies || 0; t.replies += r.replies || 0;
    t.ready += r.mediaReady || 0; t.failed += r.mediaFailed || 0;
    for (const u of r.unknown || []) t.unknown.add(String(u));
    for (const g of r.gaps || []) t.gaps.add(String(g));
    for (const n of r.notices || []) t.notices.add(clip(String(n), 400));
    if (r.tokenWarning) t.tokenWarning = clip(String(r.tokenWarning), 300);
    state.updating.ready = t.ready; state.updating.left = r.remaining || 0; renderUpdate();
    if (r.remaining > 0) {
      await loadData(); autoProcess();
      const watch = new Set(state.reels.filter((x) => x.status === "processing").map((x) => x.id));
      for (const until = Date.now() + 15 * 60000; Date.now() < until;) {
        await sleep(4000);
        await loadData(); autoProcess();
        const left = state.reels.filter((x) => watch.has(x.id) && x.status === "processing").length;
        state.updating.ready = t.ready + state.reels.filter((x) => watch.has(x.id) && x.status !== "processing" && x.status !== "error").length;
        state.updating.left = left; renderUpdate();
        if (!left) break;
      }
      t.ready = state.updating.ready; t.failed += state.reels.filter((x) => watch.has(x.id) && x.status === "error").length;
    }
    const parts = [];
    if (t.reels) parts.push(`${t.reels} new reel${t.reels === 1 ? "" : "s"}`);
    if (t.notes) parts.push(`${t.notes} note${t.notes === 1 ? "" : "s"}`);
    if (t.posts) {
      const asked = Math.min(t.postReplies, t.posts), left = t.posts - asked;
      parts.push(`${t.posts} shared post${t.posts === 1 ? "" : "s"} (${[asked && `asked for the link${left ? ` for ${asked}` : ""}`, left && `${asked ? `${left} ` : ""}not asked: see the inbox`].filter(Boolean).join(", ")})`);
    }
    if (t.failed) parts.push(`${t.failed} could not be downloaded`);
    let msg = parts.length ? parts.join(", ") + "." : "No new messages.";
    if (t.gaps.size) msg += ` Chats with ${[...t.gaps].map((u) => "@" + u).join(", ")} had more new messages than could be read: older ones may be missing, ask them to send those again.`;
    if (t.unknown.size) msg += ` ${[...t.unknown].map((u) => /^id /.test(u) ? "someone new" : "@" + u).join(", ")} ${t.unknown.size === 1 ? "wants" : "want"} to join: Accept or Ignore in the inbox.`;
    for (const n of t.notices) { msg += " " + n; noteProblem("update", { message: n }); } // also under Map status: a toast is gone in seconds
    if (t.tokenWarning) msg += " " + t.tokenWarning;
    // Reload before clearing state.updating: a running Process stops once its queue is empty and Update is done,
    // so the last round's reels must be in the page by then.
    await loadData(); autoProcess();
    if (state.job) msg += ` ${aiName()} is reading the new reels now (see the inbox).`;
    toast(msg);
  } catch (e) {
    if (e && e.code === "needs_click") { noteProblem("update", e); toast("The Claude app didn't let Update start: press Update again."); }
    else { noteProblem("update", e); toast("Update failed. " + mcpCopy(e)); }
    await loadData().catch(() => {});
  }
  // renderAll: the inbox offers Process again for reels this Update left waiting.
  state.updating = null; renderUpdate(); renderAll();
}
$("updateBtn").addEventListener("click", () => runUpdate());
// Any click or key in the map lets a write through (the app's rule): results waiting in the outbox go then. Update
// takes them along itself (its claim write or pull), and a save ahead of its pull might cost the pull its click. A
// control may save by itself, and write() takes the outbox along: only when it didn't, the outbox goes on its own
// (one save per click, in case the app lets just one through). A click on the map itself sends at once.
const WRITING_CONTROL = "button, input, select, textarea, a, label, summary, [contenteditable], [role=button], [role=switch], [role=menuitem], [role=option], [role=tab]";
let outboxWait = null;
for (const t of ["pointerdown", "keydown"]) addEventListener(t, (e) => {
  if (!e.isTrusted || !outbox.size) return;
  const el = e.target && e.target.closest ? e.target : null;
  if (el && el.closest("#updateBtn")) return;
  if (el && el.closest(WRITING_CONTROL)) {
    const at = Date.now();
    clearTimeout(outboxWait);
    outboxWait = setTimeout(() => { if (lastWriteAt < at) sendOutbox(); }, 1500);
    return;
  }
  sendOutbox();
}, true);

