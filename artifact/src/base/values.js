/** Turning loose values into clean ones, and the JSON shapes asked of a model. */
import { state } from "./state.js";

export const str = (v) => (v == null ? null : String(v));
export const clip = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s; };
export const txtOr = (v, n) => (v == null || v === "" ? null : clip(String(v), n));
export const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

// The answer's shape, for endpoints that can enforce one (npm start: the server passes it on). claude.ai's sample has
// no such option, and an option it doesn't know may be an error, so there it stays the words of the prompt.
export const jsonObj = (props) => ({ type: "object", properties: props, required: Object.keys(props), additionalProperties: false });
export const TXT = { type: "string" }, NUM = { type: "number" };
export const listOf = (props) => ({ type: "array", items: jsonObj(props) });
export const withSchema = (opts, schema) => (state.sample && state.sample.provider ? { ...opts, schema: schema() } : opts);

// A tool's JSON answer, whatever wrapper the runtime puts around it.
export function toolValue(p, depth = 0) {
  if (p == null || depth > 6) return null;
  if (typeof p === "string") { try { return JSON.parse(p); } catch { return null; } }
  if (Array.isArray(p)) {
    const t = p.find((b) => b && b.type === "text" && typeof b.text === "string");
    return t ? toolValue(t.text, depth + 1) : p;
  }
  if (typeof p === "object") {
    if ("payload" in p) { const v = toolValue(p.payload, depth + 1); if (v != null) return v; }
    if (p.structuredContent) return p.structuredContent;
    if (Array.isArray(p.content)) return toolValue(p.content, depth + 1);
    return p;
  }
  return null;
}
