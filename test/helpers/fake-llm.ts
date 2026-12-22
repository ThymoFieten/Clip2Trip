import { createServer } from 'node:http';

// A fake model endpoint on 127.0.0.1: records every request (path, headers, JSON body) and answers with `reply`.
export interface Seen { path: string; headers: Record<string, string | string[] | undefined>; body: any }
export type Reply = (req: Seen, n: number) => { status?: number; json?: unknown; headers?: Record<string, string>; delayMs?: number };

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
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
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
