/** Which pins are one place. Copied into map.html by tools/build-page.mjs. */
export const SAME_NAME_KM = 5, SAME_SPOT_KM = 0.15;
export function nameKey(name) {
  return String(name).normalize("NFD").replace(/[\u0300-\u036f']/g, "").toLowerCase()
    .replace(/\b(the|track|trail|walk|lookout)\b/g, "").replace(/[^a-z0-9]/g, "");
}
export function distanceKm(a, b) {
  const rad = Math.PI / 180, dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(x));
}
// Two pins with their name's key: the name decides first, because comparing keys is far cheaper than a distance.
function samePlace(a, aKey, b, bKey) {
  return (aKey !== "" && aKey === bKey && distanceKm(a, b) < SAME_NAME_KM) ||
    (!!a.category && a.category === b.category && !a.approx && !b.approx && a.userId !== b.userId && distanceKm(a, b) < SAME_SPOT_KM);
}
export function mergePins(pins, keepHints = false) {
  const sure = pins.filter((p) => !p.hint).sort((a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id));
  const out = [], keys = []; // keys[i]: the name key of out[i]
  for (const p of sure) {
    const reel = p.reelId || p.id, key = nameKey(p.name);
    const twin = out.find((o, i) => samePlace(o, keys[i], p, key) && !o.reelIds.includes(reel));
    if (twin) {
      if (!twin.savedBy.includes(p.userId)) twin.savedBy.push(p.userId);
      twin.pinIds.push(p.id); twin.reelIds.push(reel);
    } else { out.push({ ...p, savedBy: [p.userId], pinIds: [p.id], reelIds: [reel] }); keys.push(key); }
  }
  if (keepHints) for (const p of pins) if (p.hint) out.push({ ...p, savedBy: [p.userId], pinIds: [p.id], reelIds: [p.reelId || p.id] });
  return out;
}
