/** Is the quote that names a place really in the reel's own texts. Copied into map.html by tools/build-page.mjs. */
import { coreWords, fold, GENERIC, localWords, WORSHIP_FIRST, WORSHIP_LAST } from './geomatch.js';
export const EVIDENCE = ["tag", "caption", "note", "voiceover", "on_screen", "visual"];
export const EVIDENCE_LABEL = { tag: "📍 tag", caption: "caption", note: "note", voiceover: "voiceover", on_screen: "text on screen", visual: "images" };
// Letters of any script kept (fold() keeps only a-z0-9, which would empty "伏見稲荷大社").
export const normText = (t) => String(t ?? "").normalize("NFKC").toLowerCase().replace(/[\s\u200b]+/g, " ").trim();
export function textHas(hay, quote) {
  const q = normText(quote), fq = fold(quote);
  return (q.length >= 2 && normText(hay).includes(q)) || (fq.length >= 3 && fold(hay).includes(fq));
}
// An @handle names a place when it holds the whole name ("@hideandseekcoffee", "@pennyfarthingpubvictoria"). A name of
// one word must be the whole handle: "@queenstown_photos" is somebody's credit, not Queenstown.
// Returns that handle as written in the text, or null.
export const handlesIn = (text) => (String(text || "").match(/@\w[\w.]*/g) || []).map((t) => t.replace(/\.+$/, ""));
// "@queenstown_photos" for Queenstown: the place's one-word name inside a longer handle.
export function creditOnly(handle, f) {
  const x = handle.toLowerCase().replace(/[^a-z0-9]/g, ""), w = fold(f.place_name).split(" ").filter(Boolean);
  return w.length === 1 && x !== w[0] && x.includes(w[0]);
}
export function handleFor(text, f) {
  const names = [f.place_name, f.search].filter(Boolean).flatMap((n) => [n, String(n).replace(/[&+]/g, " and ")]).map((n) => fold(n).split(" ").filter(Boolean));
  return handlesIn(text).find((t) => {
    const x = t.toLowerCase().replace(/[^a-z0-9]/g, "");
    return names.some((w) => { const all = w.join(""); return all.length >= 5 && (w.length > 1 ? x.includes(all) : x === all); });
  }) || null;
}
// The quote must also be about this place: a core word of its name or search in common (when both have Latin words).
// "Temple" alone is none: "hidden temple in Kyoto" doesn't name Kodai-ji Temple.
export function quoteNamesPlace(quote, f) {
  const qw = new Set(coreWords(quote).filter((w) => !WORSHIP_LAST.has(w) && !WORSHIP_FIRST.has(w)));
  if (!fold(quote)) return true;
  const names = [f.place_name, f.search].filter((n) => n && fold(n));
  return !names.length || names.some((n) => coreWords(n).some((w) => qw.has(w)));
}
// → { evidence, evidence_quote }: the claimed source if its quote is really in that text (or in another of the
// reel's texts: then that one); on_screen only when Claude got images; anything else is "visual".
// Models tidy a handle into a name ("Hide & Seek Coffee") that is nowhere in the text, or call it visual: before a
// place counts as a guess, its handle is looked for in the caption and the note.
export function checkEvidence(f, reel, hadImages) {
  const ev = checkQuote(f, reel, hadImages);
  if (ev.evidence !== "visual") return ev;
  for (const [k, text] of [["caption", reel.caption], ["note", reel.note]]) {
    const handle = handleFor(text, f);
    if (handle) return { evidence: k, evidence_quote: handle };
  }
  // The 📍 line is really in the text, but it has only the address ("📍 4B Yên Thế, Hanoi"): the name itself counts
  // when it stands elsewhere in the same texts, whole, and not only inside somebody's @handle.
  if (f.evidence === "tag" && f.evidence_quote) {
    const texts = [["caption", reel.caption], ["note", reel.note], ["voiceover", reel.transcript]];
    if (texts.some(([, t]) => t && textHas(t, f.evidence_quote))) for (const [k, t] of texts) if (t && nameIn(t, f.place_name)) return { evidence: k, evidence_quote: f.place_name };
  }
  return ev;
}
function nameIn(text, name) {
  const t = String(text).replace(/@\w[\w.]*/g, " "), n = fold(name);
  if (localWords(name).length) return normText(t).includes(normText(name));
  return n.length >= 3 && ` ${fold(t)} `.includes(` ${n} `);
}
export function checkQuote(f, reel, hadImages) {
  const quote = f.evidence_quote || "";
  const texts = { caption: reel.caption, note: reel.note, voiceover: reel.transcript };
  const claimed = f.evidence;
  // What was on screen can't be looked up. A name that also stands in a text of the reel counts as that; else the words must at
  // least name this place ("Follow for more!" proves nothing), and the map asks to check the pin (onlyOnScreen).
  if (claimed === "on_screen" && coreWords(f.place_name).some((w) => !GENERIC.has(w))) for (const k of ["caption", "note", "voiceover"]) if (texts[k] && nameIn(texts[k], f.place_name)) return { evidence: k, evidence_quote: f.place_name };
  if (claimed === "on_screen") return hadImages && quote && quoteNamesPlace(quote, f) ? { evidence: "on_screen", evidence_quote: quote } : { evidence: "visual", evidence_quote: null };
  // The quote is one @handle: the model looked up whose account it is (the name can differ: "@alamodeoakbay" is A La Mode
  // Consignment Store), so the handle only has to be in the text, whole. Not for a name that is just a part of it.
  if (claimed !== "visual" && /^@\w[\w.]*$/.test(quote.trim())) {
    if (creditOnly(quote, f)) return { evidence: "visual", evidence_quote: null };
    const is = quote.trim().toLowerCase().replace(/\.+$/, "");
    for (const k of ["caption", "note"]) if (handlesIn(texts[k]).some((t) => t.toLowerCase() === is)) return { evidence: claimed === "tag" && k === "caption" ? "tag" : k, evidence_quote: quote.trim() };
  }
  if (claimed === "visual" || !quote || !quoteNamesPlace(quote, f)) return { evidence: "visual", evidence_quote: null };
  const own = claimed === "tag" ? "caption" : claimed;
  if (texts[own] && textHas(texts[own], quote)) return { evidence: claimed, evidence_quote: quote };
  for (const k of ["caption", "note", "voiceover"]) if (texts[k] && textHas(texts[k], quote)) return { evidence: k, evidence_quote: quote };
  return { evidence: "visual", evidence_quote: null };
}
// Nobody could check this pin's name: only the model read it, from the pictures. pins: every pin of the place. A name read in a second
// reel, found in a text, or a pin somebody placed or confirmed by hand settles it.
export const onlyOnScreen = (pins) => pins.length === 1 && pins[0].evidence === "on_screen" && !pins[0].manual && pins[0].geo_source !== "manual";
// Stored in pins.confidence (merge picks the best-backed pin of a place): checked name + OpenStreetMap highest.
export function evidenceScore(evidence, onOsm, saidUnplaced) {
  if (saidUnplaced) return 0.2;
  if (evidence === "visual") return 0.3;
  return onOsm ? (evidence === "on_screen" ? 0.8 : 0.9) : 0.5;
}
