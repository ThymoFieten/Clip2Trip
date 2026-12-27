/** Which OpenStreetMap result is the place the model named. Copied into map.html by tools/build-page.mjs. */
// Which OpenStreetMap result is the place Claude named: Claude names places well but remembers their coordinates badly,
// so the point comes from OSM when a candidate passes these checks. GENERIC = words that say what kind of place it is,
// not which one ("Moke Lake" -> "moke"); BAD_TYPE = never what a reel means; GOOD_TYPE = what reels are usually about.
export const MAX_KM = 60;
export const GENERIC = new Set([
  "the", "of", "and", "n", "a", "de", "la", "le", "el", "track", "trail", "walk", "walkway", "hike", "loop", "lake", "lakes",
  "falls", "fall", "waterfall", "waterfalls", "beach", "bay", "gorge", "river", "mount", "mt", "mountain", "peak",
  "summit", "cave", "caves", "hot", "spring", "springs", "pool", "pools", "lookout", "viewpoint", "point", "national",
  "park", "reserve", "island", "glacier", "valley", "swing", "bridge", "cafe", "restaurant", "thac", "ho", "nui",
  "song", "suoi", "hang", "bai", "nz", "new", "zealand",
]);
export const BAD_TYPE = /^building\/(?!(church|cathedral|chapel|temple|shrine|mosque|monastery|pagoda)$)|^(highway|railway|club|office|shop|craft|power|man_made)\/|^place\/(house|neighbourhood|plot)$|^amenity\/(school|college|university|kindergarten|parking|toilets|bench)$|^emergency\/|^leisure\/(sports_centre|pitch|stadium|track|fitness_centre|golf_course)$|^landuse\/(residential|farmland|industrial)$/;
// Of those, what a reel can mean after all when the whole name matches: a trail (highway/path) for a hike, and towers,
// lighthouses, bridges, piers, stations and ticket shops. A station only when the name says station: every town has one.
export const TRAIL_TYPE = /^highway\/(path|footway|track|steps)$/;
export const LANDMARK_TYPE = /^man_made\/(tower|lighthouse|bridge|pier)$|^shop\/ticket$/;
// A bakery or an ice cream shop is a "shop" to OpenStreetMap, and exactly what a food reel is about.
export const FOOD_SHOP_TYPE = /^shop\/(bakery|pastry|confectionery|chocolate|ice_cream|coffee|tea|cheese|deli|wine|farm)$/;
// Larnach Castle and many other sights are just a "building" to OpenStreetMap. One counts only when it has exactly the place's name (not
// "Larnach Castle Stables"), and that name is more than one word and a kind: a hall called "Lake Hayes" is not the lake.
export const SIGHT_BUILDING_TYPE = /^building\/(yes|castle|palace|tower|museum|public|civic)$/;
function buildingIsPlace(place, c) {
  const words = (n) => fold(n).split(" ").filter(Boolean).map(stem).join(" ");
  const own = [c.name, ...(c.names || [])].map(words);
  return [place.name, place.search].some((n) => coreWords(n).length > 1 && own.includes(words(n)));
}
export const STATION_TYPE = /^(railway\/station|building\/train_station)$/;
export const STATION_NAME = /station|bahnhof|\bgare\b|\beki\b|estaci[oó]n|esta[cç][aã]o|stazione|駅|역$/i;
export function namedType(type, place, c) {
  if (SIGHT_BUILDING_TYPE.test(type)) return place.category !== "town" && buildingIsPlace(place, c);
  if (TRAIL_TYPE.test(type)) return place.category === "hike";
  if (FOOD_SHOP_TYPE.test(type)) return place.category === "food";
  if (STATION_TYPE.test(type)) return [place.name, place.search].some((n) => STATION_NAME.test(n || ""));
  return LANDMARK_TYPE.test(type) && place.category !== "town";
}
// The name without what stands in brackets or after a slash: "Te Waihou Walkway (Blue Spring)" finds nothing as a whole.
// What this finds is often near but not always the place itself, so it never counts as a match by itself.
export function plainName(name) {
  const t = String(name ?? "").replace(/\([^)]*\)/g, " ").split(/\s*\/\s*/)[0].replace(/\s+/g, " ").trim();
  return t.length > 4 && t !== String(name ?? "").trim() ? t : null;
}
// "Mount Tauhara" is only "Tauhara" on OpenStreetMap, and a search for the whole name finds just a gym. The name without that word, when it
// starts with it; what it finds has to be a mountain.
export const PEAK_TYPE = /^natural\/(peak|volcano|hill|ridge|mountain_range)$/;
export function peakName(name) {
  const m = /^\s*(?:mount|mt\.?)\s+(\S.*)$/i.exec(String(name ?? ""));
  return m ? m[1].trim() : null;
}
export const GOOD_TYPE = /^(natural|tourism|waterway|leisure|boundary\/(national_park|protected_area)|historic|water)\//;
export const AREA_TYPE = /^place\/(city|town|village|suburb|hamlet|locality|island|islet|isolated_dwelling)$/;
export const REGION_TYPE = /^(boundary\/administrative|place\/(state|region|county|province|district|archipelago))$/;
export function fold(s) {
  return String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[đĐ]/g, "d").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}
