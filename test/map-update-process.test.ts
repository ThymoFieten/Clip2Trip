import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveChanges } from '../lib/local/map-api.js';
import type { Store } from '../lib/local/store.js';
import { memStore } from './helpers/mem-store.js';
import { BASE, slice } from './helpers/map-page.js';

// Decision A (2026-12-13): one button. Update pulls and also has Claude read the new reels; the results are saved
// in batches (artifact/map.html saveBatch), so the app asks about one write per ~5 reels instead of one per reel.
// These run the page's own Update + Process code against a real local store, with a fake server and a fake Claude.
const code =
  BASE +
  'const COUNTRIES = { NZ: 1 }; const countryAt = () => "NZ"; const inCountry = () => true; const countryName = (c) => c;' +
  'const sleep = (ms) => new Promise((r) => setTimeout(r, ms / (env.speed || 1))); const uuid4 = () => crypto.randomUUID(); const normPin = (p) => p;' +
  'const SERVER = "host:clip2trip"; const toolValue = (v) => v; const mcpCopy = (e) => String((e && e.message) || e); const sampleCopy = (c) => c;' +
  'const STOP_CODES = new Set(["rate_limited"]), HIDE_CODES = new Set(), RETRY_CODES = new Set();' +
  'const changedPlans = async () => env.plans || []; const renderAll = () => {}, renderJob = () => {}, renderUpdate = () => {}; const toast = (m) => env.toasts.push(m);' +
  'const reelById = (id) => state.reels.find((r) => r.id === id); const pinsForReel = (id) => state.pins.filter((p) => p.reel_id === id);' +
  'const loadData = env.loadData, loadFrames = async () => [], locateAll = async (l) => { if (env.locate) await env.locate(); return l.map((f) => ({ ...f, geo_source: "osm" })); };' +
  'const askPatiently = (...a) => env.ask(...a); const queuePinCopy = () => {}; const noteProblem = (w, e) => env.problems.push(e);' +
  slice('const canProcess', 'function normReel') +
  slice('// ---------- Writes', '// Trips: a trip follows') + slice('function nameKey', 'function distanceKm') +
  slice('// Frames only exist so Claude', '// The answer as JSON') +
  slice('// What changes the model', '// A short hiccup') +
  slice('// ---------- Geo match', '// ---------- end geo match') +
  slice('// ---------- Evidence', '// ---------- end evidence') +
  slice('function validateResult(r)', '// ---------- Geo match') +
  slice('async function retryCall(fn)', '// ---------- Map ----------') +
  slice('// One button (decision A', '$("updateBtn").addEventListener') +
  '; return { runUpdate, processNew, saveBatch, statusChange, outbox, applyOutbox, sendOutbox };';

const answer = { places: [{ place_name: 'Roys Peak', search: 'Roys Peak Track', country: 'NZ', lat: -44.6, lng: 169.05, category: 'hike', precision: 'exact', source: 'tag', quote: 'Roys Peak Track' }] };

async function setup(rounds: number[], opts: { pullMs?: number; askMs?: number; loadMs?: number; failAsk?: (n: number) => string | null } = {}) {
  const s = await memStore();
  const writes: any[][] = [];
  let mid = 0, asked = 0;
  const pulled: any[][] = [];
  const addReels = async (n: number) => {
    for (let i = 0; i < n; i++) await s.execute(`insert into reels (mid, kind, status, caption) values ('m${mid++}', 'ig_reel', 'new', 'Best hike 📍 Roys Peak Track')`);
  };
  const state: any = { mode: 'sql', sample: {}, reels: [], pins: [], frames: new Map(), job: null, updating: null, evidenceCols: false };
  const env: any = {
    toasts: [] as string[],
    problems: [] as unknown[],
    loadData: async () => {
      if (opts.loadMs) await new Promise((r) => setTimeout(r, opts.loadMs)); // over MCP a reload takes a while
      state.reels = (await s.execute('select id::text, kind, status, error, caption, user_id from reels order by received_at')).map((r) => ({ ...r }));
      state.pins = (await s.execute('select id::text, reel_id::text, place_name from pins')).map((r) => ({ ...r }));
      if (env.after) env.after(); // the page's loadData shows the outbox on top
    },
    ask: async () => {
      const n = ++asked; // two reels are read at once: each call keeps its own number
      await new Promise((r) => setTimeout(r, opts.askMs ?? 5));
      const fail = opts.failAsk && opts.failAsk(n);
      if (fail) throw { code: fail, message: fail };
      return answer;
    },
  };
  // The server: one pull stores what came in; reels of the later rounds are still downloading when it answers
  // (status processing) and turn new one round per 150 ms, as the server goes on by itself.
  let pulls = 0;
  state.mcp = {
    callTool: async (_srv: string, tool: string, args: any) => {
      assert.equal(tool, 'pull');
      pulls++;
      let resultsSaved;
      if (args && args.results) { await saveChanges(s, args.results); resultsSaved = true; pulled.push(args.results); }
      await new Promise((r) => setTimeout(r, opts.pullMs ?? 30));
      const [now = 0, ...later] = rounds;
      await addReels(now);
      for (const n of later) for (let i = 0; i < n; i++) await s.execute(`insert into reels (mid, kind, status, caption) values ('m${mid++}', 'ig_reel', 'processing', 'Best hike 📍 Roys Peak Track')`);
      (async () => {
        for (const n of later) {
          await new Promise((r) => setTimeout(r, 150));
          await s.execute(`update reels set status = 'new' where id in (select id from reels where status = 'processing' order by received_at limit ${n})`);
        }
      })();
      return { reels: now + later.reduce((a, b) => a + b, 0), mediaReady: now, remaining: later.reduce((a, b) => a + b, 0), resultsSaved };
    },
  };
  const write = async (c: any) => { writes.push(c); return saveChanges(s, c); };
  const page = new Function('state', 'write', 'env', code)(state, write, env);
  env.after = page.applyOutbox;
  await env.loadData();
  const settle = async () => { for (let i = 0; i < 2000 && (state.job || state.updating || state.procStarting); i++) await new Promise((r) => setTimeout(r, 10)); };
  return { s, state, env, page, writes, addReels, settle, pulled, asked: () => asked, pulls: () => pulls };
}
const count = async (s: Store, q: string) => Number((await s.execute(q))[0]!.n);

