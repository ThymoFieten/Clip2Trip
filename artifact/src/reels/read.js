/** Reading one reel: asking the model, reading its answer, and asking again when needed. */
import { MAX_PLACES, CATS } from "../base/constants.js";
import { withSchema, clip, jsonObj, listOf, TXT, NUM } from "../base/values.js";
import { state } from "../base/state.js";
import { nameKey } from "../merge.js";
import { fold, localWords } from "../geomatch.js";
import { countryName } from "../base/countries.js";
import { aiName } from "./ai-messages.js";
import { buildPrompt } from "./prompt.js";
import { framesToSheets } from "./contact-sheets.js";
import { validateAnswer } from "./answer.js";
import { EVIDENCE } from "../evidence.js";
import { renderJob } from "../screens/toast.js";

// The answer as JSON (same tolerant reading as sample.json): whole text, a code fence, or first { to last }.
export function parseAnswer(text) {
  const t = String(text || "").trim();
  const tries = [t, (t.match(/```(?:json)?\s*([\s\S]*?)```/) || [])[1], t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)];
  for (const c of tries) { if (!c) continue; try { return JSON.parse(c); } catch {} }
  // Claude's usual slip: a stray quote before a closing bracket (…"check hours.","},{…). Only tried when nothing else reads.
  for (const c of tries) { if (!c) continue; try { return JSON.parse(c.replace(/,\s*"\s*(?=[}\]])/g, "")); } catch {} }
  const e = new Error(`${aiName()}'s answer was not valid JSON`); e.code = "invalid_json"; throw e;
}
// The places of an answer that hit the length limit. Some servers close the JSON themselves (Groq), so it looks whole:
// the last place may be half written. `whole`: the ones before it; `all`: that one too. Null: not a list of places.
function cutPlaces(text) {
  let obj = null;
  try { obj = parseAnswer(text); } catch {}
  if (obj) return Array.isArray(obj.places) && obj.places.length ? { whole: obj.places.slice(0, -1), all: obj.places } : null;
  const t = String(text || ""), from = t.indexOf("[", t.indexOf('"places"'));
  if (from < 0 || t.indexOf('"places"') < 0) return null;
  for (let end = t.lastIndexOf("}"); end > from; end = t.lastIndexOf("}", end - 1)) {
    try { const whole = JSON.parse(t.slice(from, end + 1) + "]"); return { whole, all: whole }; } catch {}
  }
  return null;
}
// To see whether two answers name the same place. nameKey keeps only a-z, so a name in another script (浅草寺) goes by its own letters.
const readKey = (name) => localWords(name).join(" ") || nameKey(name || "") || String(name || "");
const morePrompt = (names) => "\n\nYour earlier answer to this ran out of room after these places: " + JSON.stringify(names).replace(/<\/?reel>/gi, "") +
  ". Reply with ONLY the reel's other places, the ones not in that list, in the same JSON form. When there are none: {\"places\": []}.";
const MORE_ASKS = 3;
export async function askClaude(reel, frames, job, tier = "quick", extra = "") {
  const lim = state.sampleLimits && state.sampleLimits.images;
  let images = !state.imagesOff && lim ? await framesToSheets(frames, lim) : [];
  // Nothing to read: any answer would be made up, and count as a guess.
  if (!images.length && ![reel.caption, reel.note, reel.transcript].some((t) => /[\p{L}\p{N}]/u.test(t || ""))) {
    job.hadImages = false;
    return { unplaced: true, reason: "No text and no images to read" };
  }
  const call = async (imgs, more = "") => {
    const ctl = new AbortController(); job.ctl = ctl;
    if (job.cancelled) ctl.abort();
    const opts = withSchema({ modelTier: tier, signal: ctl.signal, onText: ({ text }) => { job.text = text; renderJob(); } }, reelSchema);
    if (job.fresh) opts.cache = false; // asked again after a bad answer: claude.ai would repeat that one for 5 minutes
    if (imgs.length) opts.images = imgs;
    job.hadImages = imgs.length > 0; // "on screen" evidence counts only when Claude saw images
    const res = await state.sample(buildPrompt(reel, imgs.length, frames.length === 1) + extra + more, opts);
    job.stats[(res.modelTierApplied || tier) === "quick" ? "haiku" : "full"]++;
    if (job.trace) {
      const t = job.trace;
      t.calls++; t.model = res.modelApplied ? clip(String(res.modelApplied), 120) : null; t.tier = res.modelTierApplied || tier; t.images = imgs.length;
      if (res.usage) { t.tokens_in = (t.tokens_in || 0) + (res.usage.input || 0); t.tokens_out = (t.tokens_out || 0) + (res.usage.output || 0); }
    }
    return res;
  };
  const ask = async (more) => { for (;;) {
    try { return await call(images, more); }
    catch (e) {
      if (!e || !images.length) throw e;
      job.text = "";
      if (e.code === "images_unavailable") { state.imagesOff = true; images = []; } // one text-only fallback
      // The model takes images, but fewer (or smaller requests): pack the frames into fewer sheets, also for the next
      // reels. When even one sheet is too much, only this reel is read without frames.
      else if (e.code === "too_many_images" || e.code === "request_too_large") {
        const n = Math.min(images.length - 1, e.maxImages || Infinity);
        if (n > 0) lim.maxCount = n;
        images = n > 0 ? await framesToSheets(frames, lim) : [];
      } else throw e;
    }
  } };
  const res = await ask(""), cut = res.truncated ? cutPlaces(res.text) : null;
  if (!cut) return parseAnswer(res.text);
  // Cut off in the middle of a list (a model with a short answer limit): ask for the places that are still missing.
  const key = (p) => readKey(p && p.place_name);
  let places = cut.whole, rest = cut.all.slice(cut.whole.length), done = false;
  const hadImages = job.hadImages;
  for (let i = 0; i < MORE_ASKS && !done && places.length < MAX_PLACES && !job.cancelled; i++) {
    job.text = "";
    let r;
    // What was read already counts, whatever stops the next question (a used-up quota stops the run at the next reel).
    try { r = await ask(morePrompt(places.map((p) => p && p.place_name))); } catch (e) { if (job.cancelled || (e && e.code === "cancelled")) throw e; break; }
    const c = r.truncated ? cutPlaces(r.text) : null;
    let list = [];
    if (c) list = c.whole;
    else { try { const o = parseAnswer(r.text); list = Array.isArray(o.places) ? o.places : []; done = !r.truncated; } catch { break; } }
    // Asked without images this time: "on screen" is then a guess.
    if (hadImages && !job.hadImages) list = list.map((p) => (p && p.source === "on_screen" ? { ...p, source: "visual" } : p));
    const have = new Set(places.map(key)), fresh = list.filter((p) => p && !have.has(key(p)));
    places = places.concat(fresh);
    rest = c ? c.all.slice(c.whole.length) : [];
    if (!done && !fresh.length) break; // no progress
  }
  job.hadImages = hadImages;
  if (!done && places.length < MAX_PLACES) {
    const have = new Set(places.map(key));
    places = places.concat(rest.filter((p) => p && !have.has(key(p)))); // half written is better than lost
    job.stats.cut = (job.stats.cut || 0) + 1;
  }
  return { places };
}
// What changes the model's reading of a reel; counted up with every change of buildPrompt, so a reel's trace
// (reels.read) says which version read it.
export const PROMPT_V = 2;
const reelSchema = () => ({ name: "places", schema: jsonObj({ places: listOf({ place_name: TXT, search: TXT, region: TXT, country: TXT, precision: { type: "string", enum: ["exact", "area", "region"] }, lat: NUM, lng: NUM,
  category: { type: "string", enum: CATS }, blurb: TXT, time_needed: TXT, source: { type: "string", enum: EVIDENCE }, quote: TXT, unplaced: { type: "boolean" } }), reason: TXT }) });
// The reel's 📍 lines, each once.
const reelText = (reel) => [reel.caption, reel.note].filter(Boolean).join("\n");
const tagsOf = (reel) => [...new Map((reelText(reel).match(/📍(?=[^\n📍]*\p{L})[^\n📍]{2,}/gu) || []).map((t) => [readKey(t), t])).values()];
// The 📍 lines an answer says nothing about. A line is dealt with when all it says is a place's name, its quote or where the
// places are ("📍 Kyoto, Japan" next to "📍 Fushimi Inari"), or when it says more than the name of a place no other line was for.
function tagsLeft(reel, got) {
  const words = (...t) => t.flatMap((s) => localWords(s).concat(fold(s).split(" ").filter(Boolean))), within = (a, b) => a.length > 0 && a.every((w) => b.includes(w));
  const where = got.flatMap((p) => words(p.region, countryName(String(p.country || "").toUpperCase()), p.country)), used = new Set();
  return tagsOf(reel).filter((t) => !within(words(t), where)).filter((t) => {
    const tag = words(t), p = got.find((x) => within(tag, words(x.place_name, x.search, x.source === "visual" ? "" : x.quote).concat(where)));
    if (p) used.add(p);
    return !p;
  }).filter((t) => {
    const p = got.find((x) => !used.has(x) && [x.place_name, x.search].some((n) => within(words(n), words(t))));
    if (p) used.add(p);
    return !p;
  });
}
// How many places the reel's own text promises: its 📍 lines, or "7 hidden gems" (0 = it doesn't say).
function promisedPlaces(reel, tags = tagsOf(reel).length) {
  const text = reelText(reel);
  const n = /(?:^|[^\d.,:])(\d{1,2})\s+(?:[\p{L}'’-]+\s+){0,3}(?:places|spots|gems|stops|temples|shrines|beaches|waterfalls|hikes|walks|viewpoints|cafes|cafés|restaurants|towns|islands|lakes|things to do|things to see)\b/iu.exec(text);
  return Math.min(MAX_PLACES, Math.max(tags, n && Number(n[1]) >= 2 ? Number(n[1]) : 0));
}
const answerPlaces = (raw) => (Array.isArray(raw) ? raw : raw && Array.isArray(raw.places) ? raw.places : raw && raw.place_name && !raw.unplaced ? [raw] : []);
const missedPrompt = (n, names) => `\n\nThe reel's text speaks of about ${n} places. An earlier reading found only these: ` + JSON.stringify(names).replace(/<\/?reel>/gi, "") +
  ". Look again and reply with ONLY the places that are missing from that list, in the same JSON form. When there are none: {\"places\": []}.";
// One reel, from the first question to the final answer. `ask(tier, extra)` asks once (Process waits out limits in it;
// `npm run test-model` asks directly). The quick model reads first. The bigger one steps in when no place can be
// proved, and once more when the text promises more places than were found.
export async function readReel(reel, job, ask) {
  const single = !!(state.sampleLimits && state.sampleLimits.singleModel);
  // A free tier gives the bigger model its own, smaller daily quota: once that is gone the first read counts.
  const big = async (extra) => {
    job.text = ""; job.stats.retried = (job.stats.retried || 0) + 1; renderJob();
    try { return await ask("default", extra); } catch (e) { if (!e || e.code !== "quota_exhausted") throw e; job.noBig = true; return null; }
  };
  let raw = await ask("quick");
  if (!job.cancelled && !job.noBig && !single && !validateAnswer(raw, reel, job.hadImages).evidenced.length) raw = (await big()) || raw;
  const had = job.hadImages, got = answerPlaces(raw).filter(Boolean);
  // Fewer places than 📍 lines is fine when no line is left over.
  const want = got.length && tagsLeft(reel, got).length ? promisedPlaces(reel) : promisedPlaces(reel, 0);
  if (!job.cancelled && got.length && got.length < want) {
    const extra = missedPrompt(want, got.map((p) => p && p.place_name));
    let more = null;
    // What was read already counts, whatever stops this question.
    try { more = job.noBig || single ? await ask("quick", extra) : await big(extra); } catch (e) { if (job.cancelled || (e && e.code === "cancelled")) throw e; }
    const have = new Set(got.map((p) => readKey(p && p.place_name)));
    const fresh = answerPlaces(more).filter((p) => p && p.place_name && !have.has(readKey(p.place_name)))
      .map((p) => (had && !job.hadImages && p.source === "on_screen" ? { ...p, source: "visual" } : p));
    if (fresh.length) { raw = { places: got.concat(fresh).slice(0, MAX_PLACES) }; job.stats.added = (job.stats.added || 0) + fresh.length; }
    job.hadImages = had;
  }
  return raw;
}