export const stem = (w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
export function coreWords(name) {
  const words = fold(name).split(" ").filter(Boolean);
  const core = words.filter((w) => !GENERIC.has(w));
  return (core.length ? core : words).map(stem);
}
export function kmBetween(lat1, lng1, lat2, lng2) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lng2 - lng1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(a)));
}
// Temples, shrines, churches, mosques. Towns and lakes share their name with a church ("Glenorchy Church"), and many
// churches share one name, so these need a fuller name match and a point nearer to Claude's guess than other places.
export const WORSHIP_TYPE = /^(amenity\/(place_of_worship|monastery)|building\/|landuse\/religious)/; // the buildings BAD_TYPE lets through
export const WORSHIP_KM = 15;
export const WORSHIP_LAST = new Set(["temple", "shrine", "church", "chapel", "cathedral", "mosque", "pagoda", "basilica", "monastery", "abbey", "synagogue", "minster", "jinja", "jingu", "taisha", "ji", "dera", "camii", "kirche", "dom"]);
export const WORSHIP_FIRST = new Set(["wat", "chua", "pura", "candi", "templo", "iglesia", "igreja", "eglise", "basilica", "basilique", "cathedrale", "catedral", "duomo", "mezquita", "masjid", "monastery", "santuario"]);
export const WORSHIP_LOCAL = /(寺|院|神社|大社|神宮|宮|祠|廟|庙|教会|聖堂|사|성당)$|^วัด|^(جامع|مسجد)\s|^(Μονή|Ναός)\s/u;
// "Kodai-ji Temple" -> [kodai, ji]: the name without the word for its kind. Null when it isn't named as a place of
// worship: the word must stand last (or first, for "Wat Arun", "Church of ..."), so Cathedral Cove is none.
export function worshipName(name) {
  const w = fold(String(name ?? "").replace(/\([^)]*\)/g, " ")).split(" ").filter(Boolean);
  if (w.length < 2) return null;
  const last = w[w.length - 1];
  if (WORSHIP_LAST.has(last)) return (last === "ji" || last === "dera" ? w : w.slice(0, -1)).map(stem);
  return WORSHIP_FIRST.has(w[0]) || (WORSHIP_LAST.has(w[0]) && w[1] === "of") ? w.slice(1).filter((x) => !GENERIC.has(x)).map(stem) : null;
}
// Words in their own script ("金龍山 浅草寺" -> two words), which fold() would drop. Empty for a name in Latin letters.
export function localWords(name) {
  const t = String(name ?? "").normalize("NFKC").toLowerCase();
  return /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(t) ? t.match(/[\p{L}\p{M}\p{N}]+/gu) || [] : [];
}
export function candidateWords(c) {
  const all = [c.name, ...(c.names || [])].map((n) => fold(n || "")).join(" ");
  return new Set(all.split(" ").filter(Boolean).map(stem));
}
export function precisionOf(type) {
  const t = type || "";
  return REGION_TYPE.test(t) ? "region" : AREA_TYPE.test(t) ? "area" : "exact";
}
// maxKm: how far from Claude's guess it may be.
export function pickCandidate(place, cands, maxKm = MAX_KM) {
  const cc = String(place.country || "").toUpperCase();
  const named = [place.search, place.name].filter((s) => !!s);
  const keys = named.filter((s) => !!fold(s)).map(coreWords);
  const fullWords = named.map((s) => fold(s).split(" ").filter(Boolean).map(stem));
  const localKeys = named.map(localWords).filter((k) => k.length);
  const worshipKeys = named.map(worshipName).filter((k) => k && k.length);
  const isWorship = worshipKeys.length > 0 || named.some((s) => WORSHIP_LOCAL.test(String(s).trim()));
  const hasGuess = Number.isFinite(place.lat) && Number.isFinite(place.lng);
  const out = [];
  for (const c of cands || []) {
    if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lng)) continue;
    if (cc && c.cc && c.cc.toUpperCase() !== cc) continue;
    const type = c.type || "";
    const byName = BAD_TYPE.test(type);
    if (byName && !namedType(type, place, c)) continue;
    const words = candidateWords(c), worship = !byName && WORSHIP_TYPE.test(type);
    const inWords = (k) => k.length > 0 && k.every((w) => words.has(w));
    const local = new Set([c.name, ...(c.names || [])].flatMap(localWords));
    const full = fullWords.some(inWords) || localKeys.some((k) => k.every((w) => local.has(w))) || (worship && worshipKeys.some(inWords));
    if (byName && !full) continue;
    if (!full && ((worship && !isWorship) || !keys.some(inWords))) continue;
    const km = hasGuess ? kmBetween(place.lat, place.lng, c.lat, c.lng) : null;
    if (km != null && km > (worship ? Math.min(WORSHIP_KM, maxKm) : maxKm)) continue;
    const good = worship ? (isWorship ? 2 : -1) : GOOD_TYPE.test(type) || (place.category === "town" && AREA_TYPE.test(type));
    out.push({ ...c, km, precision: precisionOf(type), full, good });
  }
  out.sort((a, b) => Number(b.full) - Number(a.full) || Number(b.good) - Number(a.good) || (a.km ?? Infinity) - (b.km ?? Infinity));
  if (!out.length) return null;
  const { full: _f, good: _g, ...best } = out[0];
  return best;
}
