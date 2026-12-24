import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSrc } from '../artifact/tools/load-src.mjs';

// The street map (artifact/src/map, phone/map-copy.js): which base map a view gets, and how map pieces reach the
// computer (few batched calls, retried on the app's rate limit).
function load(state: any, standIns = {}) {
  const doc = { documentElement: { dataset: {} as Record<string, string> }, getElementById: () => null };
  return loadSrc(['base/constants.js', 'map/', 'reels/retries.js'], {
    state, document: doc, window: {}, toast: () => {}, toolValue: (v: unknown) => v, sleep: (ms: number) => new Promise((r) => setTimeout(r, ms / 50)), ...standIns,
  });
}

test('base map: the street map on the computer, its copy on a phone, else the outlines', () => {
  assert.equal(load({ mode: 'sql', host: 'up' }).wantedBase(), 'osm-light');
  assert.equal(load({ mode: 'sql', host: 'none' }).wantedBase(), 'outline-light', 'a phone: the tools are declared but nothing answers');
  assert.equal(load({ mode: 'cloud', mapCopy: new Set(['0-0-0']) }).wantedBase(), 'copy-light');
  for (const mode of ['cloud', 'mock', 'pending', 'none']) assert.equal(load({ mode }).wantedBase(), 'outline-light', mode);
});

test('map pieces: many requests go out in few map_files calls; a rate limit waits and tries again', async () => {
  const calls: string[][] = [];
  let limited = 1;
  const state: any = {
    mode: 'sql',
    mcp: {
      async callTool(_server: string, tool: string, args: any) {
        assert.equal(tool, 'map_files');
        calls.push(args.paths);
        if (limited-- > 0) throw new Error('Host tool rate limit exceeded — try again shortly.');
        return { files: Object.fromEntries(args.paths.map((p: string) => [p, { b64: Buffer.from(p).toString('base64'), cached: true }])) };
      },
    },
  };
  const page = load(state);
  const paths = Array.from({ length: 90 }, (_, i) => `planet/v/14/${i}/1.pbf`);
  const got = await Promise.all(paths.map((p) => page.askPiece(p)));
  assert.equal(new TextDecoder().decode(got[7]), paths[7]);
  assert.ok(calls.length <= 4, `${calls.length} calls`); // 90 paths = 3 batches of ≤ 40, plus 1 retried call
  assert.ok(calls.every((c) => c.length <= 40));
});

test('map pieces kept in the browser: tiles, fonts and symbols yes; styles and the tile index no', () => {
  const { pieceCache } = load({ mode: 'sql' });
  for (const p of ['planet/v/3/1/2.pbf', 'fonts/Noto Sans Regular/0-255.pbf', 'sprites/ofm_f384/ofm.json', 'sprites/ofm_f384/ofm@2x.png']) assert.ok(pieceCache.keep(p), p);
  for (const p of ['styles/positron', 'planet']) assert.ok(!pieceCache.keep(p), p);
});

test('tool calls wait and retry on the app rate limit (not map_files, which queues itself)', async () => {
  const { patientMcp } = load({}, { sleep: () => Promise.resolve() });
  let n = 0;
  const m = patientMcp({ async callTool(_s: string, tool: string) { if (n++ < 2) throw new Error('Host tool rate limit exceeded — try again shortly.'); return tool; }, other() { return this; } });
  assert.equal(await m.callTool('host:clip2trip', 'execute_sql', {}), 'execute_sql');
  assert.equal(n, 3);
  n = 0;
  await assert.rejects(m.callTool('host:clip2trip', 'map_files', {}), /rate limit/);
  assert.equal(patientMcp(null), null);
  // The app's capability object is frozen: wrapping it must still work (a Proxy throws here).
  const frozen = Object.freeze({ async callTool() { return 'ok'; }, listTools() { return 'list'; } });
  const w = patientMcp(frozen);
  assert.equal(await w.callTool('host:clip2trip', 'query', {}), 'ok');
  assert.equal(w.listTools(), 'list');
});

