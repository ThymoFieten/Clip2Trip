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
export function samePlace(a, b) {
  const km = distanceKm(a, b), key = nameKey(a.name);
  return (key !== "" && key === nameKey(b.name) && km < SAME_NAME_KM) ||
    (km < SAME_SPOT_KM && !!a.category && a.category === b.category && !a.approx && !b.approx && a.userId !== b.userId);
}
export function mergePins(pins, keepHints = false) {
  const sure = pins.filter((p) => !p.hint).sort((a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id));
  const out = [];
  for (const p of sure) {
    const reel = p.reelId || p.id;
    const twin = out.find((o) => !o.reelIds.includes(reel) && samePlace(o, p));
    if (twin) {
      if (!twin.savedBy.includes(p.userId)) twin.savedBy.push(p.userId);
      twin.pinIds.push(p.id); twin.reelIds.push(reel);
    } else out.push({ ...p, savedBy: [p.userId], pinIds: [p.id], reelIds: [reel] });
  }
  if (keepHints) for (const p of pins) if (p.hint) out.push({ ...p, savedBy: [p.userId], pinIds: [p.id], reelIds: [p.reelId || p.id] });
  return out;
}
