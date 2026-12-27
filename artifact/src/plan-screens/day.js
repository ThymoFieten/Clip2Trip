/** The screen of one day. */
import { LS_CLAUDE } from "../base/constants.js";
import { $, lsGet } from "../base/browser.js";
import { h, icon } from "../base/elements.js";
import { state } from "../base/state.js";
import { aiName } from "../reels/ai-messages.js";
import { renderPins } from "../map/view.js";
import { curPlan } from "../plan/model.js";
import { canPlan } from "../plan/store.js";
import { timeNewLegs } from "../plan/sync.js";
import { PACE_HOURS } from "../daycheck.js";
import { dayWarnings } from "../plan/facts.js";
import {
  openDayVariant, planDays, shownVariant, stopById, warnBox, tipsBox, driveMin, busyMin, fmtDur, moveItemTo,
} from "../plan/day.js";
import {
  tripDayCount, dayDate, startOfDay, stopForDay, MAX_DRAFT_ITEMS, longDriveThin, placeRefs, placesAlong, STOPS_ASK,
} from "../plan/day-brief.js";
import { draftDay, draftCopy, acceptDraft } from "../plan/day-draft.js";
import { routeNight } from "../plan/route-save.js";
import { claudeOn, restoreDay, addItemByHand, unlockForRedraft, clearRecheck } from "../plan/undo-by-hand.js";
import { renderRoute, fitPlanPoints, dayLine, routePoints } from "../plan/on-map.js";
import { renderPlan, dayStrip, dayBadge, claudeGate, emptyState } from "./overview.js";
import { scheduleLeg, scheduleItem } from "./timeline.js";
import { dragSort, placeNames } from "./route.js";
import { busy, undoToast, toast } from "../screens/toast.js";
import { listen } from "../base/tell.js";
import { dayMapLinks, MAPS_VIA, MAPS_VIA_PHONE, mapsLink } from "../plan/google-maps.js";
import { samePlaceName } from "../plan/place-names.js";
import { dayTimeline } from "../plan/timeline.js";
import { openActs } from "../screens/menus.js";