test('Update reads every reel it brings in, the last round too, in few writes', async () => {
  const t = await setup([3, 4, 5], { loadMs: 300 });
  t.env.speed = 40; // the 4 s between looks at the map
  await t.addReels(2); await t.env.loadData(); // already waiting before Update
  await t.page.runUpdate();
  await t.settle();
  assert.equal(await count(t.s, "select count(*)::int as n from reels where status = 'placed'"), 14, 'all 14 placed, incl. the last round');
  assert.equal(await count(t.s, 'select count(*)::int as n from pins'), 14);
  assert.equal(await count(t.s, 'select count(*)::int as n from reel_frames'), 0);
  assert.equal(t.asked(), 14, 'each reel read once');
  assert.equal(t.state.lastJob.stats.placed, 14);
  // 14 reels: before this change 1 claim + 14 pin writes + a claim per round. Now 1 claim + batches.
  assert.ok(t.writes.length <= 8, `${t.writes.length} writes`);
  assert.ok(t.writes.length < 14);
  assert.equal(t.state.pins.length, 14, 'the page shows the pins');
  assert.equal(t.pulls(), 1, 'one pull, in the click: the app refuses a later one');
});

// The app refused the write ("This tool only runs right after you act in this Artifact"), as call() hands it on.
function gatedPage(t: Awaited<ReturnType<typeof setup>>) {
  const gate = { clicked: false };
  const page = new Function('state', 'write', 'env', code)(t.state, async (c: any) => {
    if (!gate.clicked) throw { code: 'needs_click', message: 'This tool only runs right after you act in this Artifact' };
    t.writes.push(c); return saveChanges(t.s, c);
  }, t.env);
  t.env.after = page.applyOutbox;
  return { page, gate };
}

test('the desktop app saves only right after a click: results wait in the outbox, on the map, and go with the next click', async () => {
  const t = await setup([]);
  await t.addReels(7); await t.env.loadData();
  const { page, gate } = gatedPage(t);
  await page.processNew(); // started by Update, long after its click: not even the claim goes through
  assert.equal(t.asked(), 7, 'every reel read');
  assert.equal(await count(t.s, "select count(*)::int as n from reels where status = 'new'"), 7, 'nothing on the computer yet');
  assert.equal(page.outbox.size, 7);
  assert.equal(t.state.pins.length, 7, 'on the map already: nothing to press');
  const lj = t.state.lastJob;
  assert.equal(lj.stats.placed, 7);
  assert.equal(lj.stats.error, 0, 'not counted as failed');
  assert.equal(t.env.toasts.length, 0, 'quiet');
  await t.env.loadData(); // Update's 4 s look at the map: the server still has them waiting
  assert.equal(t.state.pins.length, 7, 'still shown');
  await page.processNew();
  assert.equal(t.asked(), 7, 'no reel is read (and paid for) twice');
  await page.sendOutbox(); // a click elsewhere comes too late: still refused, still waiting
  assert.equal(page.outbox.size, 7);
  assert.equal(t.env.problems.length, 0, 'a refused send is not a problem');
  gate.clicked = true;
  await page.sendOutbox(); // any click in the map
  assert.equal(await count(t.s, "select count(*)::int as n from reels where status = 'placed'"), 7);
  assert.equal(await count(t.s, 'select count(*)::int as n from reel_frames'), 0);
  assert.deepEqual(t.writes.map((w) => w.filter((c: any) => c.type === 'place_reel').length), [7], 'one write');
  assert.equal(page.outbox.size, 0);
  await t.env.loadData();
  assert.equal(t.state.pins.length, 7);
});

