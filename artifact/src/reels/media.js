/** What could be downloaded of a reel, and how long its frames stay. */
import { state } from "../base/state.js";
import { platformName } from "../base/rows.js";
import { aiName } from "./ai-messages.js";

// Frames only exist so Claude can read them. They stay while a reel may be read again (also `unplaced`:
// "Tell Claude where" reads them again) and are deleted, in the same statement, once it is placed or skipped.
export const KEEP_FRAMES = new Set(["new", "processing", "error", "unplaced"]);
// What Update could download for a reel (reels.media_via). Instagram often blocks the video download after a few
// in a row; then only the cover image is left, and a wrong or missing place is not Claude's fault.
export const MEDIA_SEEN = { "yt-dlp": "The video's frames", embed: "The video's frames", cover: "Only the cover image", none: "Only the text" };
export const thinMedia = (r) => !!r && r.kind !== "note" && (r.media_via === "cover" || r.media_via === "none");
export function thinMediaText(r) {
  return (r.media_via === "cover" ? `${platformName(r)} blocked the video: ${aiName()} saw only the cover and text.` : `${platformName(r)} blocked the download: ${aiName()} had only the text.`) + " Try again later.";
}
export function forgetFrames(reel) { state.frames.delete(reel.id); state.frames.delete("p:" + reel.id); }