export function openPlanDay(n) {
  const ui = state.planUi; ui.day = n; renderPlan(); $("panel").scrollTop = 0; renderRoute(); renderPins();
  const plan = curPlan(), v = openDayVariant();
  if (plan && v) requestAnimationFrame(() => fitPlanPoints(dayLine(plan, v)));
}
function closePlanDay(plan) { const ui = state.planUi; ui.day = null; renderPlan(); renderRoute(); renderPins(); fitPlanPoints(routePoints(plan).map((p) => [p.lng, p.lat])); }
// One Claude field everywhere in the plan: a single line with the spark, Enter or the button sends.
export function composer(label, placeholder, btnLabel, send, primary) {
  const inp = h("input", { type: "text", maxlength: "300", placeholder, "aria-label": label });
  const go = () => send(inp.value.trim() || null);
  inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); go(); } });
  return h("div", { class: "composer" }, icon("spark"), inp, h("button", { class: "btn small" + (primary ? " primary" : ""), type: "button", onclick: go }, btnLabel));
}
export function renderPlanDay(body, plan, ui) {
  const days = planDays(plan), total = tripDayCount(plan);
  const day = days.find((d) => d.day_no === ui.day) || (ui.day >= 1 && ui.day <= total ? { day_no: ui.day, date: dayDate(plan, ui.day), variants: [] } : null);
  if (!day) { ui.day = null; renderPlan(); return; }
  const n = day.day_no, go = (k) => { const m = n + k; if (m >= 1 && m <= total) openPlanDay(m); };
  body.append(h("div", { class: "daynav" },
    h("button", { class: "iconbtn", type: "button", "aria-label": "All days", onclick: () => closePlanDay(plan) }, icon("left")),
    h("h2", { text: `Day ${n}${total ? ` of ${total}` : ""}` }),
    h("button", { class: "iconbtn", type: "button", disabled: n <= 1, "aria-label": "Previous day", onclick: () => go(-1) }, icon("up")),
    h("button", { class: "iconbtn", type: "button", disabled: n >= total, "aria-label": "Next day", onclick: () => go(1) }, icon("down"))));
  const strip = dayStrip(plan, n); if (strip) body.append(strip);
  const from = startOfDay(plan, n), fromName = from ? from.place_name || from.name : null;
  const v0 = day.variants.length ? shownVariant(day) : null, stop = v0 ? stopById(plan, v0.stop_id) : stopForDay(plan, n);
  const title = fromName && stop && !samePlaceName(fromName, stop.place_name) ? `${fromName} → ${stop.place_name}` : (stop || {}).place_name || fromName || `Day ${n}`;
  body.append(h("div", { class: "dayhead" }, dayBadge(n, day.date), h("div", { class: "k" }, h("b", { text: title }),
    h("small", {}, icon("bed"), stop ? `${stop.sleep ? stop.sleep + ", " : ""}${stop.place_name}` : "No stop for the night", !v0 ? " · not planned yet" : ""))));
  if (!v0) {
    const drafting = renderDraftBox(body, plan, day, null);
    if (!drafting && canPlan()) renderHandRow(body, plan, n, !state.sample || state.claudeOff || lsGet(LS_CLAUDE) === "hand");
    return;
  }
  const v = v0, pr = plan.trip.prefs || {};
  if (day.variants.length > 1) {
    const seg = h("div", { class: "seg", role: "group", "aria-label": "Fork: decided on the day" });
    for (const x of day.variants) seg.append(h("button", { type: "button", "aria-pressed": String(x === v), onclick: () => { ui.branch[n] = x.branch; renderPlan(); renderRoute(); renderPins(); } }, `${x.branch}: ${x.branch_label || "Option " + x.branch}`));
    body.append(seg);
  }
  renderRecheck(body, plan, day, v);
  renderStopsHint(body, plan, day, v);
  const drafting = renderDraftBox(body, plan, day, v);
  if (drafting) return;
  body.append(dayMeters(v, pr));
  const warns = dayWarnings(plan, v);
  if (warns.length) body.append(warnBox(warns));
  const line = dayTimeline(plan, v);
  if (!line.length) body.append(h("p", { class: "help", text: "Nothing planned yet." }));
  else body.append(timelineEl(plan, v, line, false));
  const maps = dayMapsBtn(plan, v); if (maps) body.append(maps);
  if (v.tips) body.append(tipsBox(v.tips));
  if (canPlan()) {
    const claude = claudeOn();
    if (claude) body.append(composer(`Ask ${aiName()} to change this day`, `Ask ${aiName()} to change this day…`, "Redo", (ask) => draftDay(n, ask, false)));
    renderHandRow(body, plan, n, false);
  }
}
// Driving against the limits, activity hours against the pace (two thin bars).
function dayMeters(v, pr) {
  const meter = (label, val, soft, hard, txt) => {
    const max = hard || soft || val || 1, pct = Math.min(100, Math.round((val / max) * 100));
    const cls = hard && val > hard ? "over" : soft && val > soft ? "warn" : "";
    return h("div", { class: "meter" }, h("span", { class: "lbl", text: label }), h("div", { class: "bar-track" }, h("div", { class: "bar-fill " + cls, style: `width:${pct}%` })), h("span", { text: txt }));
  };
  const dm = driveMin(v), bm = busyMin(v), cap = pr.pace ? PACE_HOURS[pr.pace] : null;
  return h("div", { class: "meters" },
    dm || pr.drive_normal_min ? meter("Driving", dm, pr.drive_normal_min, pr.drive_max_min, `${fmtDur(dm)}${pr.drive_normal_min ? " of " + fmtDur(pr.drive_normal_min) : ""}`) : null,
    meter("Busy", bm, cap ? cap * 60 : null, null, `${fmtDur(bm)}${cap ? ` of ${cap} h` : ""}`));
}
// The day's timeline: items with their time, the drives between them as thin connectors. Own days can be reordered
// by dragging the grip (or its arrow keys); each item's ⋯ menu has the rest.
function timelineEl(plan, v, line, ghost) {
  const ol = h("ol", { class: "tl" + (ghost ? " ghost" : "") }, line.map((e) => (e.leg ? scheduleLeg(e) : scheduleItem(v, e.item, v.items.indexOf(e.item), ghost))));
  if (!ghost && canPlan() && v.items.length > 1) dragSort(ol, "li.it", (from, to) => busy(null, () => moveItemTo(v, from, to)).then(() => { renderPlan(); renderRoute(); timeNewLegs(); }));
  return ol;
}
// Claude's draft for the open day: the ask, the rows as Claude writes them, then the draft with Accept / Discard.
// Returns true when a draft is on screen.
function renderDraftBox(body, plan, day, v) {
  if (!canPlan()) return false;
  const ui = state.planUi, d = ui.draft && ui.draft.day === day.day_no ? ui.draft : null, n = day.day_no;
  if (!state.sample) { if (!v) body.append(h("p", { class: "help", text: "Drafting needs an AI model: Claude in claude.ai or the Claude app, or your own (npm run setup)." })); return false; }
  if (!d || d.status === "error") {
    if (v && v.items.length) { if (d && d.error) body.append(h("p", { class: "help warn", text: d.error.code === "plain" ? d.error.message : draftCopy(d.error) })); return false; } // a planned day: the composer under it asks for a redo
    const box = h("div", {});
    if (!claudeGate(box, () => draftDay(n, null, false))) { body.append(box); return false; }
    if (d && d.error && (d.error.code === "rate_limited" || d.error.code === "quota_exhausted")) {
      body.append(h("section", { class: "next warn", "aria-label": `${aiName()}'s limit` }, h("span", { class: "ico", "aria-hidden": "true" }, icon("warn")),
        h("span", { class: "k" }, h("b", { text: `${aiName()} can't draft right now` }), h("small", { text: "Usage limit reached. Plan this day by hand below." })),
        h("button", { class: "btn small", type: "button", onclick: () => draftDay(n, d.asks, false) }, "Try again")));
      return false;
    }
    if (d && d.error) body.append(h("p", { class: "help warn", text: d.error.code === "plain" ? d.error.message : draftCopy(d.error) }));
    body.append(emptyState("spark", `Plan day ${n} with ${aiName()}`, "From your saved places; you check it before anything is saved."),
      composer("Wishes for this day", "Anything to include? (optional)", d ? "Try again" : [icon("spark"), "Draft"], (ask) => draftDay(n, ask || (d && d.asks), false), true));
    return false;
  }
  if (d.status === "thinking") {
    body.append(workingBox(d.before ? `${aiName()} is changing the draft` : `${aiName()} is planning day ${n}`, "Usually 20 to 40 seconds.", d),
      h("ol", { id: "draftRows", class: "tl ghost", "aria-live": "off" }, draftRowEls(d.text)));
    return true;
  }
  const r = d.result, dv = r.variant, pr = plan.trip.prefs || {};
  if (d.limited) body.append(h("p", { class: "help warn", text: `${aiName()} hit your usage limit partway: this is what it finished. Accept it and finish by hand.` }));
  if (r.summary) body.append(h("p", { class: "help", text: r.summary }));
  body.append(dayMeters(dv, pr));
  const warns = r.problems.concat(r.warnings);
  if (warns.length) body.append(warnBox(warns));
  body.append(timelineEl(plan, dv, dayTimeline(plan, dv), true));
  if (dv.tips) body.append(tipsBox(dv.tips));
  if (!d.limited) body.append(composer(`Ask ${aiName()} for a change`, "Change something: “later start”…", "Ask", (ask) => { if (ask) draftDay(n, ask, true); }));
  const accept = () => (ev) => busy(ev.currentTarget, async () => {
    const res = await acceptDraft();
    if (!res) { renderPlan(); return; } // changed on another device: the box below asks
    undoToast(`Day ${n} saved.`, async () => { await restoreDay(curPlan(), n, res.before); d.conflict = null; if (state.planUi) state.planUi.draft = d; });
    renderPlan(); renderRoute(); renderPins();
  });
  const discard = () => { ui.draft = null; renderPlan(); renderRoute(); renderPins(); };
  if (d.conflict) {
    body.append(h("section", { class: "next warn", "aria-label": "Changed on another device" }, h("span", { class: "ico", "aria-hidden": "true" }, icon("warn")),
      h("span", { class: "k" }, h("b", { text: `Day ${n} changed on your other device` }), h("small", { text: d.conflict.join(" ") + " This draft was made from the older version." }))),
      h("div", { class: "accbar" },
        state.claudeOff ? null : h("button", { class: "btn small", type: "button", onclick: () => draftDay(n, d.asks, false) }, "Redraft"),
        h("button", { class: "btn ghost small", type: "button", onclick: discard }, "Discard mine"),
        h("button", { class: "btn primary small", type: "button", onclick: accept() }, "Keep mine")));
  } else body.append(h("div", { class: "accbar" }, h("span", { class: "k", text: v && v.items.length ? "Replaces the day as planned." : "Nothing is saved until you accept." }),
    h("button", { class: "btn ghost small", type: "button", onclick: discard }, "Discard"),
    h("button", { class: "btn small", type: "button", onclick: () => draftDay(n, d.asks, false) }, "Try again"),
    h("button", { class: "btn primary small", type: "button", onclick: accept() }, "Accept")));
  return true;
}
// Claude's day as it streams: the items it has written out completely so far ({...} objects in "items").
function partialItems(text) {
  const s = String(text || ""), at = s.indexOf('"items"');
  if (at < 0) return [];
  const end = s.indexOf('"travel"', at), out = [], re = /\{[^{}]*\}/g;
  re.lastIndex = at;
  for (let m; (m = re.exec(s)) && out.length < MAX_DRAFT_ITEMS;) {
    if (end > 0 && m.index > end) break;
    let o; try { o = JSON.parse(m[0]); } catch { continue; }
    if (o && typeof o.title === "string" && o.title.trim())
      out.push({ start_time: /^\d{1,2}:\d{2}$/.test(o.start_time || "") ? o.start_time : null, minutes: Number.isFinite(Number(o.minutes)) && o.minutes != null ? Number(o.minutes) : null, title: o.title.trim() });
  }
  return out;
}
function draftRowEls(text) {
  const its = partialItems(text);
  return its.map((it) => h("li", { class: "it new" }, h("div", { class: "t", text: it.start_time || "–" }),
    h("div", { class: "body" }, h("div", { class: "ttl", text: it.title }), it.minutes ? h("div", { class: "sub" }, h("span", { text: fmtDur(it.minutes) })) : null)))
    .concat([h("li", { class: "it skel", "aria-hidden": "true" }, h("div", { class: "t" }, h("span", { class: "sk", style: "width:38px" })), h("div", { class: "body" }, h("span", { class: "sk", style: "width:70%" }), h("span", { class: "sk", style: "width:40%" })))]);
}
// The stream redraws only its rows, at most every 300 ms (a full redraw would reset scroll and focus).
let draftRowsTimer = 0;
export function paintDraftRows(d) {
  if (draftRowsTimer || typeof document === "undefined") return;
  draftRowsTimer = setTimeout(() => {
    draftRowsTimer = 0;
    const el = document.getElementById("draftRows");
    if (el && state.planUi && state.planUi.draft === d) el.replaceChildren(...draftRowEls(d.text));
  }, 300);
}
listen("draftRows", paintDraftRows);
// The model is busy with draft d: what it does, how long that takes, Stop.
export const workingBox = (title, wait, d) => h("section", { class: "working", "aria-label": `${aiName()} is working` }, icon("spark"),
  h("span", { class: "k" }, h("b", { text: title }), h("small", { text: wait })),
  h("button", { class: "btn small", type: "button", onclick: () => d.ctl && d.ctl.abort() }, "Stop"));
