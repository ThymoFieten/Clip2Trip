/**
 * Settings, the report, and checking old pins again.
 * It also sets osmOff, osmNoted, osmWhy, baseWanted of map/base.js: fine in the page, where all files share one scope, but an
 * import can't be set. So these are named here and not imported.
 */
import { LS_LOOK, MOCK, LS_MOCK } from "../base/constants.js";
import { lsSet, $ } from "../base/browser.js";
import { h, icon } from "../base/elements.js";
import { state, tripById } from "../base/state.js";
import { PAGE_BUILD, mcpCopy, problems, API } from "../store/problems.js";
import { write, tryHost, call, apiText } from "../store/server.js";
import { loadData } from "../store/load.js";
import { PRECISIONS } from "../store/pin-changes.js";
import { aiName, aiProblem, aiLabel, onChatgptPlan } from "../reels/ai-messages.js";
import { plainName, pickCandidate, kmBetween } from "../geomatch.js";
import { geocodeRows, lookAgain } from "../reels/locate.js";
import { baseKey } from "../map/base.js";
import { isOutline, applyBaseStyle } from "../map/styles.js";
import { renderAll } from "./top-bar.js";
import { inviteRow } from "./inbox.js";
import { pinComputer, canPlan } from "../plan/store.js";
import { canKeepPlans, changedPlans, restorePlan } from "../plan/copies.js";
import { phoneCopy, phoneCopyOn, setPhoneCopy } from "../phone/pin-copy.js";
import { fmtDay } from "../plan/day.js";
import { toast, busy } from "./toast.js";
import { decideMode } from "../boot.js";

