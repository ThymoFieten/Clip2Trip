/** What the map on screen shares: the map itself, its look, its sizes. */
import { WORLD_GEO } from "../base/geo-data.js";

// ---------- Map ----------
// MapLibre draws the map (docs/osm-basemap-plan.html). On the computer (mode "sql") the base map is OpenStreetMap:
// OpenFreeMap vector tiles, fonts and symbols that the page gets through the local server's map_files tool (the page
// itself may not fetch). Elsewhere (phone, mock, old server) it draws the inline outlines (WORLD_GEO).
// Pins, routes and rings are GeoJSON layers on top; plan stops and NZ town names are HTML markers (the outline style
// has no fonts). d3 stays only for geo math (countryAt, rings).
export const hasMap = typeof maplibregl !== "undefined" && typeof WORLD_GEO !== "undefined";
export const OSM_HOST = "https://tiles.openfreemap.org/";
export const OSM_STYLE = { light: "styles/positron", dark: "styles/dark" };
export const WORLD_BOUNDS = [[-180, -58], [180, 78]];
export let map = null, mapStyled = false, baseKey = "", baseWanted = "", osmOff = false, osmNoted = false, osmWhy = "";
export const planMarkers = new Map(), townMarkers = new Map();
export const mapEl = () => document.getElementById("map");
export function mapReady() { return !!map && mapStyled; }
export function topInset() { const t = document.querySelector(".top"); return t ? t.getBoundingClientRect().height : 90; }
export const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() || "#888";
export function darkTheme() {
  const d = document.documentElement.dataset, t = d.look || d.theme;
  return t ? t === "dark" : !!(window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
}

