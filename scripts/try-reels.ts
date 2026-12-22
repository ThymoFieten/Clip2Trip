/**
 * The reels of the test instance (scripts/try.ts): public posts of creators and tourist offices, no friends' data.
 * Picked on 2026-12-19 for a mix of what the models find hard. Any of them can disappear; seeding then skips it.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Expect, SavedReel } from '../lib/llm/compare.js';
import type { Media } from '../lib/local/media.js';
import type { Store } from '../lib/local/store.js';
import { errText } from '../lib/local/util.js';

interface SeedReel {
  url: string;
  /** What makes it a useful test. */
  tests: string;
  /** The answer key, from the caption (read 2026-12-20): see Expect in lib/llm/compare.ts. */
  expect?: Expect;
}

export const SEED_REELS: SeedReel[] = [
  { url: 'https://www.tiktok.com/@beautifuldestinations/video/7387775106874952992', tests: 'one place, 📍 in the caption',
    expect: { country: 'PT', places: ['Praia do Carvalho'], all: true } },
  { url: 'https://www.instagram.com/reel/DNoOHGTvoFq/', tests: 'one place, only as a handle and in the caption',
    expect: { country: 'US', places: ['Roosevelt Baths'], also: ['Saratoga Spa State Park'], all: true } },
  { url: 'https://www.tiktok.com/@roadynz/video/7538214292923911442', tests: 'five 📍 places',
    expect: { country: 'NZ', places: ['Milford Sound', 'Mount Cook', 'Wanaka', 'Queenstown', 'Kaikoura'], all: true } },
  // The caption goes on past what was read for the key: these five at least.
  { url: 'https://www.instagram.com/reel/C-vjikSy25k/', tests: 'a day of small local places, some not on OpenStreetMap',
    expect: { country: 'CA', places: ['Hide and Seek Coffee', 'Avenue Gallery', 'A La Mode', 'Penny Farthing', 'Ottavio'] } },
  { url: 'https://www.instagram.com/reel/C6PZ1JPvZGI/', tests: 'a town with several places around it',
    expect: { country: 'CA', places: ['Bottleneck Drive', 'Beanery', "Giant's Head", "Granny's", 'Sun Oka'], also: ['Summerland'], all: true } },
  { url: 'https://www.instagram.com/reel/De2qTfMP9Vd/', tests: 'a train in the redwoods: only the operator is named',
    expect: { country: 'US', places: ['Skunk Train'], all: true } },
  // Named only on screen: the key says how many and where, not which.
  { url: 'https://www.tiktok.com/@takashiifromjapan/video/7364038640172895496', tests: 'five-odd temples, named only in the on-screen subtitles',
    expect: { country: 'JP', places: [], atLeast: 3 } },
  { url: 'https://www.tiktok.com/@travel.japan_together/video/7318328025093770497', tests: 'a temple that is never clearly named: guessing is the trap',
    expect: { country: 'JP', places: [], unplaced: true } },
  { url: 'https://www.tiktok.com/@epicoviajero/video/7363272945222929696', tests: 'Spanish, an unnamed "secret" beach: only a street name on screen',
    expect: { country: 'PT', places: [] } },
  { url: 'https://www.tiktok.com/@raimeetravel/video/7429815284170493227', tests: 'a 10-day itinerary, 📍 names only on screen',
    expect: { country: 'NZ', places: [], atLeast: 5 } },
];

const fileOf = (dir: string, url: string) => join(dir, `${createHash('sha256').update(url).digest('hex').slice(0, 12)}.json`);

/**
 * Downloads each reel once and keeps what Claude or another model would get to see (frames, caption) in `dir`, so
 * every comparison and every fresh start reads exactly the same. A reel that fails is skipped and tried again next time;
 * so is one that gave only its cover picture (yt-dlp was missing or refused), which is used until the video comes in.
 */
export async function loadSeeds(
  dir: string,
  fetchMedia: (url: string) => Promise<Media>,
  log: (l: string) => void = console.log,
  seeds: SeedReel[] = SEED_REELS,
): Promise<SavedReel[]> {
  mkdirSync(dir, { recursive: true });
  const out: SavedReel[] = [];
  for (const [i, s] of seeds.entries()) {
    const file = fileOf(dir, s.url);
    const saved = existsSync(file) ? { ...(JSON.parse(readFileSync(file, 'utf8')) as SavedReel), tests: s.tests, expect: s.expect } : null;
    if (saved && (saved.via === 'yt-dlp' || saved.frames.length > 1)) {
      out.push(saved);
      continue;
    }
    try {
      const m = await fetchMedia(s.url);
      if (!m.frames.length && !m.caption) throw new Error(m.warnings.join('; ') || 'nothing found');
      if (saved && m.frames.length <= saved.frames.length) {
        out.push(saved);
        continue;
      }
      const r: SavedReel = { ...s, caption: m.caption, transcript: m.transcript, frames: m.frames, via: m.via };
      writeFileSync(file, JSON.stringify(r));
      out.push(r);
      log(`  reel ${i + 1} of ${seeds.length}: ${m.frames.length} frames (${m.via})`);
    } catch (e) {
      if (saved) out.push(saved);
      else log(`  reel ${i + 1} of ${seeds.length}: skipped, ${errText(e).slice(0, 160)}`);
    }
  }
  return out;
}

/** Puts the reels in the test store as if a friend had sent them. `reset`: also the ones already read, without pins. */
export async function fillStore(s: Store, reels: SavedReel[], reset = false): Promise<number> {
  if (reset) await s.execute(`delete from pins; delete from reel_frames; delete from reels; delete from kv where k like 'claim:%'`);
  const user = (await s.listUsers())[0] ?? (await s.addUser('Test'));
  let added = 0;
  for (const r of reels) {
    const row = await s.insertReel({ mid: `try:${r.url}`, kind: 'ig_reel', status: 'new', user_id: user.id, sender_name: user.name, source: 'try', permalink: r.url, caption: r.caption, transcript: r.transcript, media_via: r.via });
    if (!row) continue; // already there
    await s.replaceFrames(row.id, r.frames);
    added++;
  }
  return added;
}
