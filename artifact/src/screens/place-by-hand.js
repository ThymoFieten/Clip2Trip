/** Telling where a reel is, and placing or moving a pin by hand. */
import { $ } from "../base/browser.js";
import { clip } from "../base/values.js";
import { countryAt } from "../base/countries.js";
import { state, pinForReel } from "../base/state.js";
import { mcpCopy } from "../store/problems.js";
import { write } from "../store/server.js";
import { opInsertPins, opMovePins } from "../store/pin-changes.js";
import { mapReady } from "../map/base.js";
import { setPlacingCursor, renderPins, focusPoint } from "../map/view.js";
import { renderAll } from "./top-bar.js";
import { renderBanner } from "./empty.js";
import { closePanel } from "./panel.js";
import { openCard, renderCard } from "./place-card.js";
import { toast, busy } from "./toast.js";
import { listen } from "../base/tell.js";

// A reel without frames (brought back from Skipped: they were dropped) is downloaded again first, so Claude
// gets the video and not only the text; Update then makes it `new` for Process. Returns true in that case.
const needsFrames = (r) => r.has_frames === false && !!r.permalink && r.kind !== "note" && state.mode === "sql";
export async function opTellWhere(r, text) {
  const note = (r.note ? r.note + "\n" : "") + "Where: " + clip(text, 200);
  const status = needsFrames(r) ? "processing" : "new";
  await write([{ type: "tell_where", reel_id: r.id, where: clip(text, 200), status }]);
  r.note = note; r.status = status; r.error = null;
  state.pins = state.pins.filter((p) => p.reel_id !== r.id);
  return status === "processing";
}
export function startPlacing(reel) {
  if (!mapReady()) { toast("The map isn't available, so pins can't be placed."); return; }
  state.moving = null; state.placing = { reel };
  setPlacingCursor(true); closePanel(); renderBanner();
}
listen("placed", finishPlacing);
async function finishPlacing(lat, lng) {
  const reel = state.placing.reel; state.placing = null; setPlacingCursor(false); renderBanner();
  const old = pinForReel(reel.id);
  const f = { place_name: old ? old.place_name : clip((reel.caption || reel.note || "Pinned place").split("\n")[0], 60), region: old ? old.region : null, lat, lng,
    category: old ? old.category : "other", blurb: old ? old.blurb : null, time_needed: old ? old.time_needed : null, confidence: null, manual: true,
    country: countryAt(lat, lng) || state.country || (old && old.country) || null, id: old ? old.id : null };
  try {
    const [pin] = await opInsertPins(reel, [f], "placed", null);
    renderAll(); openCard(pin.id, false); state.cardUi.edit = !old; renderCard();
    toast("Pinned. Give it a name and category.");
  } catch (e) { toast(e && e.code === "no_id" ? e.message : "Couldn't save the pin. " + mcpCopy(e)); renderAll(); }
}
// pins: every pin of the place (they all move to where the shown pin ends up).
export function startMove(pin, pins) {
  if (!mapReady()) return;
  state.placing = null; state.moving = { pin, pins: pins && pins.length ? pins : [pin], lat: pin.lat, lng: pin.lng };
  if (window.innerWidth < 820) { $("panel").hidden = true; state.panel = null; }
  renderPins(); renderBanner(); focusPoint([pin.lng, pin.lat], 4);
}
export function cancelMove() {
  const m = state.moving; if (!m) return;
  m.pin.lat = m.lat; m.pin.lng = m.lng;
  state.moving = null; renderPins(); renderBanner(); openCard(m.pin.id, false);
}
export async function saveMove(btn) {
  const m = state.moving; if (!m) return;
  const { pin } = m, lat = pin.lat, lng = pin.lng;
  await busy(btn, async () => {
    pin.lat = m.lat; pin.lng = m.lng; // opMovePins applies the new values only after the write succeeds
    try { await opMovePins(m.pins.includes(pin) ? m.pins : [pin, ...m.pins], lat, lng); }
    catch (e) { pin.lat = lat; pin.lng = lng; throw e; }
    state.moving = null; toast("Pin moved."); renderAll(); openCard(pin.id, false);
  });
}

