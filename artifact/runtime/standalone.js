// Clip2Trip standalone runtime: what claude.ai gives the map artifact (window.claude.use("mcp" | "sample" | "db" |
// "user")), answered by this computer's Clip2Trip server instead (`npm start`, lib/web/server.ts). The server injects
// this file and window.__CLIP2TRIP__ = { token, ai } before artifact/map.html, so the page itself does not change:
//   mcp    callTool(server, tool, args) → POST /api/tool, the same tools as the desktop app's host:clip2trip
//   sample (prompt, {images, modelTier, signal, onText}) → POST /api/llm, the model set up in .env (lib/llm);
//          one call, no page tools (limits().tools = false, so the planner uses its inline path)
//   db     the artifact storage's doc/collection calls → GET/POST /api/db (kept in the local store)
//   user   isOwner() = true (one owner per install)
// Besides those: claude.phone = { get(), set(on) }, "Show map on phone" (lib/web/phone.ts), on the computer itself;
// claude.onPhone = true on a phone that came in that way.
// Inside claude.ai window.claude already exists and this file does nothing. No keys ever reach the page: the
// server holds them. Plain script on purpose (no build step); test/standalone-runtime.test.ts runs it in Node.
function createStandalone(cfg, fetchImpl) {
  const doFetch = fetchImpl || ((u, o) => fetch(u, o));
  const base = cfg.base || "";
  const fail = (code, message, retryable) => { const e = new Error(message); e.code = code; if (retryable) e.retryable = true; return e; };

  async function api(path, body, signal) {
    let res;
    try {
      res = await doFetch(base + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json", "x-clip2trip-token": cfg.token },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
    } catch (e) {
      if (signal && signal.aborted) throw fail("cancelled", "Stopped.");
      throw fail("server_unavailable", cfg.phone ? "Your computer isn't answering. Is it on, with npm start running, and is this phone on the same Wi-Fi (or Tailscale)?"
        : "The Clip2Trip server is not answering. Is `npm start` still running?", true);
    }
    let j = null;
    try { j = await res.json(); } catch {}
    if (!res.ok) {
      const e = fail((j && j.code) || "upstream_error", (j && j.message) || "HTTP " + res.status, j && j.retryable);
      if (j && typeof j.retryAfterMs === "number") e.retryAfterMs = j.retryAfterMs;
      if (j && typeof j.maxImages === "number") e.maxImages = j.maxImages;
      throw e;
    }
    return j;
  }

  // ---- mcp: the server's tools, answered like the desktop app answers them ({content: [{type: "text", text}]}).
  const mcp = {
    async callTool(_server, tool, args, opts) {
      const r = await api("/api/tool", { tool, args: args || {} }, opts && opts.signal);
      if (r && r.isError) {
        const t = (r.content || []).find((b) => b && b.type === "text");
        throw fail("tool_error", (t && t.text) || "error in " + tool);
      }
      return r;
    },
  };

  // ---- sample: the configured model.
  const ai = cfg.ai || null;
  async function b64(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  // A per-minute limit (free tiers have tight ones) is waited out here, as long as the provider asks, at most three
  // times per call; the wait shows where the answer would stream in, and Cancel ends it. After that the error is
  // marked `waited`, so the page does not wait all over again.
  const WAITS = cfg.waits || [20000, 60000, 60000];
  const pause = (ms, signal) => new Promise((ok, bad) => {
    const stop = () => { clearTimeout(t); bad(fail("cancelled", "Stopped.")); };
    const t = setTimeout(() => { if (signal) signal.removeEventListener("abort", stop); ok(); }, ms);
    if (signal) signal.addEventListener("abort", stop, { once: true });
  });
  async function askModel(body, opts) {
    for (let i = 0; ; i++) {
      try { return await api("/api/llm", body, opts.signal); }
      catch (e) {
        if (e.code !== "rate_limited") throw e;
        if (i >= WAITS.length) { e.waited = true; throw e; }
        const ms = e.retryAfterMs == null ? WAITS[i] : e.retryAfterMs + (cfg.waits ? 0 : 1000);
        if (typeof opts.onText === "function") { try { opts.onText({ text: "Limit per minute reached. Trying again in " + Math.ceil(ms / 1000) + " s…" }); } catch {} }
        await pause(ms, opts.signal);
        if (typeof opts.onText === "function") { try { opts.onText({ text: "" }); } catch {} }
      }
    }
  }
  async function sample(prompt, opts) {
    opts = opts || {};
    if (opts.signal && opts.signal.aborted) throw fail("cancelled", "Stopped.");
    const content = [];
    for (const img of opts.images || []) content.push({ type: "image", mediaType: img.type || "image/jpeg", data: await b64(img) });
    content.push({ type: "text", text: String(prompt) });
    const tier = opts.modelTier === "quick" ? "quick" : "default";
    const r = await askModel({ tier, json: true, ...(opts.schema ? { schema: opts.schema } : {}), messages: [{ role: "user", content }] }, opts);
    if (typeof opts.onText === "function") { try { opts.onText({ text: r.text }); } catch {} }
    return { text: r.text, modelApplied: r.model, modelTierApplied: tier, truncated: !!r.truncated, ...(r.usage ? { usage: r.usage } : {}) };
  }
  sample.limits = async () => {
    const caps = (ai && ai.caps) || {};
    return {
      images: caps.vision && caps.maxImages > 0 ? { mediaTypes: ["image/jpeg"], maxCount: caps.maxImages, maxInputBytes: caps.maxImageBytes } : null,
      tools: false,
      // Both tiers are one model: a second read "with the default model" would ask the same model again.
      singleModel: !!(ai && ai.singleModel),
    };
  };
  sample.provider = ai ? { id: ai.provider, label: ai.label, name: ai.name, models: ai.models, problem: ai.problem || null } : null;

  // ---- db: documents by path, the artifact storage's calls (the page's memDb is the reference).
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const uuid = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
  let docs = new Map(), rev = -1, writing = Promise.resolve();
  const subs = new Set();
  const inColl = (coll, path) => path.startsWith(coll + "/") && !path.slice(coll.length + 1).includes("/");
  const meta = { fromCache: false, hasPendingWrites: false };
  const snapOf = (path) => { const v = docs.get(path); return { id: path.split("/").pop(), exists: v !== undefined, data: () => clone(v), metadata: meta }; };
  const qsnap = (coll) => { const list = [...docs.keys()].filter((p) => inColl(coll, p)).sort().map(snapOf); return { docs: list, size: list.length, empty: !list.length, docChanges: () => [], metadata: meta }; };
  const affects = (s, path) => (s.doc ? s.path === path : inColl(s.path, path));
  const tell = (paths) => { for (const s of subs) if (paths.some((p) => affects(s, p))) setTimeout(() => subs.has(s) && s.next(s.doc ? snapOf(s.path) : qsnap(s.path)), 0); };
  function take(r) {
    if (r.rev < rev) return; // an answer from before our own last write
    if (r.docs) {
      const next = new Map(Object.entries(r.docs)), changed = [];
      for (const [p, v] of next) if (JSON.stringify(v) !== JSON.stringify(docs.get(p))) changed.push(p);
      for (const p of docs.keys()) if (!next.has(p)) changed.push(p);
      docs = next;
      if (changed.length) tell(changed);
    }
    rev = r.rev;
  }
  let ready = null;
  const loaded = () => (ready ??= api("/api/db").then(take).catch((e) => { ready = null; throw e; }));
  async function fresh() {
    await loaded(); await writing;
    take(await api("/api/db?since=" + rev));
  }
  async function poll() {
    try {
      if (rev >= 0) take(await api("/api/db?since=" + rev));
    } catch { /* the server may be restarting; try again next round */ }
  }
  if (cfg.pollMs !== 0 && typeof setInterval === "function") {
    const t = setInterval(() => { if (typeof document === "undefined" || document.visibilityState !== "hidden") poll(); }, cfg.pollMs || 4000);
    if (t && typeof t.unref === "function") t.unref(); // Node (tests): never keeps the process alive
  }
  // Writes go one after another; the local copy changes only once the server has saved.
  function save(path, data, was) {
    const run = writing.then(async () => {
      await loaded();
      const r = await api("/api/db", { ops: [{ path, data: data === undefined ? null : data, ...(was === undefined ? {} : { was }) }] });
      if (r.conflict) return false;
      if (data === undefined) docs.delete(path); else docs.set(path, clone(data));
      if (r.rev === rev + 1) rev = r.rev; else poll(); // another tab wrote in between: fetch everything
      tell([path]);
      return true;
    });
    writing = run.catch(() => {});
    return run;
  }
  const watch = (s) => { subs.add(s); loaded().then(() => subs.has(s) && s.next(s.doc ? snapOf(s.path) : qsnap(s.path)), (e) => s.error && s.error(e)); return () => subs.delete(s); };
  const doc = (path) => ({
    id: path.split("/").pop(), path,
    // Reads ask the server: the copy here is as old as the last poll, and a plan edit is made from what it reads.
    get: async () => { await fresh(); return snapOf(path); },
    // Write only if the document is still `was` (what get gave; null = there was none): false when another tab or a phone
    // changed it in between. data null deletes.
    swap: async (was, data) => save(path, data === null ? undefined : data, was),
    set: async (v) => save(path, v),
    update: async (v) => {
      await loaded();
      if (!docs.has(path)) throw fail("invalid_argument", "no such document");
      return save(path, { ...docs.get(path), ...clone(v) });
    },
    delete: async () => save(path, undefined),
    onSnapshot: (next, error) => watch({ doc: true, path, next, error }),
    collection: (sub) => collection(path + "/" + sub),
  });
  const collection = (path) => ({
    path,
    doc: (id) => doc(path + "/" + (id || uuid())),
    get: async () => { await fresh(); return qsnap(path); },
    onSnapshot: (next, error) => watch({ doc: false, path, next, error }),
  });
  const db = { doc, collection };

  const user = { isOwner: async () => true };
  const phone = { get: () => api("/api/phone"), set: (on) => api("/api/phone", { on }) };
  return { mcp, sample: ai ? sample : null, db, user, phone };
}
if (typeof window !== "undefined" && !window.claude && window.__CLIP2TRIP__) {
  const rt = createStandalone(window.__CLIP2TRIP__);
  const onPhone = !!window.__CLIP2TRIP__.phone;
  window.claude = { standalone: true, onPhone, phone: onPhone ? null : rt.phone, use: (name) => rt[name] || null };
}
