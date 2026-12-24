/** Results that wait for a click before they can be saved. */
import { sleep } from "../base/browser.js";
import { state, reelById } from "../base/state.js";
import { normPin } from "../base/rows.js";
import { noteProblem } from "./problems.js";
import { write } from "./server.js";
import { renderAll } from "../screens/top-bar.js";
import { dbTry } from "../plan/store.js";

// ---------- Writes (fixed kinds of change, see write(); the server builds the SQL) ----------
// Outbox (test/map-update-process.test.ts). The desktop app runs a tool that changes data only right after a click in
// the page (2026-12-20), and reading reels takes minutes. What Process read while no click was near waits here: in
// the page's storage (`outbox/<reel id>` = { change: JSON }, so a reload keeps it) and on the map at once
// (applyOutbox). It goes to the computer with the next write made in a click, without asking: any click or key in the
// map (sendOutbox), an edit (write takes it along), Update (the claim write of its run, else pull's `results`, API 3).
export const outbox = new Map(); // reel id → { change, at, sending, inDb }
const outboxDb = () => (state.db && !state.db.mock ? state.db : null);
// On every load, so a second open map sees what this one read (else it would read, and pay for, the same reels) and
// drops what another map sent already.
export async function loadOutbox() {
  const db = outboxDb();
  if (!db) return;
  try {
    const snap = await dbTry(() => db.collection("outbox").get()), there = new Set();
    for (const d of snap.docs) {
      try {
        const v = d.data(), c = JSON.parse(v.change);
        if (!c || !c.reel_id) continue;
        there.add(c.reel_id);
        if (!outbox.has(c.reel_id)) outbox.set(c.reel_id, { change: c, at: Number(v.at) || Date.now(), inDb: true });
      } catch {}
    }
    for (const [id, x] of [...outbox]) if (x.inDb && !x.sending && !there.has(id)) outbox.delete(id);
  } catch (e) { noteProblem("outbox", e); }
}
export function outboxPut(change) {
  const x = { change, at: Date.now(), inDb: false };
  outbox.set(change.reel_id, x);
  const db = outboxDb();
  if (!db) return;
  (async () => { // the map copy writes many tiles after a load: wait when storage says "too fast"
    for (let i = 0; ; i++) {
      try { await dbTry(() => db.doc("outbox/" + change.reel_id).set({ change: JSON.stringify(change), at: x.at })); x.inDb = true; return; }
      catch (e) { if (!e || e.code !== "resource_exhausted" || i >= 4) { noteProblem("outbox", e); return; } await sleep(5000 * (i + 1)); }
    }
  })();
}
function outboxDrop(id) {
  outbox.delete(id);
  const db = outboxDb();
  if (db) dbTry(() => db.doc("outbox/" + id).delete()).catch(() => {});
}
// What waits and is not on its way already; after the write outboxReturn (not saved) or outboxSent (saved).
export function outboxTake() { const box = [...outbox.values()].filter((x) => !x.sending); for (const x of box) x.sending = true; return box; }
export function outboxReturn(box) { for (const x of box) x.sending = false; }
export function outboxSent(box) { for (const x of box) if (outbox.get(x.change.reel_id) === x) outboxDrop(x.change.reel_id); }
// After a load: the server still has these reels waiting, so show what was read on top. A reel that is gone, or no
// longer waiting (saved after all, or settled by another map), has nothing left to wait for.
export function applyOutbox() {
  for (const [id, x] of [...outbox]) {
    const reel = reelById(id), c = x.change;
    if (!reel || !["new", "error"].includes(reel.status)) { if (!x.sending) outboxDrop(id); continue; }
    reel.status = c.status; reel.error = c.error ?? null;
    if (c.type !== "place_reel") continue;
    state.pins = state.pins.filter((p) => p.reel_id !== id);
    state.pins.push(...c.pins.map((p, i) => normPin({ ...p, reel_id: id, user_id: reel.user_id, created_at: new Date(x.at + i).toISOString() })));
  }
}
// On any click or key in the map (the app lets a write through then): send what waits, quietly.
export async function sendOutbox() {
  if (state.mode !== "sql") return;
  const box = outboxTake();
  if (!box.length) return;
  try { await write(box.map((x) => x.change), { box: false }); outboxSent(box); renderAll(); }
  catch (e) { outboxReturn(box); if (!(e && e.code === "needs_click")) noteProblem("save", e); }
}
