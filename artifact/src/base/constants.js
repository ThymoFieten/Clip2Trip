/** Fixed values the whole page uses: categories, limits, names of browser storage keys, New Zealand towns. */

// Sample rows can be put here for local development.
// The published page keeps it null and never shows fake data.
export const MOCK = null;

// ---------- Constants ----------
// The local Clip2Trip server (scripts/mcp.ts), reached through the Claude desktop app.
export const SERVER = "host:clip2trip";
// Reels are read by Haiku first; the default model only when Haiku names no place we can check (see Evidence).
export const CATS = ["hike", "viewpoint", "beach", "food", "stay", "activity", "town", "other"];
export const CAT_LABEL = { hike: "Hike", viewpoint: "Viewpoint", beach: "Beach", food: "Food", stay: "Stay", activity: "Activity", town: "Town", other: "Other" };
export const MAX_PLACES = 12; // per reel
export const LS_MOCK = "clip2trip.mock", LS_PERSON = "clip2trip.person", LS_TRIP = "clip2trip.trip";
export const LS_LOOK = "clip2trip.look"; // Settings > Appearance: "light" or "dark"; not set = auto
export const LS_CLAUDE = "clip2trip.claude"; // planner: "ok" = Claude drafts explained once, "hand" = planning by hand
export const MAX_PEOPLE = 10;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
export const TOWNS = [ // New Zealand only: [name, lat, lng, tier]
  ["Auckland", -36.8485, 174.7633, 1], ["Wellington", -41.2866, 174.7756, 1], ["Christchurch", -43.5321, 172.6362, 1],
  ["Queenstown", -45.0312, 168.6626, 1], ["Dunedin", -45.8788, 170.5028, 1], ["Rotorua", -38.1368, 176.2497, 1],
  ["Nelson", -41.2706, 173.284, 1], ["Napier", -39.4928, 176.912, 1], ["Taupō", -38.6857, 176.0702, 2],
  ["Tauranga", -37.6878, 176.1651, 2], ["Hamilton", -37.787, 175.2793, 2], ["New Plymouth", -39.0556, 174.0752, 2],
  ["Whangārei", -35.7251, 174.3237, 2], ["Greymouth", -42.4504, 171.2108, 2], ["Franz Josef", -43.3886, 170.1833, 2],
  ["Wānaka", -44.7032, 169.1321, 2], ["Te Anau", -45.4145, 167.7181, 2], ["Invercargill", -46.4132, 168.3538, 2],
  ["Kaikōura", -42.4, 173.68, 2], ["Picton", -41.2906, 174.0001, 2], ["Tekapo", -44.0046, 170.4772, 2], ["Gisborne", -38.6623, 178.0176, 2],
];

