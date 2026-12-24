/** The copy of the pins that a phone can read. */
import { UUID_RE } from "../base/constants.js";
import { sleep } from "../base/browser.js";
import { clip } from "../base/values.js";
import { reelById, isHint, senderName, state } from "../base/state.js";
import { normUser, normPin, normReel } from "../base/rows.js";
import { noteProblem } from "../store/problems.js";
import { dbTry, canPlan } from "../plan/store.js";
import { copyMap, mapCopying } from "./map-copy.js";
import { renderSettings } from "../screens/settings.js";
import { toast } from "../screens/toast.js";

// ---------- Pin copy for phones ----------
// The computer copies its pins (and people) into storage after each load and pin change, one document per country
// chunk; only chunks that changed are written (map/pins keeps a hash per chunk).
const PIN_CHUNK_BYTES = 200000;
export function hashText(s) { let x = 0x811c9dc5; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; } return x.toString(16); }
function slimPin(p) {
  const r = reelById(p.reel_id);
  return { id: p.id, reel_id: p.reel_id, user_id: p.user_id, country: p.country, place_name: p.place_name, region: p.region, lat: p.lat, lng: p.lng, category: p.category,
    blurb: p.blurb, time_needed: p.time_needed, confidence: p.confidence, evidence: p.evidence, manual: p.manual, geo_source: p.geo_source, precision: p.precision, created_at: p.created_at,
    hint: isHint(p), permalink: r ? r.permalink : null, sender: r ? senderName(r) : null, received_at: r ? r.received_at : null, kind: r ? r.kind : null, caption: r && r.caption ? clip(r.caption, 280) : null };
}
function pinChunks(pins) {
  const by = new Map();
  for (const p of pins) { const cc = p.country || "XX"; if (!by.has(cc)) by.set(cc, []); by.get(cc).push(slimPin(p)); }
  const out = new Map();
  for (const [cc, list] of by) {
    let k = 0, cur = [], size = 0;
    for (const p of list) {
      const s = JSON.stringify(p).length + 1;
      if (cur.length && size + s > PIN_CHUNK_BYTES) { out.set(`${cc}-${k++}`, { country: cc, pins: cur }); cur = []; size = 0; }
      cur.push(p); size += s;
    }
    out.set(`${cc}-${k}`, { country: cc, pins: cur });
  }
  return out;
}
// "Show map on phone" (Settings), kept as map/phone { on } in storage so the phone can say it is off. Off removes what
// was copied; a removal that was cut short goes on at the next load.
export const phoneCopy = { on: null, busy: false, left: 0, tiles: null };
export async function phoneCopyOn() {
  if (phoneCopy.on === null) { const s = await dbTry(() => state.db.doc("map/phone").get()); phoneCopy.on = !(s.exists && s.data().on === false); }
  return phoneCopy.on;
}
export async function setPhoneCopy(on) {
  if (phoneCopy.busy) return;
  phoneCopy.busy = true;
  const was = phoneCopy.on;
  try {
    phoneCopy.on = on; // a copy that is running stops at its next step
    await dbTry(() => state.db.doc("map/phone").set({ on, at: Date.now() }));
    if (!on) { await removeCopy(); toast("The phone no longer shows your places."); }
  } catch (e) {
    noteProblem("phone copy", e);
    if (!on && phoneCopy.left) toast("Not everything is removed yet. It goes on when you open the map again.");
    else { phoneCopy.on = was; toast("Couldn't save that. Try again."); }
  } finally { phoneCopy.busy = false; phoneCopy.left = 0; }
  if (on) { queuePinCopy(); copyMap(); }
}
async function removeCopy() {
  while (pinCopying || mapCopying) await sleep(200);
  const del = async (path) => { // storage has a rate limit: wait and go on
    for (let i = 0; ; i++) { try { return await dbTry(() => state.db.doc(path).delete()); } catch (e) { if (!e || e.code !== "resource_exhausted" || i >= 4) throw e; await sleep(5000 * (i + 1)); } }
  };
  const [pins, tiles] = [await dbTry(() => state.db.collection("pins").get()), await dbTry(() => state.db.doc("map/tiles").get())];
  const index = tiles.exists ? tiles.data() : null, keys = Object.keys((index && index.sizes) || {});
  phoneCopy.left = pins.docs.length + keys.length || 1;
  await del("map/pins"); // the indexes first: whatever is left counts as not copied, also when this is cut short
  for (const d of pins.docs) { await del("pins/" + d.id); phoneCopy.left--; }
  await del("map/people");
  if (index) {
    if (index.v) await dbTry(() => state.db.doc("map/tiles").set({ ...index, v: 0 }));
    for (let i = 0; i < keys.length; i += 10) {
      await Promise.all(keys.slice(i, i + 10).map((k) => del("tiles/" + k)));
      phoneCopy.left = Math.max(1, keys.length - i - 10);
      if (i % 50 === 0 && state.panel === "settings") renderSettings();
    }
    await del("map/style-light"); await del("map/style-dark"); await del("map/tiles");
  }
  phoneCopy.left = 0; phoneCopy.tiles = null;
}
let pinCopyTimer = null, pinCopying = false;
export function queuePinCopy() {
  if (state.mode !== "sql" || !canPlan()) return;
  clearTimeout(pinCopyTimer); pinCopyTimer = setTimeout(copyPins, 3000);
}
async function copyPins() {
  if (pinCopying) { queuePinCopy(); return; }
  if (state.mode !== "sql" || !canPlan() || state.loadError || state.loading) return;
  if (phoneCopy.busy) return;
  pinCopying = true;
  try {
    if (!(await phoneCopyOn())) {
      const rest = await Promise.all(["map/pins", "map/people", "map/tiles"].map((p) => dbTry(() => state.db.doc(p).get())));
      if (rest.some((d) => d.exists)) setTimeout(() => setPhoneCopy(false), 0); // cut short last time
      return;
    }
    const idx = await dbTry(() => state.db.doc("map/pins").get());
    if (idx.metadata && idx.metadata.fromCache) return;
    const old = (idx.exists && idx.data()) || {}, oldChunks = old.chunks || {}, next = {};
    let wrote = 0;
    for (const [key, body] of pinChunks(state.pins)) {
      if (!phoneCopy.on) return;
      const h = hashText(JSON.stringify(body)); next[key] = h;
      if (oldChunks[key] !== h) { await dbTry(() => state.db.doc("pins/" + key).set({ ...body, at: Date.now() })); wrote++; }
    }
    for (const key of Object.keys(oldChunks)) if (!(key in next)) { await dbTry(() => state.db.doc("pins/" + key).delete()); wrote++; }
    const people = { users: state.users.map((u) => ({ id: u.id, name: u.name, slot: u.slot })) }, ph = hashText(JSON.stringify(people));
    if (old.people !== ph) { await dbTry(() => state.db.doc("map/people").set({ ...people, at: Date.now() })); wrote++; }
    if (wrote) await dbTry(() => state.db.doc("map/pins").set({ chunks: next, people: ph, at: Date.now() }));
  } catch (e) { console.warn("Copying the pins for phones failed", e); }
  finally { pinCopying = false; }
}
// On a phone: the pins as the computer copied them, with just enough of each reel for the card.
export async function loadFromCopy() {
  const [set, people, chunks, idx] = await Promise.all([dbTry(() => state.db.doc("map/phone").get()), dbTry(() => state.db.doc("map/people").get()), dbTry(() => state.db.collection("pins").get()), dbTry(() => state.db.doc("map/pins").get())]);
  state.phoneOff = set.exists && set.data().on === false;
  state.pinCopyAt = idx.exists ? Number(idx.data().at) || null : null; // when the computer last copied pins (shown in the Plan tab)
  state.users = ((people.exists && people.data().users) || []).map(normUser).filter((u) => u.id && UUID_RE.test(u.id));
  const raw = chunks.docs.flatMap((d) => (Array.isArray(d.data().pins) ? d.data().pins : [])).filter((p) => p && typeof p === "object");
  state.pins = raw.map(normPin).filter((p) => p.id && Number.isFinite(p.lat) && Number.isFinite(p.lng));
  const reels = new Map();
  for (const p of raw) if (p.reel_id && !reels.has(p.reel_id)) reels.set(p.reel_id, normReel({ id: p.reel_id, user_id: p.user_id, sender_name: p.sender, kind: p.kind || "ig_reel",
    caption: p.caption, status: p.hint ? "unplaced" : "placed", received_at: p.received_at, permalink: p.permalink }));
  state.reels = [...reels.values()]; state.requests = []; state.bots = []; state.frames.clear();
}