test('Update takes the waiting results along in its pull', async () => {
  const t = await setup([]);
  await t.addReels(3); await t.env.loadData();
  const { page } = gatedPage(t);
  await page.processNew();
  assert.equal(page.outbox.size, 3);
  t.state.api = 3; // an older server would drop them: then they wait for a click
  t.state.mcp = { callTool: async (_s: string, _t: string, args: any) => {
    if (args.results) await saveChanges(t.s, args.results);
    return { reels: 0, remaining: 0, resultsSaved: !!args.results };
  } };
  await page.runUpdate();
  await t.settle();
  assert.equal(await count(t.s, "select count(*)::int as n from reels where status = 'placed'"), 3);
  assert.equal(page.outbox.size, 0);
  assert.equal(t.asked(), 3, 'not read again');
});

test('a reel that is gone or settled elsewhere drops out of the outbox on the next load', async () => {
  const t = await setup([]);
  await t.addReels(2); await t.env.loadData();
  const { page } = gatedPage(t);
  await page.processNew();
  const [a, b] = [...page.outbox.keys()];
  await t.s.execute(`delete from reels where id = '${a}'`);
  await t.s.execute(`update reels set status = 'skipped' where id = '${b}'`);
  await t.env.loadData();
  assert.equal(page.outbox.size, 0);
  assert.equal(t.state.pins.length, 0);
});

test('results are saved 5 reels to a write', async () => {
  const t = await setup([]);
  await t.addReels(12); await t.env.loadData();
  await t.page.processNew();
  assert.equal(await count(t.s, "select count(*)::int as n from reels where status = 'placed'"), 12);
  const saves = t.writes.filter((w) => w.some((c) => c.type === 'place_reel'));
  assert.deepEqual(saves.map((w) => w.filter((c) => c.type === 'place_reel').length), [5, 5, 2]);
  assert.equal(t.writes.length, 4, '1 claim + 3 saves');
});

test('places are looked up while the next reels are read, two reels read at once, one lookup at a time', async () => {
  const t = await setup([], { askMs: 40 });
  let now = 0, most = 0, beside = 0, asking = 0, mostAsking = 0;
  const ask = t.env.ask;
  t.env.ask = async () => { if (now) beside++; mostAsking = Math.max(mostAsking, ++asking); try { return await ask(); } finally { asking--; } };
  t.env.locate = async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 40)); now--; };
  await t.addReels(12); await t.env.loadData();
  await t.page.processNew();
  assert.equal(await count(t.s, "select count(*)::int as n from reels where status = 'placed'"), 12);
  assert.equal(t.state.lastJob.done, 12);
  assert.equal(most, 1);
  assert.equal(mostAsking, 2, 'the next reel is read while this one is');
  assert.ok(beside >= 9, `reels are read during lookups (${beside})`);
  // With your own model (npm start) one call at a time: a laptop has one GPU, a free tier a limit per minute.
  const u = await setup([], { askMs: 20 });
  u.state.sample.provider = { id: 'ollama' };
  let busy = 0, most2 = 0;
  const ask2 = u.env.ask;
  u.env.ask = async () => { most2 = Math.max(most2, ++busy); try { return await ask2(); } finally { busy--; } };
  await u.addReels(4); await u.env.loadData();
  await u.page.processNew();
  assert.equal(most2, 1);
});

test('a stop (usage limit) still saves what was read; the rest stays new and its claims are released', async () => {
  const t = await setup([], { failAsk: (n) => (n === 4 ? 'rate_limited' : null) });
  await t.addReels(7); await t.env.loadData();
  await t.page.processNew();
  assert.equal(await count(t.s, "select count(*)::int as n from reels where status = 'placed'"), 3);
  assert.equal(await count(t.s, "select count(*)::int as n from reels where status = 'new'"), 4);
  assert.equal(await count(t.s, "select count(*)::int as n from kv where k like 'claim:%'"), 0, 'claims released');
});

test('a batch save is one transaction: a failing statement saves nothing and the reels stay queued', async () => {
  const t = await setup([]);
  await t.addReels(2); await t.env.loadData();
  const [a, b] = t.state.reels;
  const job = { stats: { error: 0 } };
  const batch = t.page.saveBatch(job);
  batch.add(a, t.page.statusChange(a, 'error', 'x'), { error: 1 });
  batch.add(b, { q: 'insert into no_such_table values (1)', ids: [], done: async () => {} }, { error: 1 }); // fails
  await assert.rejects(batch.flush());
  assert.equal(await count(t.s, "select count(*)::int as n from reels where status = 'new'"), 2, 'the first statement was rolled back too');
  assert.equal(batch.unsaved(), 2, 'still queued');
  assert.equal(job.stats.error, 0);
});

test('no Claude in this view: Update only pulls', async () => {
  const t = await setup([2]);
  t.state.sample = null;
  await t.page.runUpdate();
  await t.settle();
  assert.equal(t.asked(), 0);
  assert.equal(await count(t.s, "select count(*)::int as n from reels where status = 'new'"), 2);
});

