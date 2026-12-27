/** What each sample reel (lib/local/sample-reels.ts) should give, from its caption (read 2026-12-20) or what is on screen. Points: OpenStreetMap, 2026-12-25. */
import type { SavedReel } from '../lib/local/sample-reels.js';
import type { Expect, KeyedReel } from './reels.js';

export const KEYS: Record<string, Expect> = {
  'https://www.tiktok.com/@beautifuldestinations/video/7387775106874952992':
    { country: 'PT', places: [{ name: 'Praia do Carvalho', lat: 37.0867, lng: -8.4317 }], all: true },
  'https://www.instagram.com/reel/DNoOHGTvoFq/':
    { country: 'US', places: [{ name: 'Roosevelt Baths', lat: 43.0539, lng: -73.8027 }], also: ['Saratoga Spa State Park'], all: true },
  'https://www.tiktok.com/@roadynz/video/7538214292923911442':
    { country: 'NZ', places: [
      { name: 'Milford Sound', lat: -44.6456, lng: 167.897, km: 15 }, { name: 'Mount Cook', aka: ['Aoraki'], lat: -43.665, lng: 170.12, km: 15 }, // the fiord or the village; the peak or the village
      { name: 'Wanaka', lat: -44.6, lng: 169.136, km: 25 }, { name: 'Queenstown', lat: -45.0322, lng: 168.661, km: 10 }, { name: 'Kaikoura', lat: -42.4005, lng: 173.6811, km: 10 }], all: true },
  // The caption goes on past what was read for the key: these five at least.
  'https://www.instagram.com/reel/C-vjikSy25k/':
    { country: 'CA', places: ['Hide and Seek Coffee', 'Avenue Gallery', 'A La Mode', { name: 'Penny Farthing', lat: 48.4267, lng: -123.315 }, { name: 'Ottavio', lat: 48.4267, lng: -123.3135 }] },
  'https://www.instagram.com/reel/C6PZ1JPvZGI/':
    { country: 'CA', places: ['Bottleneck Drive', { name: 'Beanery', lat: 49.6013, lng: -119.6838 }, { name: "Giant's Head", lat: 49.5858, lng: -119.6681 }, { name: "Granny's", lat: 49.605, lng: -119.6701 }, { name: 'Sun Oka', lat: 49.5627, lng: -119.6308 }], also: ['Summerland'], all: true },
  'https://www.instagram.com/reel/De2qTfMP9Vd/':
    { country: 'US', places: [{ name: 'Skunk Train', lat: 39.4335, lng: -123.58, km: 35 }], all: true },
  // Named only on screen: the key says how many and where, not which.
  'https://www.tiktok.com/@takashiifromjapan/video/7364038640172895496':
    { country: 'JP', places: [], atLeast: 3 },
  'https://www.tiktok.com/@travel.japan_together/video/7318328025093770497':
    // On screen near the end: "Yokokuji temple", "around 30 min from Kyoto station"; the gate has its mountain name, 立願山.
    { country: 'JP', places: [{ name: 'Yokokuji', aka: ['Yokoku-ji', '楊谷寺', 'Yanagidani Kannon', '柳谷観音'], lat: 34.9142, lng: 135.6529 }], also: ['Kyoto'], all: true },
  'https://www.tiktok.com/@epicoviajero/video/7363272945222929696':
    { country: 'PT', places: [] },
  'https://www.tiktok.com/@raimeetravel/video/7429815284170493227':
    { country: 'NZ', places: [], atLeast: 5 },
};

/** The same reels with their answer key. */
export const withKeys = (reels: SavedReel[]): KeyedReel[] => reels.map((r) => ({ ...r, ...(KEYS[r.url] ? { expect: KEYS[r.url] } : {}) }));
