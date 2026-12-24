/** Links to Google Maps for a place or a day. */
import { clip } from "../base/values.js";
import { countryName, countryAt } from "../base/countries.js";
import { h, icon } from "../base/elements.js";
import { state } from "../base/state.js";
import { distanceKm } from "../merge.js";
import { openActs } from "../screens/menus.js";
import { legKind, dayLegs, WALK_KM, NO_LEG_KM, dayNodes } from "./day.js";
import { hasPt, samePt, legMode } from "./route-draft.js";
import { LEG_VERB } from "../plan-screens/timeline.js";

// ---------- Google Maps links ----------
// Plain links: no key, and nothing is sent until one is opened. A route is written the way Google's own shared links are, each
// stop with its name and its spot: the documented form (?api=1, developers.google.com/maps/documentation/urls) takes
// one or the other, and a spot alone shows the address of the closest building, a name Google can't find breaks the route.
// A link has one travel mode and takes 9 stops in between, 3 in a phone's browser, so a day can need several.
const MAPS_URL = "https://www.google.com/maps/", MAPS_VIA = 9, MAPS_VIA_PHONE = 3, MAPS_MAX_URL = 2048;
const MAPS_MODE = { drive: "driving", taxi: "driving", walk: "walking", bike: "bicycling", transit: "transit" };
const MAPS_CODE = { driving: 0, bicycling: 1, walking: 2, transit: 3 }; // in the links Google shares
const MAPS_VERB = { driving: "Drive", walking: "Walk", bicycling: "Bike", transit: "Public transport" };
const MAPS_TRANSIT = /\b(transit|bus|minibus|coach|shuttle|train|rail|railway|shinkansen|metro|subway|underground|tram)\b/;
// Within this of a town's middle point is in that town: the way from there to a place is no ride anyone planned.
const TOWN_KM = 8;
const mapsPt = (p) => `${+Number(p.lat).toFixed(6)},${+Number(p.lng).toFixed(6)}`;
// One place: by name, which opens its page (hours, reviews). A pin put somewhere by hand, or without a name: that spot.
function placeQuery(p) {
  const name = String(p.place_name || "").trim(), region = String(p.region || "").replace(/\(.*?\)/g, "").trim();
  return name && !(p.manual || p.geo_source === "manual") ? [name, region, p.country ? countryName(p.country) : ""].filter(Boolean).join(", ") : mapsPt(p);
}
export const placeMapUrl = (p) => MAPS_URL + "search/?" + new URLSearchParams({ api: "1", query: placeQuery(p) });
// A point of the day whose spot is only the model's estimate (it can be kilometres off): what Google looks up instead. Only a
// business in a known region: one name Google can't find (a creek, a cove) breaks the whole route.
function lookupOf(n) {
  const pin = n.key && n.key.pin_id ? state.pins.find((p) => p.id === n.key.pin_id) : null;
  return pin && !pin.manual && pin.geo_source === "claude" && pin.precision === "exact" && ["food", "stay", "activity"].includes(pin.category) && pin.place_name && pin.region ? placeQuery(pin) : null;
}
// A route past these points. Too long for a link: the documented form, without the names.
function routeMapUrl(pts, mode) {
  const text = (s) => String(s || "").replace(/[\/\\|]+/g, " ").replace(/\s+/g, " ").trim();
  const name = (p) => encodeURIComponent(text(p.find) || clip(text(p.name), 60) || mapsPt(p)).replace(/%20/g, "+");
  const spots = pts.map((p) => (p.find ? "!1m0" : `!1m5!1m1!1s0x0:0x0!2m2!1d${+Number(p.lng).toFixed(6)}!2d${+Number(p.lat).toFixed(6)}`)).join("");
  const n = spots.split("!").length; // the fields that follow, the mode included
  const url = `${MAPS_URL}dir/${pts.map(name).join("/")}/data=!4m${n + 1}!4m${n}${spots}!3e${MAPS_CODE[mode]}`;
  if (url.length <= MAPS_MAX_URL) return url;
  const at = (p) => text(p.find) || mapsPt(p), q = new URLSearchParams({ api: "1", origin: at(pts[0]), destination: at(pts[pts.length - 1]), travelmode: mode });
  if (pts.length > 2) q.set("waypoints", pts.slice(1, -1).map(at).join("|"));
  return MAPS_URL + "dir/?" + q;
}
// Google's mode for a leg, null when it has none (a flight, a ferry). Not legKind: there a bus must stay a ride of its own.
const mapsMode = (l) => { const k = legKind(l); return k ? MAPS_MODE[k] : MAPS_TRANSIT.test(String(l.mode || "").toLowerCase()) ? "transit" : null; };
const rideVerb = (l) => { const m = String(l.mode || "").trim(), k = m.toLowerCase(); return LEG_VERB[k] || (m ? m[0].toUpperCase() + m.slice(1) : "Travel"); };
// The day's way in pieces that each have one travel mode: [{a, b, mode, verb, sub}]; mode null = not in Google Maps.
// The way between a town's middle and a place in that town is left out unless it was planned: nobody starts there.
function dayRides(plan, v) {
  const out = [], ends = (l) => hasPt(l.from_pt) && hasPt(l.to_pt);
  const about = (l) => [l.depart ? "leaves " + l.depart : null, l.line].filter(Boolean).join(" · ") || null;
  for (const pair of dayLegs(plan, v).pairs) {
    const { legs } = pair, a = { ...pair.a, find: lookupOf(pair.a) }, b = { ...pair.b, find: lookupOf(pair.b) };
    if (legs.length > 1 && legs.every(ends)) { // by taxi, train and on foot: each its own piece
      const pt = (p, name, n) => ({ ...p, name: name || n.name, find: samePt(p, n) ? n.find : null });
      for (const l of legs) {
        out.push({ a: pt(l.from_pt, l.from, a), b: pt(l.to_pt, l.to, b), mode: mapsMode(l), verb: rideVerb(l), sub: about(l) });
      }
      continue;
    }
    if (!legs.length) {
      if ((a.key === "start" || b.key === "end") && distanceKm(a, b) <= TOWN_KM) continue;
      const mode = MAPS_MODE[distanceKm(a, b) <= WALK_KM ? "walk" : legMode(plan.trip.transport)];
      out.push({ a, b, mode, verb: MAPS_VERB[mode], sub: null });
      continue;
    }
    // Several legs between two places without their own points: one piece, by what Google can't do, else the bus or train, else the longest.
    const long = (list) => list.reduce((m, l) => (!m || (l.minutes || 0) > (m.minutes || 0) ? l : m), null);
    const main = long(legs.filter((l) => !mapsMode(l))) || long(legs.filter((l) => mapsMode(l) === "transit")) || long(legs);
    out.push({ a, b, mode: mapsMode(main), verb: rideVerb(main), sub: about(main) });
  }
  return out.filter((x) => distanceKm(x.a, x.b) >= NO_LEG_KM);
}
// The links that open a day in Google Maps, in order: [{label, sub, url}]; url null = a flight or ferry, named so the day
// is complete. A day that stays in one spot opens that place.
function dayMapLinks(plan, v, via = MAPS_VIA) {
  const parts = [];
  for (const x of dayRides(plan, v)) {
    const p = parts[parts.length - 1];
    if (p && x.mode && p.mode === x.mode && x.mode !== "transit" && p.pts.length < via + 2 && distanceKm(p.pts[p.pts.length - 1], x.a) < NO_LEG_KM) { p.pts.push(x.b); if (p.verb !== x.verb) p.verb = MAPS_VERB[p.mode]; }
    else parts.push({ mode: x.mode, verb: x.verb, sub: x.sub, pts: [x.a, x.b] });
  }
  if (!parts.length) {
    const n = dayNodes(plan, v).find((x) => typeof x.key === "object");
    return n ? [{ label: n.name, sub: null, url: placeMapUrl((n.key.pin_id && state.pins.find((p) => p.id === n.key.pin_id)) || { ...n, place_name: n.key.place_name, country: countryAt(n.lat, n.lng) }) }] : [];
  }
  return parts.map(({ mode, verb, sub, pts }) => {
    const mid = pts.slice(1, -1), a = pts[0], b = pts[pts.length - 1], label = `${verb}: ${a.name} → ${b.name}`;
    if (!mode) return { label, sub: [sub, "not in Google Maps"].filter(Boolean).join(" · "), url: null };
    return { label, sub: mid.length ? `${mid.length} stop${mid.length === 1 ? "" : "s"} between` : sub, url: routeMapUrl(pts, mode) };
  });
}
export const mapsLink = (url, ...inside) => h("a", { class: "btn", href: url, target: "_blank", rel: "noopener noreferrer" }, ...inside);
export function dayMapsBtn(plan, v) {
  const phone = !!window.matchMedia && matchMedia("(pointer: coarse)").matches, links = dayMapLinks(plan, v, phone ? MAPS_VIA_PHONE : MAPS_VIA);
  if (!links.some((l) => l.url)) return null;
  const inside = ["Open day in Google Maps", icon("external")];
  return h("div", { class: "actions" }, links.length === 1 ? mapsLink(links[0].url, ...inside)
    : h("button", { class: "btn", type: "button", "aria-haspopup": "dialog", onclick: (ev) => openActs(ev.currentTarget, "Open in Google Maps", links.map((l) => ({ label: l.label, sub: l.sub, icon: l.url ? "external" : null, href: l.url, off: !l.url }))) }, ...inside));
}

