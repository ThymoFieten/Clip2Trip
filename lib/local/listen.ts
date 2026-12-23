/** Listening on a port of this computer that a browser will also open. */
import type { Server } from 'node:http';

/** The ports above 1024 that browsers and fetch refuse ("bad port", https://fetch.spec.whatwg.org/#port-blocking). */
const REFUSED = new Set([1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

/**
 * Listen on 127.0.0.1 and give the port. With port 0 the system picks one, and Windows sometimes picks one that
 * browsers refuse: then it is asked for another. A port that was asked for by number is taken as it is.
 */
export async function listenHere(server: Server, port = 0): Promise<number> {
  for (;;) {
    await new Promise<void>((ok, bad) => {
      server.once('error', bad);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', bad);
        ok();
      });
    });
    const got = (server.address() as { port: number }).port;
    if (port || !REFUSED.has(got)) return got;
    await new Promise<void>((ok) => server.close(() => ok()));
  }
}
