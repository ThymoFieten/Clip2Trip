/** Loading everything the map shows, and a reel's still frames. */
import { MOCK, UUID_RE, LS_PERSON, LS_TRIP, B64_RE } from "../base/constants.js";
import { lsGet, EVERYONE, lsSet, savePerson } from "../base/browser.js";
import { state, tripById, userById, curTrip } from "../base/state.js";
import { normReel, normPin, normUser, normReq, normBots, IGSID_RE } from "../base/rows.js";
import { noteProblem } from "./problems.js";
import { loadRows, checkApi, noHost, noHostEver, awaitHost, call } from "./server.js";
import { loadOutbox, applyOutbox } from "./outbox.js";
import { applyBaseStyle } from "../map/styles.js";
import { setCountry, tripStart } from "../map/view.js";
import { renderAll } from "../screens/top-bar.js";
import { restoreView } from "../screens/panel.js";
import { curPlan } from "../plan/model.js";
import { loadTripsFromDb, loadPlan } from "../plan/store.js";
import { watchTrips, watchDays, checkEstLegs, stopWatches } from "../plan/sync.js";
import { loadFromCopy, queuePinCopy } from "../phone/pin-copy.js";
import { loadMapCopy, copyMap } from "../phone/map-copy.js";
import { mockDb } from "../plan/memory-db.js";
import { checkRouteLegs } from "../plan/route-edit.js";
import { learnTripHours } from "../plan/facts.js";
import { decideMode } from "../boot.js";

