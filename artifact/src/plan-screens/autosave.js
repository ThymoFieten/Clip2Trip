/** Saving by itself while you type. */
import { clip } from "../base/values.js";
import { h } from "../base/elements.js";
import { curPlan } from "../plan/model.js";
import { flushWish } from "../plan/wishlist.js";

// ---------- Saving by itself ----------
// Forms and boards save themselves a moment after a change, and at once when the planner switches tabs or leaves the
// page: no Save buttons. key = what is saved ("frame", "prefs", "route"); run = the save (latest one wins). A line
// under the form says Saving… / ✓ Saved / Not saved: Try again.
const saves = {};
export function queueSave(key, run, ms = 900) {
  const s = saves[key] || (saves[key] = {});
  clearTimeout(s.timer); s.run = run; s.state = "pending"; paintSave(key);
  s.timer = setTimeout(() => flushSave(key), ms);
}
export async function flushSave(key) {
  const s = saves[key];
  if (!s) return;
  clearTimeout(s.timer); s.timer = null;
  if (s.busy) await s.busy.catch(() => {});
  if (!s.run) return;
  const run = s.run; s.run = null; s.state = "saving"; paintSave(key);
  s.busy = Promise.resolve().then(run);
  try { await s.busy; s.state = s.run ? "pending" : "saved"; s.error = null; }
  catch (e) { s.state = "error"; s.error = e; s.retry = run; }
  finally { s.busy = null; paintSave(key); }
}
export const flushSaves = () => Promise.all(Object.keys(saves).map(flushSave));
function paintSave(key) {
  const el = typeof document !== "undefined" ? document.getElementById("save-" + key) : null, s = saves[key];
  if (!el) return;
  el.className = "savestate" + (s && s.state === "error" ? " warn" : "");
  el.replaceChildren();
  if (!s || !s.state) el.textContent = "Changes save by themselves.";
  else if (s.state === "error") el.append((s.error && s.error.code === "plain" ? s.error.message : "Not saved: " + (s.error && s.error.message ? clip(s.error.message, 120) : "storage unavailable")) + " ",
    h("button", { class: "linkbtn", type: "button", onclick: () => { s.run = s.run || s.retry; flushSave(key); } }, "Try again"));
  else el.textContent = s.state === "saved" ? "✓ Saved" : "Saving…";
}
export function saveLine(key) { const el = h("p", { id: "save-" + key, class: "savestate", "aria-live": "polite" }); queueMicrotask(() => paintSave(key)); return el; }
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") { flushSaves(); if (curPlan()) flushWish(curPlan()); } });

