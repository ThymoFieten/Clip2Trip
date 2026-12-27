/** Putting a reel's frames together on a few larger images. */
import { state } from "../base/state.js";
import { spread } from "../store/load.js";

// Pack frames into contact sheets: at least 4 per sheet (fewer images = less of the viewer's usage),
// more only when maxCount forces it. The platform downsizes each image to ~1.2 MP, so 2x2 keeps overlay text readable.
const SHEET_GRIDS = [[2, 2], [3, 2], [3, 3], [4, 3], [4, 4]];
export async function framesToSheets(frames, lim) {
  if (!lim || !Array.isArray(lim.mediaTypes) || !lim.mediaTypes.includes("image/jpeg") || !frames.length) return [];
  const maxCount = Math.max(0, lim.maxCount || 0);
  if (!maxCount) return [];
  const per = Math.max(4, Math.ceil(frames.length / maxCount));
  const [cols, rows] = SHEET_GRIDS.find(([c, r]) => c * r >= per) || SHEET_GRIDS[SHEET_GRIDS.length - 1];
  const tiles = cols * rows;
  let use = frames;
  if (frames.length > tiles * maxCount) use = spread(frames.length, tiles * maxCount).map((i) => frames[i]);
  const imgs = [];
  for (const f of use) {
    const img = new Image(); img.src = "data:image/jpeg;base64," + f.b64;
    try { await img.decode(); imgs.push({ img, idx: f.idx }); } catch {}
  }
  if (!imgs.length) return [];
  const w = imgs[0].img.naturalWidth || 480, hgt = imgs[0].img.naturalHeight || 854;
  const out = [];
  for (let a = 0; a < imgs.length && out.length < maxCount; a += tiles) {
    const group = imgs.slice(a, a + tiles);
    const c = group.length < cols ? group.length : cols, r = Math.ceil(group.length / cols);
    const cv = document.createElement("canvas"); cv.width = c * w; cv.height = r * hgt;
    const g = cv.getContext("2d"); g.fillStyle = "#000"; g.fillRect(0, 0, cv.width, cv.height);
    g.font = "bold 26px system-ui, sans-serif"; g.textBaseline = "top";
    group.forEach(({ img, idx }, i) => {
      const x = (i % cols) * w, y = Math.floor(i / cols) * hgt;
      g.drawImage(img, x, y, w, hgt);
      if (imgs.length === 1) return; // a lone cover image needs no time label
      const label = "#" + idx, tw = g.measureText(label).width;
      g.fillStyle = "rgba(0,0,0,.7)"; g.fillRect(x + 6, y + 6, tw + 16, 36);
      g.fillStyle = "#fff"; g.fillText(label, x + 14, y + 12);
    });
    const blob = await new Promise((res) => cv.toBlob(res, "image/jpeg", 0.85));
    if (blob && (!lim.maxInputBytes || blob.size <= lim.maxInputBytes)) out.push(blob);
  }
  return out;
}
// Why reels go to the model without their frames, in a few words (also in Copy report).
export function imagesWhy() {
  if (state.imagesOff) return "the model refused images earlier in this view";
  if (!state.sampleLimits) return "this view didn't say what it accepts";
  const i = state.sampleLimits.images;
  if (!i) return "this view can't send images";
  if (!Array.isArray(i.mediaTypes) || !i.mediaTypes.includes("image/jpeg")) return "this view takes no JPEG images";
  if (!i.maxCount) return "this view allows 0 images";
  return "the contact sheets couldn't be made";
}
