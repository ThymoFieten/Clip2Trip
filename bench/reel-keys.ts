/** What each sample reel (lib/local/sample-reels.ts) should give, from its caption (read 2026-12-20). */
import type { SavedReel } from '../lib/local/sample-reels.js';
import type { Expect, KeyedReel } from './reels.js';

export const KEYS: Record<string, Expect> = {
  'https://www.tiktok.com/@beautifuldestinations/video/7387775106874952992':
    { country: 'PT', places: ['Praia do Carvalho'], all: true },
  'https://www.instagram.com/reel/DNoOHGTvoFq/':
    { country: 'US', places: ['Roosevelt Baths'], also: ['Saratoga Spa State Park'], all: true },
  'https://www.tiktok.com/@roadynz/video/7538214292923911442':
    { country: 'NZ', places: ['Milford Sound', 'Mount Cook', 'Wanaka', 'Queenstown', 'Kaikoura'], all: true },
  // The caption goes on past what was read for the key: these five at least.
  'https://www.instagram.com/reel/C-vjikSy25k/':
    { country: 'CA', places: ['Hide and Seek Coffee', 'Avenue Gallery', 'A La Mode', 'Penny Farthing', 'Ottavio'] },
  'https://www.instagram.com/reel/C6PZ1JPvZGI/':
    { country: 'CA', places: ['Bottleneck Drive', 'Beanery', "Giant's Head", "Granny's", 'Sun Oka'], also: ['Summerland'], all: true },
  'https://www.instagram.com/reel/De2qTfMP9Vd/':
    { country: 'US', places: ['Skunk Train'], all: true },
  // Named only on screen: the key says how many and where, not which.
  'https://www.tiktok.com/@takashiifromjapan/video/7364038640172895496':
    { country: 'JP', places: [], atLeast: 3 },
  'https://www.tiktok.com/@travel.japan_together/video/7318328025093770497':
    { country: 'JP', places: [], unplaced: true },
  'https://www.tiktok.com/@epicoviajero/video/7363272945222929696':
    { country: 'PT', places: [] },
  'https://www.tiktok.com/@raimeetravel/video/7429815284170493227':
    { country: 'NZ', places: [], atLeast: 5 },
};

/** The same reels with their answer key. */
export const withKeys = (reels: SavedReel[]): KeyedReel[] => reels.map((r) => ({ ...r, ...(KEYS[r.url] ? { expect: KEYS[r.url] } : {}) }));
