/** Is a place open on a day, by OpenStreetMap's opening_hours. */
// Only whole days count here: "Tu-Su 09:00-17:00" is shut on Mondays. The notation can say far more than this reads, and
// what it can't read it doesn't guess: the answer is then null (not known), never "shut".
const DAYS = ["su", "mo", "tu", "we", "th", "fr", "sa"], MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY = "(?:su|mo|tu|we|th|fr|sa)", MONTH = `(?:${MONTHS.join("|")})`, NTH = "(?:\\[-?\\d(?:[,-]-?\\d)*\\])?";
const CLOCK = "\\d{1,2}:\\d{2}|\\(?(?:sunrise|sunset|dawn|dusk)(?:[+-]\\d{1,2}:\\d{2}\\))?";
const SPAN = `(?:${CLOCK})(?:\\s*-\\s*(?:${CLOCK}))?\\+?`;
const DATES = `${MONTH}(?:\\s*\\d{1,2})?(?:\\s*-\\s*(?:${MONTH}(?:\\s*\\d{1,2})?|\\d{1,2}))?`;
const RULE = new RegExp(`^(?<dates>${DATES}(?:\\s*,\\s*${DATES})*)?\\s*:?\\s*(?<days>(?:${DAY}${NTH}(?:\\s*-\\s*${DAY})?|ph|sh)(?:\\s*,\\s*(?:${DAY}${NTH}(?:\\s*-\\s*${DAY})?|ph|sh))*)?\\s*:?\\s*(?<what>off|closed|open|24/7|${SPAN}(?:\\s*,\\s*${SPAN})*)?$`);
// The date's place in a list of dates ("apr-oct", "nov 1-mar 31", "dec 25"), as month * 100 + day.
function inDates(list, md) {
  return list.split(",").some((part) => {
    const m = new RegExp(`^(${MONTH})\\s*(\\d{1,2})?(?:\\s*-\\s*(?:(${MONTH})\\s*(\\d{1,2})?|(\\d{1,2})))?$`).exec(part.trim());
    const a = (MONTHS.indexOf(m[1]) + 1) * 100, from = a + Number(m[2] || 0);
    const to = m[3] ? (MONTHS.indexOf(m[3]) + 1) * 100 + Number(m[4] || 99) : m[5] ? a + Number(m[5]) : a + Number(m[2] || 99);
    return from <= to ? md >= from && md <= to : md >= from || md <= to;
  });
}
// Which weekday of its month the date is: the 2nd Sunday, and also the 3rd from the end (-3).
function inDays(list, date) {
  const wd = date.getUTCDay(), d = date.getUTCDate(), last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  return (list.match(new RegExp(`${DAY}\\[[^\\]]*\\]|${DAY}\\s*-\\s*${DAY}|${DAY}`, "g")) || []).some((part) => {
    const [a, b] = part.match(new RegExp(DAY, "g")).map((x) => DAYS.indexOf(x)), nth = /\[(.*)\]/.exec(part);
    if (nth) return wd === a && nth[1].split(",").some((n) => { const r = /^(\d)-(\d)$/.exec(n), k = Math.ceil(d / 7); return r ? k >= Number(r[1]) && k <= Number(r[2]) : Number(n) > 0 ? k === Number(n) : -Math.ceil((last - d + 1) / 7) === Number(n); });
    return b == null ? wd === a : a <= b ? wd >= a && wd <= b : wd >= a || wd <= b;
  });
}
// true: open some of that day. false: shut all day. null: not known.
export function openOn(hours, ymd) {
  const date = new Date(ymd + "T00:00:00Z"), text = String(hours ?? "").toLowerCase().trim();
  if (!text || isNaN(date) || text.includes("||")) return null;
  const md = (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
  // "Mo-Fr 08:00-12:00, Sa 10:00-12:00" is two rules, "Mo,We 08:00-12:00,14:00-18:00" is one.
  const rules = text.split(/;|(?<=\d:\d\d\+?|off|closed)\s*,\s*(?=[a-z])/).map((r) => r.trim()).filter(Boolean);
  let open = null, opens = false, sure = true, less = false; // opens: a rule says when it is open, so what no rule names is shut
  for (const rule of rules) {
    const m = RULE.exec(rule);
    if (!m && /^(ph|sh)\s+[^,\s]/.test(rule)) continue; // only on holidays, see below
    if (!m || (!m.groups.what && !m.groups.days && !m.groups.dates)) {
      // Not readable. One that ends in "off" can only shut more days; any other can change everything.
      if (/\b(off|closed)$/.test(rule)) less = true; else sure = false;
      continue;
    }
    const { dates, days, what } = m.groups;
    if (days && !new RegExp(DAY).test(days)) continue; // public and school holidays only: the map doesn't know those
    const shut = what === "off" || what === "closed";
    if (!shut) opens = true;
    if ((dates && !inDates(dates, md)) || (days && !inDays(days, date))) continue;
    open = !shut; sure = true; less = false; // a later rule for the same day wins
  }
  return !sure || (open && less) ? null : open ?? (opens ? false : null);
}
