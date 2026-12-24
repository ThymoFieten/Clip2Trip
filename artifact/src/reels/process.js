/** Process: reading all waiting reels, in batches, without two open maps doing the same work. */
import { sleep } from "../base/browser.js";
import { clip } from "../base/values.js";
import { state, toProcess, reelById, canProcess } from "../base/state.js";
import { mcpCopy, noteProblem } from "../store/problems.js";
import { write } from "../store/server.js";
import { loadData, loadFrames } from "../store/load.js";
import { outboxPut } from "../store/outbox.js";
import { statusChange } from "../store/pin-changes.js";
import { aiProblem, aiName, sampleCopy, STOP_CODES, HIDE_CODES } from "./ai-messages.js";
import { addStats, applyResult } from "./answer.js";
import { PROMPT_V, readReel } from "./read.js";
import { retryCall, askPatiently, RETRY_CODES } from "./retries.js";
import { renderAll } from "../screens/top-bar.js";
import { queuePinCopy } from "../phone/pin-copy.js";
import { imagesWhy } from "../screens/settings.js";
import { toast, renderJob } from "../screens/toast.js";

// The desktop app runs a tool that changes data (save_changes, pull) only right after a click in the page, and
// refuses it later with this text (2026-12-20). call() turns it into needs_click; Update and Process then ask for a click.
export const clickGated = (e) => !!e && e.code === "cancelled" && /after you act|click into the artifact/i.test(String(e.message || ""));
// Two open maps (two windows, or phone + laptop) must not both ask Claude about the same reel: a run first
// claims its reels in kv (`claim:<reel id>` = "<page id> <epoch s>"), and only reels still waiting in the
// database and not claimed by another page in the last 30 min are its own. Claims are renewed while a long
// run goes on, released when a run stops early, and simply run out otherwise (the reel is placed by then).
const PAGE_ID = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const CLAIM_RENEW_MS = 20 * 60000;
// A claim is one change (claim_reels; the server also clears claims that ran out), so a batch save can carry it too.
const claimChange = (ids) => ({ type: "claim_reels", page: PAGE_ID, reel_ids: ids });
async function claimReels(ids) {
  if (state.mode !== "sql" || !ids.length) return ids;
  const got = new Set((await write([claimChange(ids)])).claimed);
  return ids.filter((id) => got.has(id));
}
async function releaseClaims() {
  if (state.mode !== "sql") return;
  try { await write([{ type: "release_claims", page: PAGE_ID }]); } catch {}
}
// Process keeps finished reels in the page and saves them together: every BATCH_REELS reels or BATCH_MS, and when
// the run ends. Each save is one save_changes call (one consent prompt) and one transaction: the reels' changes and
// the claims of reels that arrived meanwhile (claim) and renewed claims (renew); the answer tells which pins and
// claims made it. A failed save changes nothing; its reels stay `new` and the next run reads them again.
const BATCH_REELS = 5, BATCH_MS = 30000;
function saveBatch(job) {
  let items = [], claims = [], renews = [], since = 0, busy = null;
  return {
    add(reel, w, stat) { if (!items.length) since = Date.now(); items.push({ reel, w, stat }); },
    claim(ids) { claims.push(...ids); },
    takeClaims() { const c = claims; claims = []; return c; },
    renew(ids) { renews.push(...ids); },
    due: () => items.length >= BATCH_REELS || (items.length > 0 && Date.now() - since > BATCH_MS),
    pending: () => items.length + claims.length + renews.length,
    unsaved: () => items.length,
    // The app refused the save (no click near): what waits goes to the outbox, on the map now, saved with the next click.
    async stash() {
      while (busy) await busy.catch(() => {});
      const its = items; items = []; renews = [];
      for (const x of its) {
        outboxPut(x.w.change);
        try { await x.w.done(null); } catch {}
        addStats(job.stats, x.stat); syncReel(x.reel);
      }
      if (its.length) queuePinCopy();
      return its.length;
    },
    // Saves everything waiting; returns the ids newly claimed (renewals not included). One at a time: Save (a click)
    // may come while the run itself saves.
    async flush() {
      while (busy) await busy.catch(() => {});
      busy = this.flushNow();
      try { return await busy; } finally { busy = null; }
    },
    async flushNow() {
      if (!items.length && !claims.length && !renews.length) return [];
      const its = items.slice(), cl = claims.slice(), rn = renews.slice();
      const changes = its.map((x) => x.w.change), all = cl.concat(rn);
      if (all.length) changes.push(claimChange(all));
      const r = await retryCall(() => write(changes)); // throws: nothing saved, everything stays queued
      items = items.slice(its.length); claims = claims.slice(cl.length); renews = renews.slice(rn.length); // not what came in meanwhile
      const sql = state.mode === "sql";
      const back = sql ? new Set(r.pins) : null;
      const got = sql ? new Set(r.claimed) : new Set(cl);
      const claimed = cl.filter((id) => got.has(id));
      let err = null;
      for (const x of its) {
        try { await x.w.done(back); addStats(job.stats, x.stat); syncReel(x.reel); } // a missing pin reloads the map and throws (no_id)
        catch (e) { err = err || e; }
      }
      if (err) { err.claimed = claimed; throw err; } // the claimed reels still join the run
      return claimed;
    },
  };
}
export const jobText = (job) => (job.one && job.one.text) || job.text || "";
export async function processNew() {
  if (!state.sample || state.job || state.procStarting) return;
  if (aiProblem()) { toast(aiProblem()); return; }
  const want = toProcess().map((r) => r.id); // ids: an Update during the run reloads the reel objects
  if (!want.length) return;
  let queue, unclaimed = false;
  state.procStarting = true; renderAll(); // the inbox shows "Starting…", not a second button, while the app asks to save
  // Claims keep two open maps from reading the same reel. Started by Update (long after its click) the app refuses
  // the write: then this map reads without claiming them.
  try { queue = await claimReels(want); } catch (e) {
    if (e && e.code === "needs_click") { queue = want; unclaimed = true; }
    else { state.procStarting = false; renderAll(); toast("Could not start processing. " + mcpCopy(e)); return; }
  }
  finally { state.procStarting = false; }
  if (!queue.length) { toast("Another open map is processing these reels already."); await loadData(); return; }
  if (queue.length < want.length) toast(`${want.length - queue.length} of these reels are being processed in another open map; this one takes the rest.`);
  let claimedAt = Date.now();
  const seen = new Set(want), again = new Set();
  let saveFails = 0;
  const job = (state.job = { total: queue.length, done: 0, current: null, text: "", ctl: null, cancelled: false, stats: { placed: 0, places: 0, unplaced: 0, error: 0, haiku: 0, full: 0, retried: 0 }, message: "" });
  const batch = (job.batch = saveBatch(job));
  // Saves what waits; reels it claimed join the queue. False once saving failed twice in a row (the run stops).
  const flush = async () => {
    if (job.stash) { await batch.stash(); renderAll(); return true; }
    try {
      const got = await batch.flush();
      if (got.length) { queue.push(...got); job.total += got.length; }
      saveFails = 0; renderAll(); return true;
    } catch (e) {
      if (e && e.claimed && e.claimed.length) { queue.push(...e.claimed); job.total += e.claimed.length; }
      // The app saves only right after a click: from now on results go to the outbox (on the map at once, saved with
      // the next click or Update); reels waiting for their claim are read unclaimed instead.
      if (e && e.code === "needs_click") {
        const c = batch.takeClaims(); queue.push(...c); job.total += c.length;
        job.stash = true; await batch.stash(); renderAll(); return true;
      }
      job.message = "Could not save the results. " + (e && e.code === "no_id" ? e.message : mcpCopy(e));
      return ++saveFails < 2;
    }
  };
  // Looking a reel's places up takes a second each, so it runs while the next reel is read; one reel at a time, so a
  // place found for one is already known for the next. Never more than one behind.
  let placing = Promise.resolve();
  const place = async (reel, raw, one) => {
    try { await retryCall(() => applyResult(reel, raw, job, one.hadImages, one.trace)); }
    catch (e) {
      // Nothing saved for this reel: it stays `new` (Process takes it next time).
      job.message = "Could not place a reel. " + mcpCopy(e);
      job.stats.error++;
    }
    job.done++; renderAll();
  };
  // One reel's reading: its own text, stop button and trace, so the next reel can be read at the same time. claude.ai
  // runs a couple of calls at once; with your own model there is one at a time (a laptop has one GPU, a free tier a
  // limit per minute). Answers are taken in queue order.
  const ahead = state.sample && state.sample.provider ? 0 : 1, reading = (job.reading = new Map());
  const startRead = (reel) => {
    const one = { stats: job.stats, text: "", ctl: null, hadImages: false, stopped: false, fresh: again.has(reel.id) || reel.status === "error", trace: { v: PROMPT_V, calls: 0, at: new Date().toISOString() },
      get cancelled() { return job.cancelled || this.stopped; }, get noBig() { return !!job.noBig; }, set noBig(v) { job.noBig = v; } };
    const t0 = Date.now();
    one.answer = (async () => {
      let frames;
      // Without its frames a reel would be read from the text alone and, once placed, lose them for good.
      try { frames = await retryCall(() => loadFrames(reel.id)); } catch (e) { throw { code: "frames_failed", message: mcpCopy(e) }; }
      const raw = await readReel(reel, one, (tier, extra) => askPatiently(reel, frames, one, tier, extra));
      one.trace.seconds = Math.round((Date.now() - t0) / 1000);
      // Frames were there but none went with the question (the view can't send images, or they were turned off):
      // said after the run, and once under Troubleshooting, instead of reading on silently.
      if (frames.length > 1 && !one.hadImages) {
        job.stats.noFrames = (job.stats.noFrames || 0) + 1;
        noteProblem("frames", { code: "text_only", message: `${aiName()} read reels without their frames: ` + imagesWhy() });
      }
      return { raw };
    })().catch((error) => ({ error: error || { code: "upstream_error" } })); // never unhandled: a reel read ahead may not be waited for
    reading.set(reel.id, one);
  };
  renderAll();
  for (let i = 0; ; i++) {
    if (i >= queue.length) await placing;
    if (job.cancelled) { job.message = sampleCopy("cancelled").replace(" The current reel went back to the queue.", ""); break; }
    // Reels that an Update finishes downloading during the run join it once claimed (in the next save).
    const fresh = toProcess().map((r) => r.id).filter((id) => !seen.has(id));
    if (fresh.length) {
      fresh.forEach((id) => seen.add(id));
      if (unclaimed || job.stash) { queue.push(...fresh); job.total += fresh.length; } else batch.claim(fresh);
    }
    if (!unclaimed && i < queue.length && Date.now() - claimedAt > CLAIM_RENEW_MS) { batch.renew(queue.slice(i)); claimedAt = Date.now(); }
    if (batch.due() || (i >= queue.length && batch.pending())) { if (!(await flush())) break; }
    if (i >= queue.length) {
      if (!state.updating) break;
      job.current = null; job.text = "Waiting for Update to download more reels…"; renderJob();
      await sleep(1000); i--; continue;
    }
    const reel = reelById(queue[i]);
    if (!reel || !canProcess(reel)) { job.done++; continue; }
    if (!reading.has(reel.id)) startRead(reel);
    const one = reading.get(reel.id); reading.delete(reel.id);
    job.current = reel; job.one = one; job.text = one.text; renderAll();
    if (ahead) { const next = queue.slice(i + 1, i + 1 + ahead).map(reelById).find((r) => r && canProcess(r) && !reading.has(r.id)); if (next && !reading.size) startRead(next); }
    let raw;
    try {
      const r = await one.answer;
      if (r.error) throw r.error;
      raw = r.raw;
    } catch (e) {
      const code = (e && e.code) || "upstream_error";
      if (STOP_CODES.has(code) || job.cancelled) {
        if (HIDE_CODES.has(code)) state.sample = null;
        job.message = sampleCopy(job.cancelled ? "cancelled" : code); break;
      }
      if (RETRY_CODES.has(code) && !again.has(reel.id)) { again.add(reel.id); queue.push(reel.id); continue; } // once more, at the end
      const msg = code === "frames_failed" ? "its frames could not be loaded" : code === "invalid_json" ? `${aiName()}'s answer was not valid JSON` : code === "refused" ? `${aiName()} declined this reel` : (e && e.message) || code;
      batch.add(reel, statusChange(reel, "error", clip("Processing failed (" + code + "): " + msg, 300)), { error: 1 });
      job.done++; renderAll(); continue;
    }
    await placing;
    placing = place(reel, raw, one);
  }
  for (const one of reading.values()) { one.stopped = true; if (one.ctl) one.ctl.abort(); } // read ahead, not needed any more
  job.current = null; job.one = null;
  await placing;
  for (let k = 0; k < 2 && batch.pending(); k++) await flush(); // what was read is saved (or waits in the outbox), also after a stop or cancel
  const unsaved = batch.unsaved();
  if (unsaved) { job.stats.error += unsaved; job.message = (job.message ? job.message + " " : "") + `${unsaved} read reel${unsaved === 1 ? " was" : "s were"} not saved; ${unsaved === 1 ? "it stays" : "they stay"} in the queue.`; }
  state.lastJob = job; state.job = null;
  renderAll();
  if (job.done < job.total || unsaved) await releaseClaims(); // stopped early: the other map may take the rest now
}
// Copy the outcome onto the reel object of a reload that happened while Claude was reading.
function syncReel(reel) {
  const now = reelById(reel.id);
  if (now && now !== reel) { now.status = reel.status; now.error = reel.error; }
}