export async function loadData() {
  state.loadError = null;
  if (state.mode === "mock") {
    state.reels = MOCK.reels.map(normReel); state.pins = MOCK.pins.map(normPin); state.frames.clear();
    state.users = (MOCK.users || []).map(normUser);
    state.requests = (MOCK.requests || []).map(normReq); state.bots = normBots(MOCK.bots);
    if (!state.db || !state.db.mock) useDb(mockDb());
    await loadTripsFromDb();
    afterLoad(); return;
  }
  if (state.mode === "cloud") { // a phone or any view without the computer: the copy in storage
    useDb(state.realDb);
    state.loading = true; renderAll();
    try { await Promise.all([loadFromCopy(), loadMapCopy()]); applyBaseStyle(); await loadTripsFromDb(); } catch (e) { state.loadError = e; noteProblem("load", e); } finally { state.loading = false; }
    afterLoad(); return;
  }
  if (state.mode !== "sql") { state.reels = []; state.pins = []; state.loading = false; renderAll(); return; }
  useDb(state.realDb);
  state.loading = true; renderAll();
  try {
    const { reels, pins, meta: j, reqs, bots, botReady, api, plans } = await loadRows();
    checkApi(api); state.planCopies = plans;
    state.bots = bots; state.botReady = botReady;
    state.requests = reqs.filter((r) => r && typeof r === "object").map(normReq).filter((r) => IGSID_RE.test(r.igsid));
    state.users = (j.users || []).map(normUser).filter((u) => u.id && UUID_RE.test(u.id));
    state.reels = reels.filter((r) => r && typeof r === "object").map(normReel).filter((r) => r.id && UUID_RE.test(r.id));
    state.pins = pins.filter((p) => p && typeof p === "object").map(normPin).filter((p) => p.id && Number.isFinite(p.lat) && Number.isFinite(p.lng));
    state.frames.clear();
    await loadOutbox(); applyOutbox(); // read here, not saved on the computer yet
    state.host = "up"; applyBaseStyle(); // the computer answers: it can send the street map too
    if (state.db) await loadTripsFromDb(); // trips live in storage
  } catch (e) {
    if (noHost(e)) { // the copy in storage instead (or, without storage, the "open it on the computer" note)
      state.host = noHostEver(e) ? "none" : "late"; state.loading = false;
      decideMode(); awaitHost();
      if (state.mode !== "sql") return loadData();
    }
    state.loadError = e; noteProblem("load", e);
  } finally { state.loading = false; }
  afterLoad();
}
// Keep the chosen person (or everyone) / trip when they still exist; else the first person. The first load shows the
// whole world, or the countries of an open trip.
function afterLoad() {
  if (state.trip && !tripById(state.trip)) state.trip = null;
  const everyone = !state.person && lsGet(LS_PERSON) === EVERYONE;
  if (!everyone && !userById(state.person)) state.person = state.users.length ? state.users[0].id : null;
  lsSet(LS_TRIP, state.trip); savePerson();
  renderAll();
  if (!state.fitted && state.pins.length) { state.fitted = true; setCountry(tripStart(), false); }
  restoreView(); // once: the card / list / plan day open at the last visit
  watchTrips(); watchDays();
  if (curTrip()) loadPlan().then(() => { renderAll(); return checkEstLegs(curPlan()).then(async (n) => n + await checkRouteLegs(curPlan()) + await learnTripHours(curPlan())); }).then((n) => { if (n) renderAll(); });
  if (state.mode === "sql" && !state.loadError) { queuePinCopy(); setTimeout(copyMap, 8000); }
}
// Switch storage (the real one, or the in-memory sample copy): live listeners follow.
function useDb(db) {
  if (state.db === db) return;
  stopWatches(); state.db = db || null; state.tripDocs = null; state.plan = null;
}
// Frames are stored at 1 per second (30-90 per reel), so read them in chunks to keep each connector reply small.
const FRAME_CHUNK = 12, PREVIEW_FRAMES = 8;
const cleanB64 = (v) => String(v || "").replace(/\s+/g, "").replace(/^data:image\/jpeg;base64,/, "");
async function frameRows(reelId, idx, signal) {
  const r = await call("reel_frames", { reel_id: reelId, idx }, true, signal);
  const rows = Array.isArray(r.frames) ? r.frames : [];
  return rows.slice().sort((a, b) => Number(a.idx) - Number(b.idx)).map((f) => ({ idx: Number(f.idx), b64: cleanB64(f.b64) })).filter((f) => f.b64 && B64_RE.test(f.b64));
}
async function frameCount(reelId, signal) {
  const r = await call("reel_frames", { reel_id: reelId, idx: [] }, true, signal);
  return Number(r.count) || 0;
}
export const spread = (n, k) => (n <= k ? [...Array(n).keys()] : [...new Set([...Array(k).keys()].map((i) => Math.round((i * (n - 1)) / (k - 1))))]);
// All frames, in order, as [{idx, b64}] (for Claude).
export async function loadFrames(reelId, signal) {
  if (state.frames.has(reelId)) return state.frames.get(reelId);
  let list = [];
  if (state.mode === "mock") list = ((MOCK.frames || {})[reelId] || []).map((b64, idx) => ({ idx, b64: cleanB64(b64) })).filter((f) => B64_RE.test(f.b64));
  else if (state.mode === "sql") {
    const n = await frameCount(reelId, signal);
    for (let a = 0; a < n; a += FRAME_CHUNK) list.push(...(await frameRows(reelId, [...Array(Math.min(FRAME_CHUNK, n - a)).keys()].map((i) => a + i), signal)));
  }
  state.frames.set(reelId, list);
  return list;
}
// Up to PREVIEW_FRAMES evenly spaced frames (for the card).
export async function loadPreview(reelId) {
  const key = "p:" + reelId;
  if (state.frames.has(reelId)) { const all = state.frames.get(reelId); return spread(all.length, PREVIEW_FRAMES).map((i) => all[i]); }
  if (state.frames.has(key)) return state.frames.get(key);
  let list = [];
  if (state.mode === "mock") { const all = await loadFrames(reelId); list = spread(all.length, PREVIEW_FRAMES).map((i) => all[i]); }
  else if (state.mode === "sql") {
    const n = await frameCount(reelId);
    if (n) list = await frameRows(reelId, spread(n, PREVIEW_FRAMES));
  }
  state.frames.set(key, list);
  return list;
}

