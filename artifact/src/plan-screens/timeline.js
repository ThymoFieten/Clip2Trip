/** A day as a timeline, and its rows. */
import { clip } from "../base/values.js";
import { countryAt } from "../base/countries.js";
import { h, icon } from "../base/elements.js";
import { state, reelById } from "../base/state.js";
import { aiName } from "../reels/ai-messages.js";
import { focusPoint, renderPins } from "../map/view.js";
import { openActs } from "../screens/menus.js";
import { openCard } from "../screens/place-card.js";
import { curPlan } from "../plan/model.js";
import { canPlan } from "../plan/store.js";
import { timeNewLegs } from "../plan/sync.js";
import { toMin, fmtMin } from "../daycheck.js";
import { fmtDur, fmtMoney, bookFold, shownPinId, moveItem } from "../plan/day.js";
import { hasPt } from "../plan/route-draft.js";
import { removeItem, restoreDay } from "../plan/undo-by-hand.js";
import { placeMapUrl } from "../plan/google-maps.js";
import { rideNote, hoursUnknown } from "../plan/facts.js";
import { renderRoute } from "../plan/on-map.js";
import { renderPlan } from "./overview.js";
import { loadPinSavers, catBadge } from "./route.js";
import { undoToast } from "../screens/toast.js";
import { LEG_VERB } from "../plan/timeline.js";

export function scheduleLeg(e) {
  const l = e.leg, mode = String(l.mode || "").toLowerCase(), note = rideNote(l);
  const what = [`${LEG_VERB[mode] || (l.mode ? l.mode[0].toUpperCase() + l.mode.slice(1) : "Travel")}${l.to ? " to " + l.to : ""}`, (e.est || (note && l.est) ? "~" : "") + fmtDur(l.minutes), l.km ? `${Math.round(l.km)} km` : null, l.line,
    l.arrive ? `arrive ${l.arrive}` : null, l.cost != null ? fmtMoney(l.cost, l.currency) + " pp" : null, note].filter(Boolean).join(" · ");
  return h("li", { class: "drive" + (e.est ? " est" : "") },
    h("div", { class: "t", text: e.start != null && !e.est ? fmtMin(e.start) : "" }),
    h("div", { class: "body" }, icon(mode === "flight" ? "plane" : mode === "drive" || mode === "taxi" ? "car" : "move"), h("span", { text: what }),
      l.book_ahead ? bookFold(l.book_note, l.booked) : null));
}
export function scheduleItem(v, it, k, ghost) {
  const pinId = shownPinId(it.pin_id), pin = it.pin_id ? state.pins.find((p) => p.id === it.pin_id) : null, reel = pin ? reelById(pin.reel_id) : null;
  const end = toMin(it.start_time) != null && it.minutes ? fmtMin(toMin(it.start_time) + it.minutes) : null;
  const who = pin ? (loadPinSavers(pinId || it.pin_id)) : null;
  const sub = [it.minutes ? fmtDur(it.minutes) : null, end ? `until ${end}` : null, it.kind !== "activity" ? it.kind : null, it.optional ? "if time" : null,
    it.cost != null ? fmtMoney(it.cost, it.currency) + " pp" : null, who, it.approx ? "spot approximate" : null, hoursUnknown(it) ? "check the opening days" : null, !pin && it.place_name && it.place_name !== it.title ? it.place_name : null].filter(Boolean);
  const can = !ghost && canPlan(), cat = pin ? pin.category : null, claude = !it.pin_id && it.source !== "manual";
  const acts = [];
  if (pinId) acts.push({ label: "Place card", icon: "pin", run: () => { state.cardFromPlan = true; openCard(pinId, true); } });
  else if (Number.isFinite(it.lat) && Number.isFinite(it.lng)) acts.push({ label: "Show on map", icon: "pin", run: () => focusPoint([it.lng, it.lat], 4) });
  const spot = pin || (hasPt(it) ? { place_name: it.place_name, lat: it.lat, lng: it.lng, country: countryAt(it.lat, it.lng) } : null);
  if (spot) acts.push({ label: "Open in Google Maps", icon: "external", href: placeMapUrl(spot) });
  if (reel && reel.permalink) acts.push({ label: "Open the reel", icon: "external", href: reel.permalink });
  if (can) {
    if (k > 0) acts.push({ label: "Earlier", icon: "up", run: async () => { await moveItem(v, k, -1); renderPlan(); renderRoute(); timeNewLegs(); } });
    if (k < v.items.length - 1) acts.push({ label: "Later", icon: "down", run: async () => { await moveItem(v, k, 1); renderPlan(); renderRoute(); timeNewLegs(); } });
    acts.push({ label: "Take out of the day", icon: "x", danger: true, run: async () => {
      const before = await removeItem(curPlan(), v, k);
      undoToast(`“${clip(it.title, 40)}” taken out of day ${v.day_no}.`, () => restoreDay(curPlan(), v.day_no, before));
      renderPlan(); renderRoute(); renderPins(); timeNewLegs();
    } });
  }
  return h("li", { class: "it" + (ghost ? " new" : "") + (it.optional ? " optional" : "") },
    h("div", { class: "t", text: it.start_time || "–" }),
    h("div", { class: "body" }, h("div", { class: "ttl" }, cat ? catBadge(cat) : null, h("span", { text: it.title }), claude ? h("span", { class: "spark", title: `Added by ${aiName()}` }, icon("spark")) : null),
      sub.length ? h("div", { class: "sub", text: sub.join(" · ") }) : null,
      it.book_ahead ? h("div", { class: "tags" }, bookFold(it.book_note, it.booked)) : null),
    h("div", { class: "ctl" }, can && v.items.length > 1 ? h("button", { class: "grip", type: "button", "aria-label": `Move ${it.title}: drag, or use the arrow keys` }, icon("grip")) : null,
      acts.length ? h("button", { class: "more", type: "button", "aria-label": `More for ${it.title}`, "aria-haspopup": "dialog", onclick: (ev) => openActs(ev.currentTarget, it.title, acts) }, icon("dots")) : null));
}
