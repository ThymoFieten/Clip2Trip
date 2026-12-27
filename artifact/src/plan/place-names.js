/** Whether two names mean the same place. */

// A name to compare by: accents, capitals and punctuation don't count, letters of every script do. "" = nothing to compare.
export const placeKey = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
export function samePlaceName(a, b) {
  const x = placeKey(a), y = placeKey(b);
  if (x && x === y) return true; // 東京 is a whole name in two characters
  return x.length >= 3 && y.length >= 3 && (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `));
}
// Does this name mean the saved place itself? "Café near Stirling Castle" has its name, but is another place.
const BESIDE = /\b(near|nearby|beside|behind|opposite|outside|around|close|next|by|towards?)\b/;
export const isPlaceName = (saved, name) => samePlaceName(saved, name) && !BESIDE.test(` ${placeKey(name)} `.replace(` ${placeKey(saved)} `, " "));