// ---------- Settings ----------
// "Improve estimated pins": looks up the pins that stand where the model guessed on OpenStreetMap (no AI). Proposes
// moves; nothing changes until "Apply".
const estimatedPins = () => state.pins.filter((p) => !p.manual && p.geo_source !== "osm" && p.country && Number.isFinite(p.lat));
const recheck = { running: false, done: 0, total: 0, moves: [], kept: 0, failed: 0, ctl: null };
async function runRecheck() {
  if (recheck.running || state.mode !== "sql") return;
  const todo = estimatedPins();
  Object.assign(recheck, { running: true, done: 0, total: todo.length, moves: [], kept: 0, failed: 0, cancelled: false });
  renderSettings();
  for (const p of todo) {
    if (recheck.cancelled) break;
    try {
      let m = null;
      for (const name of [p.place_name, plainName(p.place_name)]) if (name && !m) m = pickCandidate({ name, country: p.country, lat: p.lat, lng: p.lng, category: p.category }, await geocodeRows(name, p.country));
      if (!m) m = await lookAgain(p);
      if (m) recheck.moves.push({ pin: p, lat: m.lat, lng: m.lng, precision: m.precision, km: kmBetween(p.lat, p.lng, m.lat, m.lng), osm: m.display || m.name });
      else recheck.kept++;
    } catch (e) { recheck.failed++; console.warn("Lookup failed for", p.place_name, e); }
    recheck.done++;
    if (state.panel === "settings") renderSettings();
  }
  recheck.running = false; renderSettings();
}
async function applyRecheck() {
  const ms = recheck.moves.filter((m) => !m.skip);
  if (!ms.length) return;
  await write([{ type: "osm_moves", moves: ms.map((m) => ({ pin_id: m.pin.id, lat: m.lat, lng: m.lng, precision: PRECISIONS.includes(m.precision) ? m.precision : null })) }]);
  for (const m of ms) Object.assign(m.pin, { lat: m.lat, lng: m.lng, geo_source: "osm", precision: m.precision });
  toast(ms.length === 1 ? "Moved 1 pin to its OpenStreetMap location." : `Moved ${ms.length} pins to their OpenStreetMap locations.`);
  recheck.moves = []; recheck.total = 0; renderAll();
}
// Settings: grouped rows with short labels; the connection facts, base map, problems and report sit behind
// Troubleshooting.
export const row = (label, hint, ...right) => h("div", { class: "row-i" }, h("div", { class: "k" }, h("b", { text: label }), hint ? h("small", { text: hint }) : null), ...right);
// Empty when there is nothing to improve.
function recheckRows() {
  const out = [];
  if (recheck.running) return [row(`Checking ${recheck.done} of ${recheck.total}…`, "About a second per pin",
    h("button", { class: "btn small", type: "button", onclick: () => { recheck.cancelled = true; } }, "Stop"))];
  if (recheck.total) {
    const big = recheck.moves.filter((m) => m.km >= 0.5).sort((a, b) => b.km - a.km), take = recheck.moves.filter((m) => !m.skip).length;
    out.push(row(`${recheck.moves.length} of ${recheck.done} found on OpenStreetMap`, `${big.length} would move 500 m or more · ${recheck.kept} not found${recheck.failed ? ` · ${recheck.failed} failed` : ""}`));
    if (big.length) out.push(h("div", { class: "row-i" }, h("ul", { class: "moves", "aria-label": "Proposed moves: untick one to keep the pin" }, ...big.slice(0, 40).map((m) => h("li", {},
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: !m.skip, onchange: (ev) => { m.skip = !ev.currentTarget.checked; renderSettings(); } }),
        `${m.pin.place_name} · ${m.km < 10 ? m.km.toFixed(1) : Math.round(m.km)} km`))))));
    if (recheck.moves.length) out.push(h("div", { class: "row-i" }, h("div", { class: "k" }),
      h("button", { class: "btn small", type: "button", onclick: () => { recheck.total = 0; recheck.moves = []; renderSettings(); } }, "Discard"),
      h("button", { class: "btn primary small", type: "button", disabled: !take, onclick: (ev) => busy(ev.currentTarget, applyRecheck) }, `Apply ${take}`)));
    return out;
  }
  const n = estimatedPins().length;
  if (!n) return out;
  const what = `${n === 1 ? "1 pin stands" : n + " pins stand"} where ${aiName()} guessed. `;
  if (state.mode !== "sql") return [row("Improve estimated pins", what + "Improving them needs the Clip2Trip server on this computer")];
  return [row("Improve estimated pins", what + "This looks them up on OpenStreetMap, without AI, and shows what would move. Nothing moves until you press Apply",
    h("button", { class: "btn small", type: "button", onclick: () => runRecheck() }, "Look up"))];
}
// Appearance: the choice is this browser's own. The map follows (see wireMap).
function setLook(v) {
  lsSet(LS_LOOK, v);
  if (v) document.documentElement.dataset.look = v; else delete document.documentElement.dataset.look;
}
function lookRow() {
  const seg = h("div", { class: "seg look", role: "group", "aria-label": "Appearance" }, ...[["Auto", null], ["Light", "light"], ["Dark", "dark"]].map(([label, v]) =>
    h("button", { type: "button", "aria-pressed": String((document.documentElement.dataset.look || null) === v), onclick: (ev) => {
      setLook(v);
      for (const b of seg.children) b.setAttribute("aria-pressed", String(b === ev.currentTarget));
    } }, label)));
  const r = row("Light or dark", "Auto follows your device or the Claude app", seg);
  r.classList.add("wrap");
  return r;
}
export function renderSettings() {
  const body = $("panelBody"); body.replaceChildren();
  $("panelEyebrow").textContent = "Settings";
  const source = { sql: onPhone() ? "Your computer" : "This computer", mock: "Sample data", cloud: "Saved copy", none: "Not connected", pending: "Connecting…" }[state.mode];
  const data = h("div", { class: "group" },
    row("Places", state.mode === "cloud" ? (state.pinCopyAt ? `Copied from ${pinComputer()} on ${fmtDay(new Date(state.pinCopyAt).toISOString().slice(0, 10))}. ` : "") + "Pins change only there" : null, h("span", { class: "v", text: source }),
      h("button", { class: "btn small", type: "button", onclick: () => (state.host === "late" ? tryHost() : loadData()) }, state.host === "late" ? "Connect" : "Reload")));
  if (MOCK) {
    const cb = h("input", { id: "mockMode", class: "switch", type: "checkbox", role: "switch", checked: state.mode === "mock", "aria-label": "Use sample data" });
    cb.addEventListener("change", () => { lsSet(LS_MOCK, cb.checked ? "1" : "0"); decideMode(); loadData(); });
    data.append(row("Sample data", "Local dev build only", cb));
  }
  body.append(h("h2", { class: "sr", text: "Settings" }), h("div", { class: "gh", text: "Data" }), data);
  body.append(h("div", { class: "gh", text: "Appearance" }), h("div", { class: "group" }, lookRow()));
  const inv = inviteRow();
  if (inv) body.append(h("div", { class: "gh", text: "People" }), h("div", { class: "group" }, inv));
  const phone = phoneRows();
  if (phone) body.append(h("div", { class: "gh", text: "Phone" }), h("div", { class: "group" }, ...phone));
  if (state.capsResolved) body.append(h("div", { class: "gh", text: "AI" }), h("div", { class: "group" }, ...[aiRow()].flat()));
  const pins = state.mode !== "cloud" ? recheckRows() : [];
  if (pins.length) body.append(h("div", { class: "gh", text: "Pins" }), h("div", { class: "group" }, ...pins));
  if (canKeepPlans()) body.append(h("div", { class: "gh", text: "Trip plans" }), h("div", { class: "group" }, ...planCopyRows()));
  body.append(h("div", { class: "gh", text: "Help" }), h("div", { class: "group" }, mapStatusSection()));
}
// The copies of the trip plans on this computer (see Plan copies): make one now, put one back.
function planCopyRows() {
  const list = state.planCopies || [], ui = settingsUi, day = (c) => fmtDay(String(c.at).slice(0, 10));
  const draw = () => { if (state.panel === "settings") renderSettings(); };
  const now = (ev) => busy(ev.currentTarget, async () => {
    const plans = await changedPlans();
    if (plans.length) { await write([{ type: "keep_plans", plans }]); await loadData(); }
    toast(plans.length ? `Copied ${plans.length} ${plans.length === 1 ? "trip" : "trips"} to this computer.` : "The copies are up to date."); draw();
  });
  const out = [row("Copy on this computer", (list.length ? `Newest: ${day(list[0])}. ` : "No copy yet. ") + "Update makes one too",
    h("button", { class: "btn small", type: "button", onclick: now }, "Copy now"))];
  if (!list.length) return out;
  out.push(h("details", { class: "mapstatus", open: ui.plans || undefined, ontoggle: (ev) => { ui.plans = ev.currentTarget.open; } }, h("summary", {}, h("span", { text: "Put a copy back" })),
    h("div", { class: "inner" }, ...list.flatMap((c) => {
      const there = tripById(c.id), name = `${c.name} · ${day(c)}`;
      if (ui.putBack !== c.key) return [row(name, there ? null : "This trip is deleted", h("button", { class: "btn small", type: "button", "aria-label": `Put back ${name}`, onclick: () => { ui.putBack = c.key; draw(); } }, "Put back"))];
      const go = (ev) => busy(ev.currentTarget, async () => { await restorePlan(c.key); ui.putBack = null; toast(`${c.name} is back as it was on ${day(c)}.`); renderAll(); draw(); });
      return [h("div", { class: "confirm" }, h("b", { text: `Put back ${name}?` }), h("p", { class: "help", text: there ? `Replaces ${c.name} as it is now, with all its days, by this copy. This can't be undone.` : `Brings ${c.name} back as it was on ${day(c)}.` }),
        h("div", { class: "actions" }, h("button", { class: "btn primary small", type: "button", onclick: go }, there ? "Replace it" : "Bring it back"), h("button", { class: "btn small", type: "button", onclick: () => { ui.putBack = null; draw(); } }, "Cancel")))];
    }))));
  return out;
}
// "Show map on phone". claude.ai: the computer copies places and street map into the page's storage, which the Claude
// app on a phone reads (on unless switched off). npm start: the computer lets phones on its Wi-Fi (or Tailscale
// network) open this same map (off until switched on; lib/web/phone.ts).
const onPhone = () => !!(window.claude && window.claude.onPhone);
const phoneUi = { info: null, asked: false, error: "", busy: false, link: 0 };
function phoneRows() {
  if (onPhone()) return [row("Connected to your computer", "Works while npm start runs there and this phone is on the same Wi-Fi or Tailscale network")];
  const direct = window.claude && window.claude.standalone ? window.claude.phone : null;
  const toggle = (checked, disabled, change) => {
    const cb = h("input", { id: "phoneSwitch", class: "switch", type: "checkbox", role: "switch", checked, disabled, "aria-label": "Show map on phone" });
    cb.addEventListener("change", () => change(cb.checked)); return cb;
  };
  const draw = () => { if (state.panel === "settings") { const had = document.activeElement && document.activeElement.id === "phoneSwitch"; renderSettings(); if (had || phoneUi.refocus) { const b = $("phoneSwitch"); if (b && !b.disabled) { b.focus(); phoneUi.refocus = false; } } } };
  if (direct) {
    const ask = (p) => p.then((i) => { phoneUi.info = i; phoneUi.error = ""; }, (e) => { phoneUi.error = (e && e.message) || "No answer"; }).finally(() => { phoneUi.busy = false; draw(); });
    if (!phoneUi.asked) { phoneUi.asked = true; ask(direct.get()); }
    const i = phoneUi.info, out = [row("Show map on phone", i && i.on ? "Phones that scanned the code can open and change this map while npm start runs" : "Open this map on a phone on the same Wi-Fi",
      toggle(!!(i && i.on), phoneUi.busy || !i, (on) => { phoneUi.busy = phoneUi.refocus = true; phoneUi.link = 0; phoneUi.info = { ...i, on }; draw(); ask(direct.set(on)); }))];
    const err = phoneUi.error || (i && i.on && !phoneUi.busy && i.error);
    if (err) out.push(row("Phones can't connect yet", err, h("button", { class: "btn small", type: "button", onclick: () => ask(direct.get()) }, "Check again")));
    if (i && i.on && i.links && i.links.length) out.push(phoneCode(i.links, draw));
    return out;
  }
  if (state.mode !== "sql" || state.host !== "up" || !state.db || state.db.mock || !canPlan()) return null;
  if (phoneCopy.on === null) phoneCopyOn().then(draw, () => {});
  const on = phoneCopy.on !== false, t = phoneCopy.tiles;
  return [row("Show map on phone", phoneCopy.left ? `Removing the copy: ${phoneCopy.left} pieces left. Keep the map open` : on
    ? "Open this map from Artifacts in the Claude app on your phone. It shows a copy, also with this computer off. Whoever you share this map with sees the places, captions and names too" + (t ? `. Street map: ${t.have} of ${t.want} pieces copied` : "")
    : "Off: your phone, and friends you shared this map with, see no places. Trip plans stay visible",
    toggle(on, phoneCopy.on === null || phoneCopy.busy, (v) => { phoneUi.refocus = true; setPhoneCopy(v).finally(draw); draw(); }))];
}
// The code to scan, with a choice when the phone could come in two ways.
function phoneCode(links, draw) {
  const l = links[Math.min(phoneUi.link, links.length - 1)];
  const label = (x) => (x.kind === "tailscale" ? "Anywhere (Tailscale)" : links.filter((y) => y.kind === "wifi").length > 1 ? "Wi-Fi " + x.address : "Same Wi-Fi");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.setAttribute("viewBox", `-3 -3 ${l.qr.size + 6} ${l.qr.size + 6}`); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "QR code that opens the map on a phone");
  svg.setAttribute("shape-rendering", "crispEdges"); path.setAttribute("d", l.qr.path); svg.append(path);
  const copy = (ev) => busy(ev.currentTarget, async () => {
    try { await navigator.clipboard.writeText(l.url); toast("Link copied. Anyone on your network who has it can open the map."); }
    catch { toast("Copying isn't allowed here: scan the code instead."); }
  });
  return h("div", { class: "row-i phonecode" },
    links.length > 1 ? h("div", { class: "seg", role: "group", "aria-label": "How the phone connects" }, ...links.map((x, k) =>
      h("button", { type: "button", "aria-pressed": String(x === l), onclick: () => { phoneUi.link = k; draw(); } }, label(x)))) : "",
    svg,
    h("p", { class: "help", text: l.kind === "tailscale" ? "Scan with your phone's camera. Tailscale must be on, on the phone and here." : "Scan with your phone's camera, on the same Wi-Fi. If Windows asks about Node.js, allow it." }),
    h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", onclick: copy }, "Copy link")),
    h("details", {}, h("summary", { text: links.some((x) => x.kind === "tailscale") ? "Not working?" : "Not working, or away from home?" }), h("ul", { class: "help" },
      h("li", { text: "The computer must be on and awake, with npm start running." }),
      h("li", { text: "Windows often marks home Wi-Fi as “public” and then blocks this. In Windows Settings → Network & internet → Wi-Fi → your network, choose Private network, and allow Node.js on private networks in the firewall." }),
      h("li", { text: "Guest, hotel and campus Wi-Fi often keep devices apart. Use your own Wi-Fi, or Tailscale." }),
      links.some((x) => x.kind === "tailscale") ? "" : h("li", { text: "Away from home: install Tailscale (free for personal use) on this computer and the phone, sign in to the same account, and reload this map. A second code appears here." }),
      h("li", { text: "Use a Wi-Fi you trust: the connection itself isn't encrypted. Switching this off disconnects every phone." }))));
}
// Why reels go to the model without their frames, in a few words (also in Copy report).
export function imagesWhy() {
  if (state.imagesOff) return "the model refused images earlier in this view";
  if (!state.sampleLimits) return "this view didn't say what it accepts";
  const i = state.sampleLimits.images;
  if (!i) return "this view can't send images";
  if (!Array.isArray(i.mediaTypes) || !i.mediaTypes.includes("image/jpeg")) return "this view takes no JPEG images";
  if (!i.maxCount) return "this view allows 0 images";
  return "the contact sheets couldn't be made";
}
// Which model reads the reels and drafts the plan: Claude in claude.ai, or the one set up in .env (npm start).
function aiRow() {
  const p = state.sample && state.sample.provider, frames = state.sampleLimits && state.sampleLimits.images && !state.imagesOff;
  const what = !state.sample ? "Not available in this view"
    : aiProblem() || (p && p.models && p.models.quick !== p.models.default ? `First read by ${p.models.quick}. ` : p ? "" : "On your Claude plan. ") + (frames ? "Reads the frames" : "Reads the text only");
  const name = row("Model", what, h("span", { class: "v", text: p ? aiLabel() : state.sample ? "Claude" : "None" }));
  if (!onChatgptPlan()) return name;
  return [name, row("Using ChatGPT plan", "See and limit what Clip2Trip uses of it.",
    h("a", { class: "btn small", href: "https://chatgpt.com/settings/usage", target: "_blank", rel: "noopener noreferrer" }, "Manage usage", icon("external")))];
}
// Map status: which base map is shown and why, a retry for the street map, what went wrong since the page opened,
// and Copy report (page facts + problems + the server's version and newest log lines, secrets removed by the server).
function baseMapText() {
  if (isOutline()) {
    if (osmOff) return "Outlines: the street map didn't load" + (osmWhy ? ` (${osmWhy})` : "");
    if (state.mode === "mock") return "Outlines (sample data)";
    if (state.mode === "sql") return "Outlines for now: the street map is loading";
    return "Outlines (the computer copies a better map here while the map is open on it)";
  }
  if (baseKey.startsWith("copy")) return "Map copied by the computer: towns and main roads around the pins (OpenStreetMap)";
  return "Street map (OpenStreetMap)";
}
function retryStreetMap() {
  osmOff = false; osmNoted = false; osmWhy = ""; baseWanted = "";
  toast("Loading the street map…");
  applyBaseStyle().finally(() => { if (state.panel === "settings") renderSettings(); });
}
// UTC like the report's first line, and the page that saw it (problems are kept a day, across republishes).
function problemLine(p) { return `${p.t.toISOString().slice(0, 19).replace("T", " ")}Z${p.page !== PAGE_BUILD ? " (page " + (p.page || "older") + ")" : ""} ${p.where}${p.code ? " [" + p.code + "]" : ""}: ${p.msg}${p.n > 1 ? ` (×${p.n})` : ""}`; }
async function buildReport() {
  const lines = [
    "Clip2Trip map report " + new Date().toISOString(),
    "page: " + PAGE_BUILD + ", data: " + state.mode + ", server: " + (state.mcp ? state.host || "not tried" : "no tools") + ", Claude: " + (state.sample ? (aiLabel() === "Claude" ? "yes" : aiLabel()) : "no") + ", runtime: " + (window.claude && window.claude.standalone ? "standalone" : "claude.ai") + ", storage: " + (state.db ? "yes" : "no"),
    "base map: " + baseMapText(),
    "images: " + (state.sampleLimits && state.sampleLimits.images && !state.imagesOff ? "yes, " + JSON.stringify(state.sampleLimits.images) : "no (" + imagesWhy() + ")"),
    "places: " + state.pins.length + " pins, " + state.reels.length + " reels" + (state.loadError ? ", load error: " + mcpCopy(state.loadError) : ""),
    "browser: " + navigator.userAgent + ", " + innerWidth + "x" + innerHeight,
    "",
    "Problems in the last day (" + problems.length + "):",
    ...(problems.length ? problems.map(problemLine) : ["none"]),
    "",
  ];
  if (state.mode === "sql") {
    try {
      const i = await call("server_info", {}, true);
      if (Array.isArray(i.channels)) lines.push("Channels: " + i.channels.join(", "));
      lines.push("Server: " + (i.version || "?") + ", node " + (i.node || "?") + (i.extension ? ", desktop extension" : ", from the repo") +
        ", yt-dlp " + (i.ytdlp || "not found") + ", bot login " + (i.bot_login ? "yes" : "no") +
        (i.token_days_left != null ? " (" + i.token_days_left + " days left)" : "") + ", started " + (i.started_at || "?"));
      lines.push("database: " + (i.database || "?") + ", folder: " + (i.folder || "?"), "", "Server log (newest last):", ...(Array.isArray(i.log) ? i.log.map(String) : []));
    } catch (e) {
      lines.push("Server info: " + (e && (e.code === "old_server" || e.code === "not_in_manifest") ? "not available: this Clip2Trip server has no server_info yet (install the newest clip2trip extension, quit and reopen the Claude app)" : mcpCopy(e)) + (e && e.code ? " [" + e.code + "]" : ""));
    }
  } else lines.push("Server info: not connected here");
  return lines.join("\n");
}
const report = { text: "", busy: false };
const settingsUi = { trouble: false };
function mapStatusSection() {
  const n = problems.length;
  const d = h("details", { class: "mapstatus", open: settingsUi.trouble || report.shown || undefined, ontoggle: (ev) => { settingsUi.trouble = ev.currentTarget.open; } },
    h("summary", {}, h("span", { text: "Troubleshooting" }), n ? h("span", { class: "tag warn", text: `${n} ${n === 1 ? "problem" : "problems"}` }) : null));
  const inner = h("div", { class: "inner" });
  inner.append(h("dl", { class: "facts" },
    h("dt", { text: "Base map" }), h("dd", { text: baseMapText() }),
    h("dt", { text: "Server" }), h("dd", { text: state.capsResolved ? (state.host === "up" ? "Connected" + (state.api !== API ? ". " + apiText() : "") : state.host === "late" ? "Not connected yet" : "Not here (desktop app only)") : "Checking…" }),
    h("dt", { text: aiName() }), h("dd", { text: state.capsResolved ? (state.sample ? (state.sampleLimits && state.sampleLimits.images && !state.imagesOff ? "Ready, with frames" : "Ready, text only") : "Not here") : "Checking…" }),
    h("dt", { text: "Trips" }), h("dd", { text: state.db ? (state.planReadOnly ? "Page storage, view only" : "Page storage, every device") : "No storage here" })));
  if (osmOff && state.mode === "sql") inner.append(h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", onclick: retryStreetMap }, "Load street map")));
  const recent = problems.slice(-5).reverse();
  inner.append(h("p", { class: "help", text: n ? `Problems since this page opened: ${n}${n > 5 ? " (newest 5)" : ""}` : "No problems since this page opened." }));
  if (recent.length) inner.append(h("ul", { class: "problems" }, recent.map((p) => h("li", { text: problemLine(p) }))));
  const copy = async (ev) => {
    const btn = ev.currentTarget; btn.disabled = true; report.busy = true;
    try {
      report.text = await buildReport();
      try { await navigator.clipboard.writeText(report.text); toast("Report copied. Paste it into an issue or a chat."); report.shown = false; }
      catch { report.shown = true; toast("Copying isn't allowed here: select the report below and copy it."); }
    } finally { report.busy = false; if (state.panel === "settings") renderSettings(); }
  };
  inner.append(h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", disabled: report.busy, onclick: copy }, report.busy ? "Making report…" : "Copy report")),
    h("p", { class: "help", text: "No tokens or passwords; it can name accounts and places." }));
  if (report.shown && report.text) {
    const ta = h("textarea", { class: "report", readonly: true, rows: 10 }); ta.value = report.text;
    inner.append(ta); setTimeout(() => { ta.focus(); ta.select(); }, 0);
  }
  d.append(inner);
  return d;
}

