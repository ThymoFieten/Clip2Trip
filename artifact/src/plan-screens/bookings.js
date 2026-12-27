/** The Bookings tab: what to book, and what it costs. */
import { clip } from "../base/values.js";
import { h, icon } from "../base/elements.js";
import { state } from "../base/state.js";
import { aiName } from "../reels/ai-messages.js";
import { canPlan } from "../plan/store.js";
import { fmtDay, fmtMoney } from "../plan/day.js";
import { setBooked, setPhase, bookOrder, costTotals } from "../plan/bookings.js";
import { emptyState, renderPlan } from "./overview.js";
import { toast, busy } from "../screens/toast.js";

// Bookings as a checklist: To book, then Booked (one row each, tick to move it), other costs and the total folded.
export function renderPlanBookings(body, plan, rows) {
  const pr = plan.trip.prefs || {}, t = plan.trip, can = canPlan();
  if (!rows.length) { body.append(emptyState("check", "Nothing to book yet", "Prices and “book ahead” show up as the days get planned.")); return; }
  const meta = (r) => [`Day ${r.day}${r.date ? " · " + fmtDay(r.date) : ""}`, r.note ? clip(r.note.replace(/^(booked|book ahead|book)\b:?\s*/i, ""), 90) : null].filter(Boolean).join(" · ");
  const money = (r) => (r.cost != null ? fmtMoney(r.cost, r.currency || pr.currency) : "");
  const row = (r) => h("div", { class: "row-i book" + (r.booked ? " done" : ""), title: r.note || null },
    can ? h("input", { type: "checkbox", class: "cb", checked: r.booked, "aria-label": (r.booked ? "Booked: " : "Not booked yet: ") + r.title,
      onchange: (ev) => { const cb = ev.currentTarget; cb.disabled = true; setBooked(plan, r, cb.checked).then(() => { renderPlan(); }, (e) => { toast(e && e.code === "plain" ? e.message : "Couldn't save that. Try again."); renderPlan(); }); } })
      : h("span", { class: "mark", "aria-label": r.booked ? "Booked" : "Not booked yet", text: r.booked ? "✓" : "○" }),
    h("div", { class: "k" }, h("b", { text: r.title }), h("small", { text: meta(r) })), money(r) ? h("span", { class: "v", text: money(r) }) : null);
  const ahead = bookOrder(rows), todo = ahead.filter((r) => !r.booked), done = ahead.filter((r) => r.booked);
  if (todo.length) body.append(h("p", { class: "gh", text: `To book · ${todo.length}` }), h("div", { class: "group" }, todo.map(row)));
  if (done.length) body.append(h("p", { class: "gh", text: `Booked · ${done.length}` }), h("div", { class: "group" }, done.map(row)));
  if (ahead.length && !todo.length) body.append(h("p", { class: "help", text: "Everything is booked." }));
  const other = rows.filter((r) => !r.book), tot = costTotals(rows, pr.currency), lines = Object.entries(tot).map(([c, v]) => fmtMoney(v, c));
  if (other.length || lines.length) {
    const ui = state.planUi, cur = (pr.currency || "").toUpperCase(), spent = tot[cur];
    const inner = [];
    for (const r of other) inner.push(h("div", { class: "row-i" }, h("div", { class: "k" }, h("b", { text: r.title }), h("small", { text: meta(r) })), h("span", { class: "v", text: money(r) || "–" })));
    if (pr.budget_pp && spent != null) {
      const pct = Math.min(100, Math.round((spent / pr.budget_pp) * 100));
      inner.push(h("div", { class: "row-i" }, h("div", { class: "k" }, h("b", { text: "Budget" }), h("div", { class: "bar-track" }, h("div", { class: "bar-fill" + (spent > pr.budget_pp ? " over" : spent > pr.budget_pp * 0.85 ? " warn" : ""), style: `width:${pct}%` }))),
        h("span", { class: "v", text: `${fmtMoney(spent, cur)} of ${fmtMoney(pr.budget_pp, cur)}` })));
    }
    body.append(h("div", { class: "group" }, h("details", { open: ui.costsOpen || null, ontoggle: (ev) => { ui.costsOpen = ev.currentTarget.open; } },
      h("summary", {}, h("span", { text: "Cost per person" }), h("small", { class: "v", text: lines.join(" + ") || "–" })),
      h("div", { class: "inner" }, ...inner, h("p", { class: "help", text: `Tickets and paid activities (fuel, food and sleep only where ${aiName()} priced them). A fork counts its dearer option.` })))));
  }
  if (can) {
    const fin = t.phase === "done";
    body.append(h("div", { class: "actions" }, h("button", { class: fin ? "btn small" : "btn primary small", type: "button", onclick: (ev) => busy(ev.currentTarget, async () => {
      await setPhase(plan, fin ? "bookings" : "done"); toast(fin ? "Planning reopened." : "Plan marked done."); renderPlan();
    }) }, fin ? "Reopen planning" : [icon("check"), "Plan done"])));
  } else body.append(h("p", { class: "help", text: "Ticked by the trip's planner." }));
}