test('outline shapes: rings across the date line get continuous longitudes, pole rings close along the pole', () => {
  const { unwrapRing } = load({});
  const fiji = unwrapRing([[179, -16], [-179.5, -16.5], [-179.8, -17], [179, -16]]);
  assert.ok(fiji.every((p: number[], i: number) => !i || Math.abs(p[0] - fiji[i - 1][0]) < 180));
  assert.equal(fiji.length, 4);
  const ant = unwrapRing([[-180, -70], [-60, -65], [60, -68], [180, -70]]);
  assert.deepEqual(ant.slice(-3), [[180, -85], [-180, -85], [-180, -70]]);
});

test('map copy for phones: coarse tiles for the region, fine ones only around the pins, across the date line too', () => {
  const { copyTiles } = loadSrc(['phone/map-copy.js']);
  const one = copyTiles([{ lat: -36.83, lng: 175.79 }]);
  assert.ok(one.length < 40, `${one.length} tiles for one pin`);
  assert.ok(one.includes('0-0-0') && one.includes('10-1012-624'));
  assert.deepEqual(copyTiles([{ lat: -36.83, lng: 175.79 }, { lat: -36.831, lng: 175.791 }]), one, 'a pin next door needs nothing new');
  const fiji = copyTiles([{ lat: -17, lng: 179.99 }]).filter((k: string) => k.startsWith('10-'));
  assert.ok(fiji.some((k: string) => k.startsWith('10-1023-')) && fiji.some((k: string) => k.startsWith('10-0-')));
});

test('map copy for phones: one write at a time, up to the size limit, only what is missing, gone pins cleaned up', async () => {
  const docs = new Map<string, any>(), writes: string[] = [];
  let busy = 0;
  const doc = (path: string) => ({
    get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
    set: async (v: any) => { assert.equal(++busy, 1, 'writes overlap'); await new Promise((r) => setTimeout(r, 1)); busy--; docs.set(path, structuredClone(v)); writes.push(path); },
    delete: async () => { docs.delete(path); },
  });
  const cove = { lat: -36.83, lng: 175.79 }, kyoto = { lat: 34.97, lng: 135.77 };
  const state: any = { mode: 'sql', host: 'up', db: { doc }, pins: [cove, kyoto] };
  const run = (limit: number) => loadSrc(['phone/map-copy.js'], {
    state, COPY_MAX_BYTES: limit, hasMap: true, osmOff: false, window: {}, OSM_HOST: 'h/', pieceQueue: [], piecesInFlight: 0, clone: structuredClone, hashText: (t: string) => t,
    phoneCopy: { on: true }, phoneCopyOn: async () => true, canPlan: () => true, dbTry: (f: () => unknown) => f(), sleep: async () => {},
    noteProblem: (_w: string, e: unknown) => { throw e; }, console: { warn() {} },
    osmStyle: async () => ({ version: 8, sources: {}, layers: [] }),
    askPiece: async (p: string) => (p === 'planet' ? new TextEncoder().encode('{"tiles":["h/t/{z}/{x}/{y}"]}') : new Uint8Array()),
  }).copyMap();
  const tiles = () => [...docs.keys()].filter((k) => k.startsWith('tiles/'));
  await run(300);
  const size = docs.get(tiles()[0]!).gz.length;
  assert.equal(tiles().length, Math.ceil(300 / size), 'stops at the limit');
  assert.ok(docs.has('tiles/0-0-0'), 'coarse levels first');
  await run(45e6);
  const all = tiles().length;
  assert.equal(writes.filter((w) => w.startsWith('tiles/')).length, all, 'nothing is copied twice');
  state.pins = [cove];
  await run(45e6);
  assert.ok(tiles().length < all);
  assert.deepEqual(tiles().map((k) => k.slice(6)).sort(), Object.keys(docs.get('map/tiles').sizes).sort());
});
