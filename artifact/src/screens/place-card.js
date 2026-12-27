/** The card of one place, and changing it. */
import { COUNTRIES } from "../base/geo-data.js";
import { LS_TRIP, LS_PERSON, CAT_LABEL, CATS } from "../base/constants.js";
import { lsSet, $ } from "../base/browser.js";
import { clip } from "../base/values.js";
import { countryName, fmtCoord } from "../base/countries.js";
import { h, addTo, catSw, icon } from "../base/elements.js";
import { fmtDate } from "../base/dates-ids.js";
import { state, userById, reelById, isHint, isApprox, curTrip, pinsForReel, senderName } from "../base/state.js";
import { platformName, reelNoun } from "../base/rows.js";
import { mcpCopy } from "../store/problems.js";
import { loadPreview } from "../store/load.js";
import { opAcceptHint, opConfirmPin, opDeletePin, pinPlanUses, opEditPin } from "../store/pin-changes.js";
import { excludePin } from "../store/people-trips.js";
import { leadOf, placeOf, nameToCheck } from "../store/merged-places.js";
import { aiName } from "../reels/ai-messages.js";
import { evidenceText } from "../reels/locate.js";
import { thinMedia, MEDIA_SEEN, thinMediaText, KEEP_FRAMES } from "../reels/media.js";
import { isOutline } from "../map/styles.js";
import { visiblePins, fitCountry, focusPoint, renderPins } from "../map/view.js";
import { renderAll } from "./top-bar.js";
import { openPanel, closePanel } from "./panel.js";
import { startMove } from "./place-by-hand.js";
import { canPlan } from "../plan/store.js";
import { watchDays, forgetPinInPlans } from "../plan/sync.js";
import { mapsLink, placeMapUrl } from "../plan/google-maps.js";
import { busy, toast } from "./toast.js";
import { redownloadBtn } from "./update.js";
import { listen } from "../base/tell.js";

listen("mapClick", (id) => { if (id) openCard(id, true); else if (state.panel === "card") closePanel(); });

