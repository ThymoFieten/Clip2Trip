/** Rows from the server as the page uses them, and which links are real posts. */
import { UUID_RE, CATS } from "./constants.js";
import { str } from "./values.js";
import { CC_RE } from "./countries.js";
import { state } from "./state.js";
import { GEO_SOURCES, PRECISIONS } from "../store/pin-changes.js";
import { EVIDENCE } from "../evidence.js";

export function normReel(r) {
  return { id: str(r.id), user_id: str(r.user_id), sender_name: str(r.sender_name) || "Unknown", kind: str(r.kind) || "", caption: str(r.caption), note: str(r.note),
    transcript: str(r.transcript), status: str(r.status) || "", error: str(r.error), received_at: str(r.received_at), reel_video_id: str(r.reel_video_id), permalink: igLink(r.permalink),
    source: sourceOf(r),
    media_via: str(r.media_via), asked: r.asked === true || r.asked === "true",
    has_frames: r.has_frames == null ? null : r.has_frames === true || r.has_frames === "true" };
}
// Where a reel was posted: the server's `source` (instagram/tiktok/youtube; older rows have none), else the link's site.
const PLATFORMS = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube" };
function sourceOf(r) {
  const s = String(r.source || "").toLowerCase();
  if (PLATFORMS[s]) return s;
  const link = igLink(r.permalink) || "";
  return /tiktok\.com\//.test(link) ? "tiktok" : /youtube\.com\//.test(link) ? "youtube" : "instagram";
}
export const platformName = (r) => PLATFORMS[r && r.source] || "Instagram";
// TikTok calls its reels videos; a photo carousel (kind ig_post) is a post everywhere.
export const reelNoun = (r) => r.kind === "ig_post" ? "post" : r.source === "tiktok" ? "video" : r.source === "youtube" ? "short" : "reel";
export function normReq(r) { return { igsid: str(r.igsid), username: r.username ? str(r.username) : null, name: r.name ? str(r.name) : null, status: r.status === "ignored" ? "ignored" : "new", first_at: r.first_at ? str(r.first_at) : null, asked: r.asked_at === undefined ? null : !!r.asked_at }; }
// Where people find the bot (load_map `bots`; an older server sends none, then there is no invite).
export const normBots = (v) => (Array.isArray(v) ? v : []).map((b) => ({ channel: str(b && b.channel), username: str(b && b.username), link: str(b && b.link) })).filter((b) => b.username && /^https:\/\/(ig\.me\/m|t\.me)\/[\w.]+$/.test(b.link));
// A sender id: Instagram's plain number, or another channel's with its name in front ("telegram:123").
export const IGSID_RE = /^(?:[a-z]{2,20}:)?\d{1,30}$/;
const channelName = (id) => { const c = id.includes(":") ? id.split(":")[0] : "instagram"; return c[0].toUpperCase() + c.slice(1); };
export const requester = (r) => r.username ? "@" + r.username + (r.igsid.includes(":") ? " on " + channelName(r.igsid) : "") : channelName(r.igsid) + " user " + r.igsid.slice(-6);
export const joinRequests = () => state.requests.filter((r) => r.status === "new");
export function normUser(u) { return { id: str(u.id), name: str(u.name) || "Someone", slot: Number(u.slot) || 0 }; }
export function normTrip(t) {
  const ids = (v) => (Array.isArray(v) ? v : []).map(str).filter((x) => x && UUID_RE.test(x));
  const country = String(t.country || "").toUpperCase();
  const countries = (Array.isArray(t.countries) ? t.countries : []).map((c) => String(c).toUpperCase()).filter((c) => CC_RE.test(c));
  return { id: str(t.id), name: str(t.name) || "Trip", country, countries: countries.length ? countries : [country], owner_id: str(t.owner_id), created_at: str(t.created_at),
    members: ids(t.members), excluded: ids(t.excluded) };
}
// Only real reel/post pages become links: Instagram reels and posts, TikTok videos, photo posts and share links
// (vm./vt.tiktok.com, tiktok.com/t/), YouTube Shorts. The same shapes as lib/local/links.ts stores.
function igLink(v) {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v), host = u.hostname.toLowerCase(), path = u.pathname;
    if (u.protocol !== "https:") return null;
    const ok = /(^|\.)instagram\.com$/.test(host) ? /^\/(reels?|p|tv)\//.test(path)
      : host === "www.tiktok.com" ? /^\/@[^/]+\/(video|photo)\/\d+$/.test(path) || /^\/t\/[A-Za-z0-9_-]+\/?$/.test(path)
      : host === "vm.tiktok.com" || host === "vt.tiktok.com" ? /^\/[A-Za-z0-9]+\/?$/.test(path)
      : host === "www.youtube.com" ? /^\/shorts\/[A-Za-z0-9_-]{11}$/.test(path) : false;
    return ok ? u.href : null;
  } catch { return null; }
}
export function normPin(p) {
  const c = p.confidence == null || p.confidence === "" ? null : Number(p.confidence);
  let cat = String(p.category || "other").toLowerCase(); if (!CATS.includes(cat)) cat = "other";
  const cc = String(p.country || "").toUpperCase();
  return { id: str(p.id), reel_id: str(p.reel_id), user_id: str(p.user_id), country: CC_RE.test(cc) ? cc : null, place_name: str(p.place_name) || "Unnamed place", region: str(p.region), lat: Number(p.lat), lng: Number(p.lng),
    category: cat, blurb: str(p.blurb), time_needed: str(p.time_needed), confidence: Number.isFinite(c) ? c : null,
    evidence: EVIDENCE.includes(p.evidence) ? p.evidence : null, evidence_quote: p.evidence_quote ? str(p.evidence_quote) : null,
    manual: p.manual === true || p.manual === "t" || p.manual === "true", created_at: str(p.created_at),
    geo_source: GEO_SOURCES.includes(p.geo_source) ? p.geo_source : null, precision: PRECISIONS.includes(p.precision) ? p.precision : null };
}