// A day that is mostly a drive: say so, list the saved places along the way (add by hand), and offer Claude's stops.
function renderStopsHint(body, plan, day, v) {
  const ui = state.planUi, n = day.day_no;
  if (!canPlan() || !longDriveThin(v) || (ui.draft && ui.draft.day === n)) return;
  const ref = placeRefs(plan), used = new Set(v.items.filter((i) => i.pin_id).map((i) => ref.pin(i.pin_id)));
  const all = placesAlong(plan, n, v), along = all.filter((p) => !used.has(p.id)).slice(0, 5);
  const claude = claudeOn();
  const add = (p) => (ev) => busy(ev.currentTarget, async () => { await addItemByHand(curPlan(), n, { title: p.name, minutes: null }); toast(`${p.name} added to day ${n}.`); renderPlan(); renderRoute(); renderPins(); timeNewLegs(); });
  body.append(h("section", { class: "next", "aria-label": "Mostly a drive" }, h("span", { class: "ico", "aria-hidden": "true" }, icon("car")),
    h("span", { class: "k" }, h("b", { text: "Mostly a drive" }), h("small", { text: `${fmtDur(driveMin(v))} driving, ${busyMin(v) ? fmtDur(busyMin(v)) : "nothing"} besides.` })),
    claude ? h("button", { class: "btn primary small", type: "button", onclick: () => draftDay(n, STOPS_ASK, false) }, [icon("spark"), "Find stops"]) : null));
  if (along.length) body.append(h("div", { class: "group along" }, along.map((p) => h("div", { class: "row-i" }, h("div", { class: "k" }, h("b", { text: p.name }),
    h("small", { text: [p.km_off_route ? p.km_off_route + " km off the road" : "on the way", p.verdict].filter(Boolean).join(" · ") })),
    h("button", { class: "btn small", type: "button", "aria-label": `Add ${p.name} to day ${n}`, onclick: add(p) }, "Add")))));
}
// "Re-check": a route change or real travel times moved a planned day. It stays as planned until the planner picks.
function renderRecheck(body, plan, day, v) {
  if (!v.recheck) return;
  const n = day.day_no, claude = claudeOn();
  const box = h("section", { class: "next warn", "aria-label": "Needs a look" }, h("span", { class: "ico", "aria-hidden": "true" }, icon("warn")),
    h("span", { class: "k" }, h("b", { text: `Re-check day ${n}` }), h("small", { text: v.recheck })));
  const act = (label, primary, fn) => h("button", { class: "btn small" + (primary ? " primary" : ""), type: "button", onclick: (ev) => busy(ev.currentTarget, fn) }, label);
  // The route moved the night elsewhere: follow it (and redraft), or keep the day as planned. Else (real times): redraft or fine.
  const to = day.variants.length === 1 ? routeNight(plan.stops, n) : null, moved = !!to && to.id !== v.stop_id;
  if (canPlan()) box.append(h("div", { class: "acts" }, moved
    ? [act(claude ? [icon("spark"), `Redraft for ${to.place_name}`] : `Sleep in ${to.place_name}`, true, async () => { await unlockForRedraft(curPlan(), n); openPlanDay(n); if (claude) draftDay(n, null, false); }),
      act("Keep it", false, async () => { await clearRecheck(curPlan(), n); toast(`Day ${n} stays as planned.`); renderPlan(); })]
    : [claude ? act([icon("spark"), "Redraft"], true, async () => { draftDay(n, null, false); }) : null,
      act("Looks fine", !claude, async () => { await clearRecheck(curPlan(), n); renderPlan(); })]));
  body.append(box);
}
const DURATION_PICKS = [[30, "30 min"], [60, "1 h"], [120, "2 h"], [240, "Half day"], [480, "Full day"]];
// "90", "1h30", "1:30", "2.5 h", "45 min" → minutes; null when it can't be read.
function parseDuration(s) {
  const t = String(s || "").trim().toLowerCase().replace(",", ".");
  if (!t) return null;
  let m = /^(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?|u|uur)\s*(\d{1,2})?\s*(?:m|min)?$/.exec(t);
  if (m) return Math.round(Number(m[1]) * 60 + Number(m[2] || 0));
  if ((m = /^(\d{1,2}):(\d{2})$/.exec(t))) return Number(m[1]) * 60 + Number(m[2]);
  if ((m = /^(\d+)\s*(?:m|min|mins|minutes?)?$/.exec(t))) return Number(m[1]);
  return null;
}
// Planning by hand: one row to add a saved place (or anything else) at a time, folded under "Add something".
function renderHandRow(body, plan, n, open) {
  const ui = state.planUi, known = placeNames(plan);
  const title = h("input", { type: "text", maxlength: "120", list: known.length ? "handPlaces" : null, placeholder: "A saved place or anything else", "aria-label": `Add to day ${n}` });
  const time = h("input", { type: "time", "aria-label": "Start time (optional)" });
  // How long: quick picks, or "Other" for any length ("1h30", "90", "2.5 h").
  let minutes = null;
  const other = h("input", { type: "text", inputmode: "text", maxlength: "12", placeholder: "e.g. 1h30", "aria-label": "Other length", hidden: true });
  const picks = DURATION_PICKS.map(([m, label]) => h("button", { type: "button", class: "chip", "aria-pressed": "false", onclick: (ev) => {
    const on = minutes !== m; minutes = on ? m : null; other.hidden = true; other.value = "";
    for (const b of picks.concat(otherBtn)) b.setAttribute("aria-pressed", "false");
    if (on) ev.currentTarget.setAttribute("aria-pressed", "true");
  } }, label));
  const otherBtn = h("button", { type: "button", class: "chip", "aria-pressed": "false", onclick: () => {
    minutes = null; for (const b of picks) b.setAttribute("aria-pressed", "false"); otherBtn.setAttribute("aria-pressed", "true"); other.hidden = false; other.focus();
  } }, "Other");
  const add = (ev) => busy(ev.currentTarget, async () => {
    const m = other.hidden ? minutes : parseDuration(other.value);
    if (!other.hidden && other.value.trim() && m == null) throw { code: "plain", message: "Length: e.g. 45, 1h30 or 2.5 h." };
    const it = await addItemByHand(curPlan(), n, { title: title.value, time: time.value, minutes: m });
    ui.handOpen = true; toast(`${it.title} added to day ${n}.`); renderPlan(); renderRoute(); renderPins(); focusHand(n); timeNewLegs();
  });
  title.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); add({ currentTarget: null }); } });
  body.append(h("details", { class: "fold addfold", open: open || ui.handOpen ? true : null, ontoggle: (ev) => { ui.handOpen = ev.currentTarget.open; } },
    h("summary", {}, h("span", { class: "sum" }, icon("plus"), open ? "Plan it by hand" : "Add something")),
    h("div", {}, h("div", { class: "handrow" }, title, time, h("button", { class: "btn", type: "button", onclick: add }, "Add"),
      h("div", { class: "durpick", role: "group", "aria-label": "How long (optional)" }, picks, otherBtn, other)),
      known.length ? h("datalist", { id: "handPlaces" }, known.map((x) => h("option", { value: x }))) : null)));
}
function focusHand(n) { const el = document.querySelector(`[aria-label='Add to day ${n}']`); if (el) { el.scrollIntoView({ block: "center" }); el.focus(); } }
// The day in Google Maps: a link, or a menu when it takes more than one.
function dayMapsBtn(plan, v) {
  const phone = !!window.matchMedia && matchMedia("(pointer: coarse)").matches, links = dayMapLinks(plan, v, phone ? MAPS_VIA_PHONE : MAPS_VIA);
  if (!links.some((l) => l.url)) return null;
  const inside = ["Open day in Google Maps", icon("external")];
  return h("div", { class: "actions" }, links.length === 1 ? mapsLink(links[0].url, ...inside)
    : h("button", { class: "btn", type: "button", "aria-haspopup": "dialog", onclick: (ev) => openActs(ev.currentTarget, "Open in Google Maps", links.map((l) => ({ label: l.label, sub: l.sub, icon: l.url ? "external" : null, href: l.url, off: !l.url }))) }, ...inside));
}
