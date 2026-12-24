/** Making page elements, line icons and the logo. */

// h("div", {class, text, onclick, ...attrs}, ...children). Text always goes through textContent/text nodes.
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
// append() for lists with empty places: the browser's own prints a null as the word "null".
export const addTo = (el, ...kids) => el.append(...kids.filter((k) => k != null && k !== false));
// Line icons (stroke paths on a 24 grid), so the page uses one icon style instead of emoji that differ per system.
const ICON_PATHS = {
  plane: "M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z",
  calendar: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  edit: "M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z",
  clock: "M12 6v6l4 2M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z",
  pin: "M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0zM12 13a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  external: "M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
  spark: "M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z", // "Claude does this"
  up: "m18 15-6-6-6 6", down: "m6 9 6 6 6-6", x: "M18 6 6 18M6 6l12 12",
  check: "M5 12.5l4.5 4.5L19 7.5", plus: "M12 5v14M5 12h14", users: "M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM20 20v-1.5a3.5 3.5 0 0 0-2.5-3.4M15.5 4.2a3.5 3.5 0 0 1 0 6.6",
  globe: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM3.5 12h17M12 3.5c2.4 2.4 3.5 5.3 3.5 8.5s-1.1 6.1-3.5 8.5c-2.4-2.4-3.5-5.3-3.5-8.5s1.1-6.1 3.5-8.5z",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01", move: "M12 3v18M3 12h18M8 7l4-4 4 4M8 17l4 4 4-4M7 8l-4 4 4 4M17 8l4 4-4 4",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  dots: "M5 12h.01M12 12h.01M19 12h.01", grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01", left: "m15 18-6-6 6-6", right: "m9 18 6-6-6-6",
  car: "M5 17h14M6 17v2M18 17v2M3 13l2-6h14l2 6v4H3zM7 13h.01M17 13h.01",
  bed: "M3 19V6M3 14h18v5M21 14v-1.5A3.5 3.5 0 0 0 17.5 9H11v5M7 11.5h.01", warn: "M12 4 2.5 20h19zM12 10v4M12 17h.01",
};
// One glyph per category, drawn in the pin on the map and in every swatch, so a category never rests on colour alone.
export const CAT_PATHS = {
  hike: "M3 19 9.5 7l3.8 6.5L15.5 10 21 19z",
  viewpoint: "M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM12 14.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0 5.2z",
  beach: "M3 10c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0M3 16c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 6 0",
  food: "M7 3v18M4 3v5a3 3 0 0 0 6 0V3M17 21V3c-2.6 1.4-3.6 4-3.6 7.4V13H17",
  stay: "M3 19V6M3 14h18v5M21 14v-1.5A3.5 3.5 0 0 0 17.5 9H11v5M7 11.5h.01",
  activity: "M5 21V4M5 4h12l-2.5 4.5L17 13H5",
  town: "M4 21V10l6-4v15M10 21V4h10v17M2.5 21h19M14 8h2M14 12h2M14 16h2",
  other: "M12 12h.01",
};
export const catSw = (c) => { const sp = document.createElement("span"); sp.className = "sw"; sp.setAttribute("aria-hidden", "true"); sp.append(icon(c, CAT_PATHS[c] || CAT_PATHS.other)); return sp; };
export function icon(name, d) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("class", "ic"); svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path"); path.setAttribute("d", d || ICON_PATHS[name]);
  svg.append(path); return svg;
}
export function logo() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  svg.setAttribute("class", "logo"); svg.setAttribute("aria-hidden", "true"); use.setAttribute("href", "#logo");
  svg.append(use); return svg;
}
