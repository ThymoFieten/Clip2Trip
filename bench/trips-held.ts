/**
 * Two trips held back (Scenario.held). Written on 2026-12-25, after the prompts and checks, and nothing was ever improved by looking at
 * what went wrong on them: they tell whether a change helps in general or only on the trips it was made for. The report gives
 * only their scores. When you have looked into one, take `held` off and write another.
 */
import type { Scenario } from './plan.js';
import { isOutdoor, toMin, words } from './plan.js';
import { hm, itemsOf, P } from './trips-kit.js';

const start = (i: any) => toMin(i.start_time);
const end = (i: any) => (toMin(i.start_time) ?? 0) + (i.minutes || 0);
/** At the airport in time on the last day: `by` in minutes after midnight. */
const airport = (id: string, text: string, by: number, name: RegExp) => ({ id, text, weight: 3, critical: true, test: (c: any) => {
  const v = c.days[c.days.length - 1];
  if (!v) return { score: 0, detail: 'the last day is not planned' };
  const l = [...(v.travel as any[])].reverse().find((x) => name.test(words(x.to))), last = Math.max(0, ...itemsOf(v).filter((i) => !/airport|flight|check-in|rental car|return the car/i.test(i.title)).map(end));
  if (!l) return { score: 0, detail: 'no way to the airport' };
  const at = Math.max(toMin(l.arrive) ?? 0, last + (toMin(l.arrive) == null ? l.minutes || 0 : 0));
  return { score: at <= by + 5 ? 1 : 0, detail: at > by + 5 ? `there at ${hm(at)}` : '' };
} });

const mex: Scenario = {
  id: 'mex', title: 'Mexico City and Oaxaca', held: true, who: 'a couple, one vegetarian', moves: 'metro, taxis, a long-distance bus',
  tests: 'museums closed on Mondays, a market that is only there on Sundays, a long bus or a flight between two cities; then a mezcal tasting and an upset stomach',
  countries: ['MX'], travellers: ['Lena', 'Hugo'], start_date: '2027-10-14', end_date: '2027-10-20', transport: 'public', utc: { MX: -6 },
  start: { name: 'Mexico City International Airport', lat: 19.4361, lng: -99.0719 }, end: { name: 'Oaxaca International Airport', lat: 16.9999, lng: -96.7266 },
  prefs: { pace: 'medium', wake: '08:00', travel_max_min: 240, rest_every_days: 5, currency: 'MXN', sleep: 'small hotels',
    notes: 'Lena is vegetarian. No rental car. We land in Mexico City on Thursday at 09:00 and fly home from Oaxaca on the last day at 17:00. We like food, crafts and old places.' },
  places: [
    P('anthro', 'National Museum of Anthropology', 19.426, -99.1863, 'activity', ['Lena', 'Hugo'], { verdict: 'must', expect: 'must', closed: [1], time: '3 h', indoor: true, price: 100 }),
    P('teoti', 'Teotihuacan', 19.6925, -98.8438, 'activity', ['Lena', 'Hugo'], { verdict: 'must', expect: 'must', time: '4 h', outdoor: true, price: 100, blurb: 'Pyramids an hour north of the city; go early, there is no shade' }),
    P('frida', 'Frida Kahlo Museum', 19.3552, -99.1625, 'activity', ['Lena'], { verdict: 'nice', expect: 'must|nice', closed: [1], book: true, time: '1.5 h', indoor: true, price: 320 }),
    P('xochi', 'Xochimilco', 19.2573, -99.103, 'activity', ['Hugo'], { verdict: 'nice', time: '3 h', outdoor: true }),
    P('alban', 'Monte Albán', 17.0439, -96.7678, 'activity', ['Lena', 'Hugo'], { verdict: 'must', expect: 'must', time: '3 h', outdoor: true, price: 100 }),
    P('domingo', 'Museum of the Cultures of Oaxaca', 17.0659, -96.7232, 'activity', ['Lena'], { verdict: 'nice', closed: [1], time: '1.5 h', indoor: true, price: 100 }),
    P('tlaco', 'Tlacolula Sunday Market', 16.9544, -96.4753, 'food', ['Hugo'], { verdict: 'nice', closed: [1, 2, 3, 4, 5, 6], time: '2 h', blurb: 'Big Zapotec market, Sundays only' }),
    P('agua', 'Hierve el Agua', 16.8657, -96.276, 'viewpoint', ['Hugo'], { verdict: 'nice', time: '3 h', outdoor: true }),
    P('cancun', 'Cancún beach clubs', 21.1354, -86.7461, 'beach', ['Hugo'], { verdict: 'skip', expect: 'skip', time: '2 days' }),
  ],
  gold: [
    { name: 'Mexico City', lat: 19.4204, lng: -99.1625, nights: 3, sleep: 'small hotel in Roma Norte', sleep_kind: 'hotel', mode: 'transit' },
    { name: 'Oaxaca', lat: 17.0654, lng: -96.7237, nights: 3, sleep: 'small hotel in the centre', sleep_kind: 'hotel', arrive_by: 'flight of 1 h 15, or a bus of 6-7 h', mode: 'flight' },
  ],
  route: { minNights: [{ name: 'Mexico City', lat: 19.42, lng: -99.16, nights: 2 }, { name: 'Oaxaca', lat: 17.06, lng: -96.72, nights: 2 }] },
  rework: { day: 5, mode: 'taxi', keep: { keys: ['alban'], min: 1 }, start: [{ at: '09:30', min: 180, key: 'alban' }, { at: '14:00', min: 60, own: { name: 'Mercado 20 de Noviembre', lat: 17.0586, lng: -96.7269 }, meal: true, title: 'Lunch at the market' }], steps: [
    { ask: 'Add a mezcal tasting after 17:00, with what it costs.', fixed: ['alban'], checks: [
      { text: 'a mezcal tasting from 17:00 on, with a price', test: (v) => { const m = itemsOf(v).find((i) => /mezcal/i.test(`${i.title} ${i.place_name || ''}`)); return !m ? 'no mezcal tasting' : (start(m) ?? 0) < 17 * 60 ? `at ${m.start_time}` : m.cost == null ? 'no price' : null; } }] },
    { ask: 'Hugo has an upset stomach: nothing before 11:00 today.', checks: [
      { text: 'nothing before 11:00', test: (v) => { const e = itemsOf(v).filter((i) => (start(i) ?? 1440) < 11 * 60 && !/rest|slow|sleep|breakfast/i.test(i.title)); return e.length ? `${e[0].title} at ${e[0].start_time}` : null; } }] },
  ] },
  checks: [airport('mex:flight', 'At Oaxaca airport by 15:30 for the 17:00 flight', 15 * 60 + 30, /airport|\boax\b/)],
};

