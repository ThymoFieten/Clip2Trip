/** What shows when there is nothing yet, and the banner. */
import { $ } from "../base/browser.js";
import { clip } from "../base/values.js";
import { logo, h, icon } from "../base/elements.js";
import { state } from "../base/state.js";
import { mcpCopy } from "../store/problems.js";
import { tryHost } from "../store/server.js";
import { loadData } from "../store/load.js";
import { topInset } from "../map/base.js";
import { setPlacingCursor } from "../map/view.js";
import { openPanel } from "./panel.js";
import { cancelMove, saveMove } from "./place-by-hand.js";
import { toast } from "./toast.js";

export function renderEmpty() {
  const el = $("empty"); el.replaceChildren();
  let show = true;
  if (state.mode === "pending") el.append(logo(), h("h2", { text: "Connecting to Clip2Trip…" }), h("p", { text: "Looking for the server on this computer…" }));
  else if (state.mode === "none") {
    el.append(logo(), h("h2", { text: "Open in the Claude desktop app" }),
      h("p", { text: "Your reels live on your computer. Run npm run setup in the Clip2Trip folder, then open this map in the desktop app." }));
  } else if (state.loadError) {
    el.append(h("h2", { text: "Couldn't load your places" }), h("p", { text: mcpCopy(state.loadError) }),
      h("div", { class: "actions" }, h("button", { class: "btn primary", type: "button", onclick: () => loadData() }, "Try again"), h("button", { class: "btn", type: "button", onclick: () => openPanel("settings") }, "Settings")));
  } else if (state.mode === "cloud" && !state.loading && state.phoneOff && state.host !== "late" && !state.pins.length) {
    el.append(logo(), h("h2", { text: state.guest || state.planReadOnly ? "No places to see right now" : "Show map on phone is off" }),
      h("p", { text: state.guest || state.planReadOnly ? "The owner of this map has switched off sharing its places." : "Turn it on in the map's Settings on your computer to see your places here." }));
  } else if (state.mode === "cloud" && !state.loading && !state.pins.length && !state.trips.length) {
    el.append(h("h2", { text: state.host === "late" ? "Your computer isn't connected" : "No places here yet" }),
      h("p", { text: state.host === "late" ? mcpCopy({ code: "server_not_connected" }) : state.guest ? "They appear once the owner opens the map on their computer." : "Open the map once on your computer: it copies your places here." }));
    if (state.host === "late") el.append(h("div", { class: "actions" }, h("button", { class: "btn primary", type: "button", onclick: tryHost }, "Try again")));
  } else if (firstRun()) renderFirstRun(el);
  else show = false;
  el.hidden = !show;
}
// Nothing came in yet, at the owner's computer: what to do first. A public TikTok with one clear place, to try the bot with.
const SAMPLE_REEL = "https://www.tiktok.com/@beautifuldestinations/video/7387775106874952992";
const firstRun = () => state.mode === "sql" && state.host === "up" && !state.loading && !state.guest && !state.firstRunOff
  && !state.reels.length && !state.pins.length && !state.requests.length && !state.trips.length;
function renderFirstRun(el) {
  const later = h("button", { class: "btn ghost", type: "button", onclick: () => { state.firstRunOff = true; renderEmpty(); } }, "Not now");
  if (state.botReady === false) {
    el.append(logo(), h("h2", { text: "Connect your bot" }),
      h("p", { text: "Friends send reels to a bot of yours, and the places in them show up here. Run npm run setup in the Clip2Trip folder: it takes you through it." }),
      h("p", { text: "Just looking? npm run try opens a separate map with ten sample reels." }),
      h("div", { class: "actions" }, h("button", { class: "btn primary", type: "button", onclick: () => loadData() }, "Check again"), later));
    return;
  }
  const out = (href, text, cls) => h("a", { class: cls, href, target: "_blank", rel: "noopener noreferrer" }, text, icon("external"));
  const field = h("input", { type: "text", readonly: true, value: SAMPLE_REEL, "aria-label": "Link of the sample reel", onfocus: (ev) => ev.currentTarget.select() });
  const copy = h("button", { class: "btn small", type: "button", onclick: async () => {
    try { await navigator.clipboard.writeText(SAMPLE_REEL); toast("Link copied. Paste it in the chat with your bot."); }
    catch { field.focus(); field.select(); toast("Copying isn't allowed here: copy the selected link yourself."); }
  } }, "Copy link");
  const many = state.bots.length > 1;
  el.append(logo(), h("h2", { text: "Send your first reel" }),
    h("ol", {},
      h("li", { text: state.bots.length ? "Share a travel reel with " + state.bots.map((b) => "@" + b.username).join(" or ") + ", from your own account." : "Share a travel reel with your bot, from your own account." }),
      h("li", { text: "Press Update at the top of this map." })),
    h("p", { class: "tight", text: "No reel at hand? Send the bot this link:" }), h("div", { class: "linkrow" }, field, copy),
    h("p", { class: "tight" }, "Or find one: ", out("https://www.instagram.com/explore/tags/hiddengems/", "Instagram", "lnk"), " · ", out("https://www.tiktok.com/tag/hiddengems", "TikTok", "lnk")),
    h("div", { class: "actions" }, state.bots.map((b, i) => out(b.link, many ? "Open " + b.channel : "Open the chat", "btn" + (i ? "" : " primary"))), later));
}
export function renderBanner() {
  const b = $("banner"); b.replaceChildren();
  b.style.top = (topInset() + 10) + "px";
  if (state.placing) {
    const r = state.placing.reel;
    b.append(h("div", { class: "msg" }, h("b", { text: "Tap the map " }), "to place ", h("span", { text: "“" + clip(r.caption || r.note || "this reel", 50) + "”" })),
      h("button", { class: "btn small", type: "button", onclick: () => { state.placing = null; setPlacingCursor(false); renderBanner(); openPanel("inbox"); } }, "Cancel"));
    b.hidden = false;
  } else if (state.moving) {
    b.append(h("div", { class: "msg", text: "Drag the pin, or tap the map where it belongs." }),
      h("button", { class: "btn small", type: "button", onclick: cancelMove }, "Cancel"),
      h("button", { class: "btn small primary", type: "button", onclick: (ev) => saveMove(ev.currentTarget) }, "Save spot"));
    b.hidden = false;
  } else b.hidden = true;
}

