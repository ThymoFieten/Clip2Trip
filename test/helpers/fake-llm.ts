import { createServer } from 'node:http';

// A fake model endpoint on 127.0.0.1: records every request (path, headers, JSON body) and answers with `reply`.
export interface Seen { path: string; headers: Record<string, string | string[] | undefined>; body: any }
export type Reply = (req: Seen, n: number) => { status?: number; json?: unknown; headers?: Record<string, string>; delayMs?: number };

/** The ports above 1024 that fetch and browsers refuse ("bad port", https://fetch.spec.whatwg.org/#port-blocking). */
const FETCH_REFUSES = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

export async function fakeEndpoint(reply: Reply) {
  const seen: Seen[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const s: Seen = { path: req.url ?? '', headers: req.headers, body: raw ? JSON.parse(raw) : null };
    seen.push(s);
    const r = reply(s, seen.length);
    if (r.delayMs) await new Promise((ok) => setTimeout(ok, r.delayMs));
    if (res.destroyed) return;
    res.writeHead(r.status ?? 200, { 'content-type': 'application/json', ...r.headers });
    res.end(JSON.stringify(r.json ?? {}));
  });
  // Windows can hand out a port that fetch refuses: then take the next one.
  for (;;) {
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
    if (!FETCH_REFUSES.has((server.address() as { port: number }).port)) break;
    await new Promise<void>((ok) => server.close(() => ok()));
  }
  server.unref(); // a test that fails before close() must not keep the whole run open
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    url,
    seen,
    close: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections(); }),
  };
}

/** OpenAI chat-completions answer with this text. */
export const chatAnswer = (text: string, finish = 'stop', model = 'fake-model') => ({ model, choices: [{ message: { role: 'assistant', content: text }, finish_reason: finish }] });
