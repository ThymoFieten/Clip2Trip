/** The inbox: reels that need something, and people who want to join. */
import { MAX_PEOPLE } from "../base/constants.js";
import { $ } from "../base/browser.js";
import { clip } from "../base/values.js";
import { h, icon } from "../base/elements.js";
import { fmtDate } from "../base/dates-ids.js";
import { inboxReels, toProcess, state, senderName, pinsForReel, userById, pinForReel } from "../base/state.js";
import { joinRequests, requester } from "../base/rows.js";
import { outbox } from "../store/outbox.js";
import { opSetStatus, opAcceptHint } from "../store/pin-changes.js";
import { linkRequest, acceptRequest, setRequestStatus } from "../store/people-trips.js";
import { aiName, aiProblem } from "../reels/ai-messages.js";
import { evidenceText } from "../reels/locate.js";
import { thinMedia, thinMediaText } from "../reels/media.js";
import { jobText, processNew } from "../reels/process.js";
import { renderAll } from "./top-bar.js";
import { igAnchor, openCard } from "./place-card.js";
import { startPlacing, opTellWhere } from "./place-by-hand.js";
import { imagesWhy, row, renderSettings } from "./settings.js";
import { busy, toast } from "./toast.js";
import { redownloadBtn } from "./update.js";
import { runUpdate } from "./update.js";