export function openCard(pinId, focus) {
  // A pin from someone else's list (inbox "Show guess", a fresh placement): switch to that person's list first.
  const target = state.pins.find((x) => x.id === pinId);
  const lead = leadOf(pinId);
  if (target && !visiblePins().some((x) => x.id === lead) && target.user_id && userById(target.user_id)) {
    if (state.trip) { state.plan = null; state.planError = null; }
    const wasTrip = !!state.trip;
    state.trip = null; state.person = target.user_id; lsSet(LS_TRIP, null); lsSet(LS_PERSON, state.person);
    if (wasTrip) watchDays();
  }
  if (target && target.country && target.country !== state.country) { state.country = target.country; fitCountry(state.country, false); }
  state.selected = pinId; state.cardUi = {};
  openPanel("card");
  const p = state.pins.find((x) => x.id === pinId);
  if (focus && p) requestAnimationFrame(() => focusPoint([p.lng, p.lat], isOutline() ? 1 : 3));
}
function locationText(pin) {
  if (pin.manual) return "Placed or confirmed by hand";
  const ev = evidenceText(pin), sure = ev ? `; ${ev}` : "";
  if (pin.geo_source === "osm") return (pin.precision === "exact" ? "OpenStreetMap" : "OpenStreetMap, town or area only") + sure;
  if (pin.geo_source === "manual") return "Same spot as an earlier hand-placed pin" + sure;
  return `${aiName()}'s estimate, approximate: check it` + sure;
}
export function renderCard() {
  const pin = state.pins.find((p) => p.id === state.selected);
  const body = $("panelBody"); body.replaceChildren();
  if (!pin) { closePanel(); return; }
  const reel = reelById(pin.reel_id) || null, ui = state.cardUi || (state.cardUi = {});
  $("panelEyebrow").textContent = isHint(pin) ? "Unconfirmed spot" : "Saved place";
  if (state.cardFromPlan) body.append(h("div", { class: "daynav" }, h("button", { class: "btn small", type: "button", onclick: () => openPanel("plan") }, "‹ Back to the plan")));
  const shown = new Set(visiblePins().map((p) => p.id)), trip = curTrip(), place = placeOf(pin.id);
  const group = trip && state.tripView ? state.tripView.get(place.lead) || null : null;
  const lead = state.pins.find((p) => p.id === place.lead) || pin;
  // Every pin of this place, one per reel, oldest reel first.
  const members = place.pinIds.map((id) => state.pins.find((p) => p.id === id)).filter(Boolean)
    .sort((a, b) => String((reelById(a.reel_id) || {}).received_at || "").localeCompare(String((reelById(b.reel_id) || {}).received_at || "")));
  const by = group ? group.savedBy : place.savedBy.length > 1 ? place.savedBy : null;
  const sibs = pin.reel_id ? pinsForReel(pin.reel_id).filter((p) => shown.has(leadOf(p.id))) : [];
  if (sibs.length > 1) {
    const i = sibs.indexOf(pin), go = (d) => openCard(sibs[(i + d + sibs.length) % sibs.length].id, true);
    body.append(h("div", { class: "sibs" }, h("span", { text: `Place ${i + 1} of ${sibs.length} from this ${reel && reel.kind === "ig_post" ? "post" : "reel"}` }),
      h("button", { class: "btn small", type: "button", "aria-label": "Previous place from this reel", onclick: () => go(-1) }, "‹ Prev"),
      h("button", { class: "btn small", type: "button", "aria-label": "Next place from this reel", onclick: () => go(1) }, "Next ›")));
  }
  const approx = !isHint(pin) && isApprox(pin);
  addTo(body,
    h("div", { class: "meta" }, h("span", { class: `catpill cat-${pin.category}` }, catSw(pin.category), CAT_LABEL[pin.category]),
      pin.region ? h("span", { text: pin.region }) : null, pin.time_needed ? h("span", { "aria-label": "Time needed: " + pin.time_needed }, icon("clock"), " " + pin.time_needed) : null),
    h("h2", { text: pin.place_name }),
    by || approx ? h("div", { class: "meta" },
      by ? h("span", { class: by.length > 1 ? "tag ok" : "tag", text: "Saved by " + by.map((u) => (userById(u) || {}).name || "Someone").join(" + ") }) : null,
      approx ? h("span", { class: "tag warn", title: `${aiName()}'s estimate: check the spot`, text: "Approximate spot" }) : null) : null,
    pin.blurb ? h("p", { class: "blurb", text: pin.blurb }) : null);
  if (members.length > 1) {
    const pick = (m) => { state.selected = m.id; state.cardUi = {}; renderCard(); renderPins(); };
    body.append(h("div", { class: "saved" }, h("h3", { text: `Saved ${members.length} times` }),
      h("ul", { "aria-label": "Reels of this place" }, members.map((m) => {
        const r = reelById(m.reel_id), on = m.id === pin.id;
        return h("li", {}, h("button", { type: "button", "aria-current": on ? "true" : "false", onclick: () => pick(m) },
          h("b", { text: r ? `${r.kind === "ig_post" ? "Post" : "Reel"} from ${senderName(r)}` : "Saved place" }), h("span", { text: r && r.received_at ? fmtDate(r.received_at) : "" }),
          h("small", { text: clip((r && (r.note || r.caption)) || m.blurb || m.place_name, 90) })));
      }))));
  }
  if (isHint(pin)) {
    body.append(h("div", { class: "note-box warn" }, h("b", { text: `${aiName()} wasn't sure about this spot` }),
      reel && reel.error ? h("p", { text: reel.error }) : null,
      sibs.length > 1 ? h("p", { text: `"Looks right" confirms all ${sibs.length} guesses. Delete wrong ones first.` }) : null,
      state.mode === "cloud" ? h("p", { text: state.guest ? "Only the map's owner can confirm or move it." : "Confirm or move it on your computer." }) : h("div", { class: "actions" }, h("button", { class: "btn primary small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { await opAcceptHint(pin); toast("Marked as right."); renderAll(); }) }, "Looks right"),
        h("button", { class: "btn small", type: "button", onclick: () => startMove(pin) }, "Move pin"))));
  }
  if (!isHint(pin) && nameToCheck(pin.id)) {
    body.append(h("div", { class: "note-box warn" }, h("b", { text: "Is this the place in the video?" }),
      h("p", { text: `${aiName()} read the name${pin.evidence_quote ? ` “${clip(pin.evidence_quote, 80)}”` : ""} in the pictures. It is in no caption, note or voiceover, so the map can't check it.` }),
      state.mode === "cloud" ? h("p", { text: state.guest ? "Only the map's owner can confirm or move it." : "Confirm or move it on your computer." }) : h("div", { class: "actions" },
        h("button", { class: "btn primary small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { await opConfirmPin(pin); toast("Marked as right."); renderAll(); }) }, "Looks right"),
        h("button", { class: "btn small", type: "button", onclick: () => startMove(pin) }, "Move pin"))));
  }
  if (thinMedia(reel) && reel.status !== "processing") {
    body.append(h("div", { class: "note-box" }, h("b", { text: MEDIA_SEEN[reel.media_via] + " was downloaded" }), h("p", { text: thinMediaText(reel) }),
      h("div", { class: "actions" }, redownloadBtn(reel, true))));
  }
  // frames
  if (reel && reel.kind !== "note" && KEEP_FRAMES.has(reel.status)) {
    const frames = h("div", { class: "frames", "aria-label": "Frames from the reel" });
    for (let i = 0; i < 4; i++) frames.append(h("div", { class: "f" }));
    body.append(frames);
    fillFrames(frames, reel.id);
  }
  if (reel && reel.note) body.append(h("div", { class: "quote" }, h("b", { text: "Note from " + senderName(reel) }), reel.note));
  // The everyday actions, two in a row: the reel, Google Maps; Move, Edit.
  const row = h("div", { class: "actions card-acts" });
  if (reel && reel.permalink) row.append(igAnchor(reel, "btn"));
  row.append(mapsLink(placeMapUrl(lead), "Google Maps", icon("external")));
  if (!ui.confirmLeave && !ui.confirmDelete && !ui.edit && state.mode !== "cloud")
    row.append(h("button", { class: "btn", type: "button", onclick: () => startMove(lead, members) }, icon("move"), "Move"),
      h("button", { class: "btn", type: "button", onclick: () => { ui.edit = true; renderCard(); } }, icon("edit"), "Edit"));
  body.append(row);
  if (reel && reel.caption) body.append(h("details", {}, h("summary", { text: "Caption" }), h("div", { class: "body", text: reel.caption })));
  if (reel && reel.transcript) body.append(h("details", {}, h("summary", { text: "Voiceover" }), h("div", { class: "body", text: reel.transcript })));
  body.append(h("details", { class: "card-facts" }, h("summary", { text: "Details" }), h("dl", { class: "facts" },
    h("dt", { text: "Country" }), h("dd", { text: pin.country ? countryName(pin.country) : "Not set" }),
    h("dt", { text: "Sent by" }), h("dd", { text: reel ? `${senderName(reel)}${reel.received_at ? " · " + fmtDate(reel.received_at) : ""}` : "Unknown" }),
    h("dt", { text: "Location" }), h("dd", { text: locationText(pin) }),
    reel && MEDIA_SEEN[reel.media_via] ? h("dt", { text: `${aiName()} saw` }) : null,
    reel && MEDIA_SEEN[reel.media_via] ? h("dd", { text: reel.status === "processing" ? "Downloading again…" : MEDIA_SEEN[reel.media_via] + (reel.transcript ? ", the voiceover" : "") + (reel.caption ? " and the caption" : "") }) : null,
    h("dt", { text: "Coordinates" }), h("dd", { text: fmtCoord(pin.lat, pin.lng) }))));
  if (group && ui.confirmLeave) {
    const n = group.pinIds.length;
    body.append(h("div", { class: "confirm" }, h("b", { text: "Leave this place out of the trip?" }),
      h("p", { class: "help", text: `It stays in ${n > 1 ? "everyone's lists" : "the owner's list"}. Bring it back from the trip details.` }),
      h("div", { class: "actions" }, h("button", { class: "btn danger solid small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { await excludePin(trip, group.pinIds); toast("Left out of " + trip.name + "."); closePanel(); renderAll(); }) }, "Leave out"),
        h("button", { class: "btn small", type: "button", onclick: () => { ui.confirmLeave = false; renderCard(); } }, "Keep it"))));
  } else if (ui.confirmDelete) {
    const uses = ui.planUses, last = pinsForReel(pin.reel_id).length <= 1;
    const more = members.length - 1;
    body.append(h("div", { class: "confirm" }, h("b", { text: more ? "Delete this reel's pin?" : "Delete this pin?" }),
      h("p", { class: "help", text: (more ? `The place stays on the map with its other ${more === 1 ? "reel" : more + " reels"}. ` : "") + (last ? "The reel moves to Skipped" + (more ? "." : " and leaves the map.") : "The reel's other places stay on the map.") }),
      uses === undefined ? h("p", { class: "help", text: "Checking trip plans…" })
        : uses && uses.lines.length ? h("p", { class: "help warn", text: `In trip plans: ${uses.lines.join("; ")}. ` +
          [uses.wish && "Its wishlist choice goes", uses.days && "the day plan keeps the place by name, without the reel"].filter(Boolean).join("; ").replace(/^./, (c) => c.toUpperCase()) + "." }) : null,
      h("div", { class: "actions" }, h("button", { class: "btn danger solid small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => {
          await opDeletePin(pin);
          try { await forgetPinInPlans(pin.id); } catch (e) { console.warn("Wishlist cleanup failed", e); }
          toast("Pin deleted."); closePanel(); renderAll(); }) }, "Delete pin"),
        h("button", { class: "btn small", type: "button", onclick: () => { ui.confirmDelete = false; renderCard(); } }, "Keep it"))));
  } else if (ui.edit) {
    body.append(editForm(pin, members));
  } else if (state.mode === "cloud") { // pins change only at the computer
    if (group && canPlan()) body.append(h("div", { class: "actions apart" }, h("button", { class: "btn danger ghost", type: "button", onclick: () => { ui.confirmLeave = true; renderCard(); } }, "Leave out of trip…")));
  } else {
    // Removing sits apart from the everyday buttons.
    body.append(h("div", { class: "actions apart" },
      group ? h("button", { class: "btn danger ghost", type: "button", onclick: () => { ui.confirmLeave = true; renderCard(); } }, "Leave out of trip…")
        : h("button", { class: "btn danger ghost", type: "button", onclick: () => {
          ui.confirmDelete = true; ui.planUses = undefined; renderCard();
          pinPlanUses(pin).then((u) => { ui.planUses = u; }, () => { ui.planUses = null; }).then(() => { if (ui.confirmDelete && state.selected === pin.id) renderCard(); });
        } }, icon("trash"), members.length > 1 ? "Delete this reel's pin…" : "Delete pin…")));
  }
}
export function igAnchor(reel, cls) {
  return h("a", { class: cls, href: reel.permalink, target: "_blank", rel: "noopener noreferrer" }, cls === "btn" || /\bshort\b/.test(cls) ? platformName(reel) : `Open ${reelNoun(reel)} in ${platformName(reel)}`, icon("external"));
}
function editForm(pin, members = []) {
  const name = h("input", { id: "editName", type: "text", value: pin.place_name, maxlength: "160" });
  const region = h("input", { id: "editRegion", type: "text", value: pin.region || "", maxlength: "80" });
  const cat = h("select", { id: "editCat" }, CATS.map((c) => h("option", { value: c, selected: c === pin.category }, CAT_LABEL[c])));
  const time = h("input", { id: "editTime", type: "text", value: pin.time_needed || "", maxlength: "40", placeholder: "2-3 h" });
  const blurb = h("textarea", { id: "editBlurb", maxlength: "300" }); blurb.value = pin.blurb || "";
  const all = members.length > 1 ? h("input", { id: "editAll", type: "checkbox", checked: true }) : null;
  const codes = Object.keys(COUNTRIES).sort((a, b) => countryName(a).localeCompare(countryName(b)));
  const country = h("select", { id: "editCountry" }, h("option", { value: "", selected: !pin.country }, "Unknown"),
    codes.map((c) => h("option", { value: c, selected: c === pin.country }, countryName(c))));
  return h("form", { class: "form", onsubmit: (ev) => { ev.preventDefault(); const btn = ev.submitter || ev.target.querySelector("button[type=submit]");
      busy(btn, async () => { await opEditPin(pin, { place_name: name.value.trim() || "Unnamed place", region: region.value.trim() || null, category: cat.value, time_needed: time.value.trim() || null, blurb: blurb.value.trim() || null, country: country.value || null }, all && all.checked ? members : []);
        state.cardUi.edit = false; toast("Saved."); renderAll(); }); } },
    all ? h("label", { class: "tick" }, all, `Change all ${members.length} pins of this place`) : null,
    all ? h("p", { class: "help", text: "Untick to change only this reel's pin. Give it another name to show it as a separate place; give a nearby pin this place's name to join it." }) : null,
    h("label", {}, "Name", name), h("label", {}, "Region", region), h("label", {}, "Category", cat), h("label", {}, "Country", country), h("label", {}, "Time needed", time), h("label", {}, "Blurb", blurb),
    h("div", { class: "actions" }, h("button", { class: "btn primary", type: "submit" }, "Save"), h("button", { class: "btn", type: "button", onclick: () => { state.cardUi.edit = false; renderCard(); } }, "Cancel")));
}
async function fillFrames(box, reelId) {
  let list;
  try { list = await loadPreview(reelId); } catch (e) { if (box.isConnected) box.replaceChildren(h("div", { class: "none", text: "Frames didn't load. " + mcpCopy(e) })); return; }
  if (!box.isConnected) { const fresh = document.querySelector("#panelBody .frames"); if (!fresh) return; box = fresh; }
  if (!list.length) { box.replaceChildren(h("div", { class: "none", text: "No frames saved for this reel." })); return; }
  box.replaceChildren(...list.map((f) => { const img = new Image(); img.alt = `Frame at ${f.idx} s`; img.decoding = "async"; img.src = "data:image/jpeg;base64," + f.b64; return h("div", { class: "f" }, img); }));
}

