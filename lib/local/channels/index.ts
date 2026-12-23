/**
 * The channels Clip2Trip knows, and which ones this install uses: CLIP2TRIP_CHANNELS in .env ("instagram",
 * "telegram" or "instagram,telegram"; setup writes it). Installs from before there was a choice have no such line:
 * they use every channel that has a login, Instagram when none has.
 */
import { reloadToken } from '../bot-token.js';
import { sendPinnedReplies, type PinnedReplies } from '../pinned.js';
import type { Store, UseStore } from '../store.js';
import { botNameKey, emptyPoll, mergePolls, runChannel, type Channel, type ChannelDef, type Log, type PollResult } from './channel.js';
import { instagram } from './instagram.js';
import { telegram } from './telegram.js';
import { setting } from '../legacy.js';
import type { SetupIo } from '../prompt.js';
import { errMsg } from '../util.js';

export const CHANNELS: ChannelDef[] = [instagram, telegram];

export function enabledChannels(env: NodeJS.ProcessEnv = process.env): ChannelDef[] {
  const want = (setting('CHANNELS', env) ?? '').toLowerCase().split(/[\s,;+]+/).filter(Boolean);
  const picked = CHANNELS.filter((c) => want.includes(c.id));
  if (picked.length) return picked;
  const ready = CHANNELS.filter((c) => c.ready(env));
  return ready.length ? ready : [instagram];
}

const readyChannels = () => enabledChannels().filter((d) => d.ready(process.env));

/** Is any bot connected? The map's first screen says to do that when not. */
export const botReady = (): boolean => readyChannels().length > 0;

/** Where people find the bot, for the map's "Invite someone". Empty until a channel was read once (its username is kept then). */
export async function botLinks(s: Store, defs = readyChannels()): Promise<{ channel: string; username: string; link: string }[]> {
  const out = [];
  for (const d of defs) {
    const username = (await s.getKv(botNameKey(d.id)))?.split(' ').at(-1);
    if (username) out.push({ channel: d.label, username, link: d.chatLink(username) });
  }
  return out;
}

// ---- reading in the background ------------------------------------------------------------------------

/** How often a `background` channel is read while the app is open. */
const COLLECT_EVERY_MS = 15 * 60_000;
const COLLECTED = 'collected';

/**
 * Store what is waiting on the background channels (no downloads; those wait for Update). What it found is kept for
 * the next Update to report, so its message is right about what is new.
 */
export async function collect(use: UseStore, log: Log = console.error, defs = readyChannels().filter((d) => d.background)): Promise<void> {
  for (const def of defs) {
    try {
      const r = await runChannel(await def.open(log), use, { log, waitMs: 0 });
      if (!r.reels && !r.notes && !r.posts && !r.unknown.length && !r.gaps.length && !r.notices.length) continue;
      await use(async (s) => s.setKv(COLLECTED, JSON.stringify(mergePolls(await readCollected(s), r))));
      log(`[${def.id}] collected ${r.reels} reel(s), ${r.notes} note(s), ${r.newRequests} new join request(s)`);
    } catch (e) {
      log(`[${def.id}] ${errMsg(def.explain?.(e) ?? e)}`);
    }
  }
}

async function readCollected(s: Store): Promise<PollResult> {
  try {
    return { ...emptyPoll(), ...JSON.parse((await s.getKv(COLLECTED)) || '{}') };
  } catch {
    return emptyPoll();
  }
}

/** What the background reads found since the last Update; handed out once. Someone let in or ignored since is left out. */
export async function takeCollected(s: Store): Promise<PollResult> {
  const r = await readCollected(s);
  if (!(await s.getKv(COLLECTED))) return r;
  await s.setKv(COLLECTED, '');
  const waiting = new Set((await s.listJoinRequests()).filter((q) => q.status === 'new').map((q) => q.igsid));
  return { ...r, unknown: r.unknown.filter((u) => waiting.has(u.id)) };
}

/** Read the background channels now and every 15 min while this process runs. .env is read again each time. */
export function startCollecting(use: UseStore, log: Log = console.error): void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    reloadToken();
    await collect(use, log).catch((e) => log(`[channels] ${errMsg(e)}`));
    running = false;
  };
  void run();
  setInterval(() => void run(), COLLECT_EVERY_MS).unref();
}

// ---- "Pinned N places" --------------------------------------------------------------------------------

/** Tell each sender on their own channel (pinned.ts). Senders of a channel that is not in use are left alone. */
export async function tellPinned(
  db: Store | UseStore,
  opts: { log?: Log; now?: () => number; defs?: ChannelDef[] } = {},
): Promise<PinnedReplies> {
  const log = opts.log ?? console.error;
  const defs = opts.defs ?? readyChannels();
  if (!defs.length) return { sent: 0, reels: 0, failed: 0 };
  const open = new Map<string, Promise<Channel>>();
  const defOf = (senderId: string) => defs.find((d) => d.owns(senderId));
  return sendPinnedReplies(
    db,
    async (to, text) => {
      const def = defOf(to)!;
      if (!open.has(def.id)) open.set(def.id, def.open(log));
      await (await open.get(def.id)!).send(to, text);
    },
    { log, now: opts.now, windowOf: (id) => defOf(id)?.pinnedWindowMs ?? null, maxWindowMs: Math.max(...defs.map((d) => d.pinnedWindowMs)) },
  );
}

// ---- setup --------------------------------------------------------------------------------------------

/** Setup: how do people reach the bot? Asked once (`again`: `npm run setup -- --channels`). False = no choice. */
export async function chooseChannels(io: SetupIo, again = false): Promise<boolean> {
  const names = (defs: ChannelDef[]) => defs.map((d) => d.label).join(' + ');
  if (io.check && !setting('CHANNELS') && !readyChannels().length) return (io.todo('not chosen yet: Instagram, Telegram or both'), false);
  if (io.check || (setting('CHANNELS') && !again)) {
    io.ok(`people send places through: ${names(enabledChannels())}`);
    if (!io.check) io.say('(to change it: npm run setup -- --channels)');
    return true;
  }
  const options = [...CHANNELS.map((c) => [c]), CHANNELS];
  const ready = readyChannels();
  const def = options.findIndex((o) => ready.length > 0 && names(o) === names(ready));
  io.say('How do people send places to the bot? Reels, TikToks and YouTube Shorts work on each of them.');
  options.forEach((o, i) => io.say(`  ${i + 1}. ${o.length === 1 ? `${o[0]!.label}: ${o[0]!.about}` : `${names(o)}: everyone picks what they like.`}`));
  for (let tries = 0; tries < 3; tries++) {
    const a = await io.ask(`        1-${options.length}${def >= 0 ? ` (Enter = ${def + 1}, as it is now)` : ''}: `);
    const pick = options[a ? Number(a) - 1 : def];
    if (!pick) {
      io.say(`Type ${options.slice(0, -1).map((_, i) => i + 1).join(', ')} or ${options.length}.`);
      continue;
    }
    io.save({ CLIP2TRIP_CHANNELS: pick.map((c) => c.id).join(',') });
    io.ok(`people send places through: ${names(pick)}`);
    return true;
  }
  io.todo('no choice made; run npm run setup again to go on here');
  return false;
}