// ---------- Inbox ----------
export function renderInbox() {
  const body = $("panelBody"); body.replaceChildren();
  $("panelEyebrow").textContent = "Inbox";
  const items = inboxReels(), n = toProcess().length, job = state.job;
  const proc = h("div", { class: "proc", id: "procBox" });
  if (job) {
    const pct = Math.round((job.done / job.total) * 100);
    proc.append(h("div", { class: "row" }, h("span", { class: "prog", id: "jobProg", text: `${Math.min(job.done + 1, job.total)}/${job.total}` }),
      h("span", { class: "muted", id: "jobWho", text: job.current ? `Reading ${job.current.kind === "ig_post" ? "post" : "reel"} from ${senderName(job.current)}…` : "Working…" }),
      h("span", { style: "flex:1" }), h("button", { class: "btn small", type: "button", onclick: (ev) => { job.cancelled = true; for (const one of [job.one, ...(job.reading ? job.reading.values() : [])]) if (one && one.ctl) one.ctl.abort(); ev.currentTarget.disabled = true; } }, "Cancel")),
      h("div", { class: "bar-track" }, h("div", { class: "bar-fill", id: "jobBar", style: `width:${pct}%` })),
      h("div", { class: "stream", id: "jobStream", text: jobText(job).slice(-400) || "Thinking…" }));
  } else if (n && state.sample && (state.procStarting || state.updating)) {
    // Decision A: during an Update the reels are read without a second click, so no Process button here.
    proc.append(h("p", { class: "help", id: "procWait", text: state.procStarting
      ? "Starting…"
      : `${aiName()} reads ${n === 1 ? "the new reel" : `the ${n} new reels`} as part of this Update.` }));
  } else {
    const can = !!state.sample && !aiProblem() && (state.mode === "sql" || state.mode === "mock");
    const label = !n ? "All read" : can ? `Process ${n} ${n === 1 ? "reel" : "reels"}` : `${n} to process`;
    if (n && aiProblem()) proc.append(h("div", { class: "note-box warn", id: "aiProblem" }, h("b", { text: "No API key yet" }), h("p", { text: aiProblem() })));
    proc.append(h("div", { class: "row" }, h("div", { class: "k" }, h("b", { text: n ? `${n} new ${n === 1 ? "reel" : "reels"}` : "Nothing new" }),
      h("small", { class: "muted", text: !n ? "DM reels to the bot, then Update." : !state.sample ? (state.capsResolved ? "Claude runs only on claude.ai" : "Checking for Claude…") : state.sample.provider ? `${aiName()} pins them · 1 or 2 requests each` : "Claude pins them · 1 request each on your plan" })),
      h("span", { style: "flex:1" }), h("button", { class: "btn" + (n && can ? " primary" : ""), type: "button", id: "processBtn", disabled: !n || !can, onclick: processNew }, icon("spark"), label)));
    if (state.mode === "sql" && (n || job)) proc.append(h("p", { class: "help", text: "Saves every 5 reels." }));
    // Read but not on the computer yet (the outbox): it goes with the next click or Update, nothing to do for it.
    if (state.mode === "sql" && outbox.size) proc.append(h("p", { class: "help", id: "outboxNote", text: `${outbox.size} read ${outbox.size === 1 ? "reel is" : "reels are"} on the map and saved to your computer with your next click.` }));
    const lj = state.lastJob;
    if (lj) proc.append(h("p", { class: "help", text: `Last run: ${lj.stats.placed} placed` + (lj.stats.places > lj.stats.placed ? ` (${lj.stats.places} places)` : "") + `, ${lj.stats.unplaced} need a spot, ${lj.stats.error} failed.` + (lj.stats.haiku + lj.stats.full ? ` Answers: ${lj.stats.haiku} by ${state.sample && state.sample.provider ? state.sample.provider.models.quick : "Haiku"}${state.sampleLimits && state.sampleLimits.singleModel ? "" : `, ${lj.stats.full} by ${state.sample && state.sample.provider ? state.sample.provider.models.default : "the default model"}`}${lj.stats.retried ? ` (${lj.stats.retried} reel${lj.stats.retried === 1 ? "" : "s"} retried)` : ""}.` : "") + (lj.stats.cut ? ` ${lj.stats.cut} long reel${lj.stats.cut === 1 ? "" : "s"} could not be read to the end: places may be missing.` : "") + (lj.stats.noFrames ? ` ${lj.stats.noFrames} reel${lj.stats.noFrames === 1 ? " was" : "s were"} read without ${lj.stats.noFrames === 1 ? "its" : "their"} frames (${imagesWhy()}): places shown only on screen were missed.` : "") + (lj.message ? " " + lj.message : "") }));
  }
  body.append(proc);
  const reqs = joinRequests();
  // In the order they need you: the queue under its Process button, then places to fix, then the rest.
  const groups = [
    ["Waiting to process", items.filter((r) => r.status === "new" && r.kind !== "note" && !(job && job.current && job.current.id === r.id))],
    [state.updating ? "Downloading" : "Not downloaded yet: press Update", items.filter((r) => r.status === "processing")],
    ["Need a spot", items.filter((r) => r.status === "unplaced" || (r.kind === "note" && r.status !== "processing"))],
    ["Failed", items.filter((r) => r.status === "error" && r.kind !== "note")],
    ["Want to join", reqs],
    ["Posts the bot can't open", items.filter((r) => r.kind === "unsupported")],
  ];
  let any = false;
  for (const [title, list] of groups) {
    if (!list.length) continue; any = true;
    body.append(h("h3", { text: `${title} · ${list.length}` }), h("div", { class: "items" }, list.map((r) => (list === reqs ? requestItem(r) : r.kind === "unsupported" ? postItem(r) : inboxItem(r)))));
  }
  if (reqs.length) any = true;
  if (!any) body.append(h("div", { class: "caught" }, h("b", { text: "All caught up" }), h("p", { class: "help", text: state.mode === "sql" || state.mode === "mock" ? "New reels show up here after Update." : "Open the map in the Claude desktop app to see your reels." })));
  // Skipped reels (not notes merged into a reel): can go back to the inbox.
  const skipped = state.reels.filter((r) => r.status === "skipped" && r.kind !== "note" && r.kind !== "unsupported" && !pinsForReel(r.id).length);
  if (skipped.length) {
    const ui = state.inboxUi || (state.inboxUi = {});
    body.append(h("div", { class: "actions", style: "margin-top:16px" }, h("button", { class: "btn small", type: "button", "aria-expanded": String(!!ui.showSkipped),
      onclick: () => { ui.showSkipped = !ui.showSkipped; renderInbox(); } }, `${ui.showSkipped ? "Hide" : "Show"} skipped · ${skipped.length}`)));
    if (ui.showSkipped) body.append(h("div", { class: "items" }, skipped.map(skippedItem)));
  }
  ignoredSection(body);
  const invite = inviteRow();
  if (invite) body.append(h("div", { class: "group", style: "margin-top:16px" }, invite));
}
// Invite someone: a message to send them, with the link that opens a chat with the bot. They tell the bot their name and
// then show up under "Want to join". Only the owner's computer knows the bot, so not in the copy or for people looking along.
const invite = { shown: false };
function inviteText() {
  const links = state.bots.map((b) => `${state.bots.length > 1 ? b.channel + ": " : ""}${b.link} (@${b.username})`);
  return `Found a nice place? Share the reel or TikTok with my travel bot: it puts the places on a map, ready to plan our next trip.\n\n${links.join("\n")}\n\nOpen the link and send it a reel or TikTok. The bot then asks your first name (that can take a while: it only answers when my computer is on), and I let you in.`;
}
export function inviteRow() {
  if (!state.bots.length) return null;
  if (state.users.length >= MAX_PEOPLE) return row("Invite someone", `The map is full: it has room for ${MAX_PEOPLE} people.`);
  const copy = (ev) => busy(ev.currentTarget, async () => {
    try { await navigator.clipboard.writeText(inviteText()); toast("Invite copied. Paste it in a chat with your friend."); invite.shown = false; }
    catch { invite.shown = true; toast("Copying isn't allowed here: select the invite and copy it."); if (state.panel === "settings") renderSettings(); else renderInbox(); }
  });
  const r = row("Invite someone", "They share reels and TikToks with " + state.bots.map((b) => "@" + b.username).join(" or ") + ", you let them in from the inbox. " +
    (window.claude && window.claude.standalone ? "This does not let them see the map." : "Seeing the map is separate: share this page with them for that."),
    h("button", { class: "btn small", type: "button", onclick: copy }, "Copy invite"));
  if (!invite.shown) return r;
  const ta = h("textarea", { class: "report", readonly: true, rows: 7, "aria-label": "The invite" }); ta.value = inviteText();
  return h("div", {}, r, ta);
}
// Someone who DMed the bot: name them and let them in, or ignore them (their DMs are then never reported again).
function requestItem(r) {
  const id = "join-" + r.igsid;
  const input = h("input", { id, type: "text", value: r.name || "", placeholder: "Their name on the map", autocomplete: "off", maxlength: "40" });
  const who = requester(r);
  const nameBox = h("div", { class: "field" }, h("label", { for: id }, "Name"), input);
  // Someone can write from two channels: then this is not a new person but another account of one already here.
  const same = state.users.length ? h("select", { id: id + "-who", onchange: () => { nameBox.hidden = !!same.value; } },
    h("option", { value: "" }, "Someone new"), state.users.map((u) => h("option", { value: u.id }, "Same person as " + u.name))) : null;
  return h("div", { class: "item" },
    h("div", { class: "top-line" }, h("span", { class: "pill new", text: "Join" }), h("span", { text: who }), r.first_at ? h("span", { text: fmtDate(r.first_at) }) : null),
    h("div", { class: "text", text: r.name ? `Says their name is ${r.name}.${state.users.some((u) => u.name.toLowerCase() === r.name.toLowerCase()) ? ` There is already a ${r.name} here: pick them below if it is the same person.` : ""}` : r.asked === false ? "No name yet. The bot couldn't ask: their message is too old." : r.asked ? "No name yet. The bot asked them for it." : "No name yet." }),
    h("form", { class: "form tell", onsubmit: (ev) => { ev.preventDefault();
        busy(ev.submitter || null, async () => {
          const to = same && same.value ? userById(same.value) : null;
          if (to) { await linkRequest(r, to.id); toast(`${who} is ${to.name} from now on. Fetching what they sent…`); }
          else { await acceptRequest(r, input.value); toast(`${clip(input.value.trim(), 40)} is in. Fetching what they sent…`); }
          renderAll(); runUpdate(); }); } },
      same ? h("div", { class: "field" }, h("label", { for: id + "-who" }, "Who is this?"), same) : null,
      nameBox,
      h("div", { class: "row" },
        h("button", { class: "btn small primary", type: "submit" }, "Accept"),
        h("button", { class: "btn small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { await setRequestStatus(r, "ignored"); toast(`Ignoring ${who}.`); renderAll(); }) }, "Ignore"))));
}
function ignoredSection(body) {
  const list = state.requests.filter((r) => r.status === "ignored");
  if (!list.length) return;
  const ui = state.inboxUi || (state.inboxUi = {});
  body.append(h("div", { class: "actions", style: "margin-top:8px" }, h("button", { class: "btn small", type: "button", "aria-expanded": String(!!ui.showIgnored),
    onclick: () => { ui.showIgnored = !ui.showIgnored; renderInbox(); } }, `${ui.showIgnored ? "Hide" : "Show"} ignored people · ${list.length}`)));
  if (ui.showIgnored) body.append(h("div", { class: "items" }, list.map((r) => h("div", { class: "item" },
    h("div", { class: "top-line" }, h("span", { class: "pill skipped", text: "Ignored" }), h("span", { text: requester(r) }), r.name ? h("span", { text: r.name }) : null),
    h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { await setRequestStatus(r, "new"); renderAll(); }) }, "Bring back"))))));
}
// A skipped reel: "Back to inbox" makes it unplaced (its frames are gone), so it can be placed or told where.
function skippedItem(r) {
  return h("div", { class: "item" },
    h("div", { class: "top-line" }, h("span", { class: "pill skipped", text: "Skipped" }), h("span", { text: `${r.kind === "ig_post" ? "Post" : "Reel"} from ${senderName(r)}` }), r.received_at ? h("span", { text: fmtDate(r.received_at) }) : null),
    h("div", { class: "text", text: r.caption || r.note || "(no caption)" }),
    r.permalink ? igAnchor(r, "iglink") : null,
    h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => {
      await opSetStatus(r, "unplaced", `Brought back from Skipped: place it, or tell ${aiName()} where`); toast("Back in the inbox."); renderAll(); }) }, "Back to inbox")));
}
// A shared post: Instagram's API gives nothing for it, so it needs its link. The bot asks within a day; older ones
// (or a failed send) are listed so you can ask the person yourself. Skip hides it.
function postItem(r) {
  const who = senderName(r);
  return h("div", { class: "item" },
    h("div", { class: "top-line" }, h("span", { class: "pill note", text: "Post" }), h("span", { text: `Post from ${who}` }), r.received_at ? h("span", { text: fmtDate(r.received_at) }) : null),
    h("div", { class: "text", text: r.asked
      ? `Asked ${who} for the link. It comes in with the next Update.`
      : `Too old for the bot to reply. Ask ${who} to send the link (Share → Copy link).` }),
    h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => {
      await opSetStatus(r, "skipped", r.error); toast("Skipped."); renderAll(); }) }, "Skip")));
}
function inboxItem(r) {
  const hint = pinForReel(r.id), nHints = pinsForReel(r.id).length;
  const isNote = r.kind === "note";
  const pillCls = isNote ? "note" : r.status;
  let queueTell = null;
  const pillTxt = isNote ? "Note" : { new: "New", unplaced: "No spot", error: "Failed", processing: "Downloading" }[r.status] || r.status;
  // One line of who/when (Instagram link at its end), the caption (2 lines), and at most one reason line: the most
  // useful of guess, error, thin media, note. The rest is on the reel's card.
  const why = hint && r.status === "unplaced" ? { text: `Best guess: ${hint.place_name}${nHints > 1 ? ` +${nHints - 1} more` : ""}${hint.evidence ? ` (${evidenceText(hint)})` : ""}` }
    : r.error ? { text: r.error, err: r.status === "error" }
    : thinMedia(r) && r.status !== "processing" ? { text: thinMediaText(r) }
    : !isNote && r.note ? { text: "Note: " + clip(r.note, 200) } : null;
  const el = h("div", { class: "item" },
    h("div", { class: "top-line" }, h("span", { class: "pill " + pillCls, text: pillTxt }), h("span", { class: "who", text: `${r.kind === "ig_post" ? "Post" : isNote ? "Message" : "Reel"} from ${senderName(r)}` }),
      r.received_at ? h("span", { text: fmtDate(r.received_at) }) : null, r.permalink ? igAnchor(r, "iglink short") : null),
    h("div", { class: "text", text: isNote ? r.note || "(empty note)" : r.caption || "(no caption)" }),
    why ? h("div", { class: "why" + (why.err ? " err" : ""), title: why.text, text: why.text }) : null);
  const acts = h("div", { class: "actions" });
  const skip = (label) => h("button", { class: "btn small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { await opSetStatus(r, "skipped", null); renderAll(); }) }, label);
  if (r.status === "unplaced" || isNote) {
    // One main action (accept the guess, else place by hand), Skip, and the rest behind More.
    const place = (primary) => h("button", { class: "btn small" + (primary ? " primary" : ""), type: "button", onclick: () => startPlacing(r) }, "Place on map");
    const extra = [];
    if (hint) {
      acts.append(h("button", { class: "btn small primary", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => { await opAcceptHint(hint); toast(nHints > 1 ? `Placed ${nHints} places.` : `Placed ${hint.place_name}.`); renderAll(); }) }, "Looks right"));
      extra.push(h("button", { class: "btn small", type: "button", onclick: () => openCard(hint.id, true) }, "Show the guess on the map"), place(false));
    } else acts.append(place(true));
    acts.append(skip("Skip"));
    if (thinMedia(r)) extra.push(redownloadBtn(r, false));
    if (!isNote && state.sample) {
      // The where-box opens on a tap: an always-open form made every unplaced reel twice as tall.
      const ui = state.inboxUi || (state.inboxUi = {}), open = ui.tell === r.id;
      extra.push(h("button", { class: "btn small", type: "button", "aria-expanded": String(open), onclick: () => { ui.tell = open ? null : r.id; renderInbox();
        if (!open) { const i = document.getElementById("where-" + r.id); if (i) i.focus(); } } }, `Tell ${aiName()} where`));
      if (open) queueTell = tellWhereForm(r);
    }
    if (extra.length === 1) acts.append(extra[0]);
    else if (extra.length) acts.append(h("details", { class: "more" }, h("summary", {}, "More"), h("div", { class: "menu" }, extra)));
  } else if (r.status === "error") {
    // Claude failed: read it again. The download failed: fetch the media again (next Update), then read it.
    const claudeFailed = /^Processing failed \(/.test(r.error || "");
    acts.append(h("button", { class: "btn small primary", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => {
      if (claudeFailed) { await opSetStatus(r, "new", null); renderAll(); return; }
      if (state.mode !== "sql") throw { code: "plain", message: "Downloading needs the Clip2Trip server." };
      await opSetStatus(r, "processing", null); renderAll(); runUpdate();
    }) }, claudeFailed ? "Retry processing" : "Download again"), skip("Skip"));
  } else if (r.status === "new" || r.status === "processing") {
    if (r.status === "new" && thinMedia(r)) acts.append(redownloadBtn(r, false));
    acts.append(skip("Skip"));
  }
  if (acts.children.length) el.append(acts);
  if (queueTell) el.append(queueTell);
  return el;
}
// "Tell Claude where": the text becomes part of the reel's note and the reel goes back to the queue.
function tellWhereForm(r) {
  const id = "where-" + r.id;
  const input = h("input", { id, type: "text", placeholder: "e.g. Mario karting, Queenstown", autocomplete: "off", maxlength: "200" });
  return h("form", { class: "form tell", onsubmit: (ev) => { ev.preventDefault(); const v = input.value.trim(); if (!v) return;
      busy(ev.submitter || null, async () => {
        if (await opTellWhere(r, v)) { toast("Downloading the video again first; tap Process once Update is done."); renderAll(); runUpdate(); }
        else { toast("Back in the queue. Tap Process to try again."); renderAll(); }
      }); } },
    h("label", { for: id }, `Tell ${aiName()} where`), h("div", { class: "row" }, input, h("button", { class: "btn small", type: "submit" }, "Try again")));
}
