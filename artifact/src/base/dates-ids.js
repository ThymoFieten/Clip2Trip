/** Reading and showing dates, and making ids. */

function parseTime(s) {
  if (!s) return null;
  const d = new Date(String(s).replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
  return isNaN(d) ? null : d;
}
export function fmtDate(s) {
  const d = parseTime(s); if (!d) return "";
  try { return d.toLocaleDateString("en-NZ", { day: "numeric", month: "short" }); } catch { return d.toISOString().slice(0, 10); }
}
export function uuid4() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const x = [...b].map((v) => v.toString(16).padStart(2, "0")).join("");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