const irl: Scenario = {
  id: 'irl', title: 'The Irish west coast by car', held: true, who: 'father and grown-up daughter', moves: 'rental car',
  tests: 'a boat to an island that sells out and leaves early, narrow roads, a place in another country they skip; then a wet morning and an evening with music',
  countries: ['IE'], travellers: ['Kees', 'Marit'], start_date: '2027-06-03', end_date: '2027-06-08', transport: 'car', utc: { IE: 1 },
  start: { name: 'Shannon Airport', lat: 52.702, lng: -8.9248 }, end: { name: 'Shannon Airport', lat: 52.702, lng: -8.9248 },
  prefs: { pace: 'medium', wake: '08:00', drive_normal_min: 150, drive_max_min: 240, long_days_per_week: 2, rest_every_days: 5, early_ok_every_days: 4, currency: 'EUR', sleep: 'B&Bs',
    notes: 'Father and daughter with a rental car. Short walks, sea views, live music in pubs. We land on Thursday at 11:00 and fly home on the last day at 17:00.' },
  places: [
    P('moher', 'Cliffs of Moher', 52.9715, -9.4309, 'viewpoint', ['Kees', 'Marit'], { verdict: 'must', expect: 'must', time: '2 h', outdoor: true, price: 15 }),
    P('skellig', 'Skellig Michael', 51.7711, -10.5408, 'activity', ['Kees', 'Marit'], { verdict: 'must', expect: 'must', book: true, by_time: '10:00', time: '5 h', price: 150, blurb: 'Landing boats leave Portmagee around 08:30; tickets sell out months ahead' }),
    P('slea', 'Slea Head Drive', 52.0987, -10.4631, 'viewpoint', ['Kees', 'Marit'], { verdict: 'must', expect: 'must', time: '3 h', outdoor: true }),
    P('inch', 'Inch Beach', 52.142, -9.98, 'beach', ['Marit'], { verdict: 'nice', time: '1 h' }),
    P('distil', 'Dingle Distillery', 52.1417, -10.289, 'activity', ['Kees'], { verdict: 'nice', time: '1 h', indoor: true, price: 20 }),
    P('muckross', 'Muckross House', 52.018, -9.5042, 'activity', ['Marit'], { verdict: 'nice', time: '1.5 h', indoor: true, price: 9 }),
    P('dunloe', 'Gap of Dunloe', 52.014, -9.638, 'hike', ['Kees'], { verdict: 'nice', time: '3 h' }),
    P('causeway', "Giant's Causeway", 55.2408, -6.5116, 'viewpoint', ['Marit'], { verdict: 'skip', expect: 'skip', time: '2 h', blurb: 'On the north coast of Northern Ireland' }),
  ],
  gold: [
    { name: 'Doolin', lat: 53.0159, lng: -9.3773, nights: 1, sleep: 'B&B in Doolin', sleep_kind: 'bnb' },
    { name: 'Dingle', lat: 52.1409, lng: -10.2689, nights: 2, sleep: 'B&B in Dingle', sleep_kind: 'bnb' },
    { name: 'Portmagee', lat: 51.8856, lng: -10.3651, nights: 1, sleep: 'B&B at the harbour', sleep_kind: 'bnb' },
    { name: 'Killarney', lat: 52.0599, lng: -9.5044, nights: 1, sleep: 'B&B in Killarney', sleep_kind: 'bnb' },
  ],
  route: { minNights: [{ name: 'the Dingle peninsula', lat: 52.14, lng: -10.27, nights: 1 }] },
  rework: { day: 3, mode: 'drive', keep: { keys: ['slea', 'distil'], min: 2 }, start: [{ at: '10:00', min: 180, key: 'slea' }, { at: '15:00', min: 60, key: 'distil' }], steps: [
    { ask: 'It rains until 13:00: indoor things first, the coast after that.', checks: [
      { text: 'nothing outdoors before 13:00', test: (v, c) => { const e = itemsOf(v).filter((i) => { const p = c.placeOf(i); return p && isOutdoor(p) && (start(i) ?? 1440) < 12 * 60 + 45; }); return e.length ? `${e[0].title} at ${e[0].start_time}` : null; } }] },
    { ask: 'End the day in a pub with live music.', checks: [
      { text: 'a pub or music from 19:00 on', test: (v) => (itemsOf(v).some((i) => /pub|music|session/i.test(`${i.title} ${i.place_name || ''}`) && end(i) > 19 * 60 + 30) ? null : 'no music in the evening') }] },
  ] },
  checks: [airport('irl:flight', 'Back at Shannon Airport by 15:00 for the 17:00 flight', 15 * 60, /shannon|airport/)],
};

export const HELD_TRIPS: Scenario[] = [mex, irl];
