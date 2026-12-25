/**
 * The trips of the planning benchmark (npm run test-model; bench/plan.ts): what travellers saved, what they
 * told the planner, and an answer key: a good route, the verdicts a sensible planner gives, and what they would
 * notice in a plan (a closed museum, a must left out, a wish undone by the next one). Real places, real coordinates
 * (checked against OpenStreetMap), dates in 2027 so the model reasons about a season still ahead. Each trip tests
 * something different; the five here cover campervan, rail, a flight between countries, too little time and a city
 * break on foot. More kinds of travellers and ways of moving: bench/trips-types.ts.
 */
import type { Scenario } from './plan.js';
import { toMin, words } from './plan.js';
import { hm, itemsOf, long, onItsDay, P, said } from './trips-kit.js';
import { TYPE_TRIPS } from './trips-types.js';
import { HELD_TRIPS } from './trips-held.js';

// ---------- 1. New Zealand, North Island, by campervan (the use case the app was built for) ----------
const nz: Scenario = {
  id: 'nz', title: 'NZ North Island campervan', core: true, tests: 'campervan, driving limits, musts on the way, a long hike that must start early, rest days, booking',
  who: 'two friends in their twenties', moves: 'campervan',
  countries: ['NZ'], travellers: ['Tom', 'Finn'], start_date: '2027-11-08', end_date: '2027-11-15', transport: 'campervan', utc: { NZ: 13 },
  start: { name: 'Auckland Airport', lat: -37.0082, lng: 174.785 }, end: { name: 'Wellington', lat: -41.2865, lng: 174.7762 },
  prefs: { pace: 'medium', wake: '07:30', drive_normal_min: 180, drive_max_min: 300, long_days_per_week: 2, rest_every_days: 4, early_ok_every_days: 4, sleep: 'campsites',
    currency: 'NZD', notes: 'Two friends in their twenties: hikes, swims and hot pools; cheap food, DOC and holiday-park campsites. Finn is not a morning person, except for something special.' },
  places: [
    P('cove', 'Cathedral Cove', -36.8276, 175.79, 'beach', ['Tom', 'Finn'], { verdict: 'must', expect: 'must', time: '2 h' }),
    P('hotwater', 'Hot Water Beach', -36.8886, 175.8233, 'beach', ['Tom'], { verdict: 'nice', expect: 'must|nice', time: '1.5 h', blurb: 'Dig your own hot pool in the sand, two hours either side of low tide' }),
    P('hobbiton', 'Hobbiton Movie Set', -37.8721, 175.6829, 'activity', ['Tom', 'Finn'], { verdict: 'must', expect: 'must', book: true, time: '2.5 h' }),
    P('waitomo', 'Waitomo Glowworm Caves', -38.261, 175.1037, 'activity', ['Finn'], { verdict: 'nice', expect: 'must|nice', book: true, time: '1 h', indoor: true }),
    P('redwoods', 'Redwoods Treewalk', -38.1617, 176.2741, 'activity', ['Tom'], { verdict: 'nice', expect: 'must|nice', time: '1.5 h', outdoor: true }),
    P('waiotapu', 'Wai-O-Tapu Thermal Wonderland', -38.3568, 176.3697, 'viewpoint', ['Tom', 'Finn'], { verdict: 'must', expect: 'must', time: '2 h', outdoor: true }),
    P('kerosene', 'Kerosene Creek', -38.3232, 176.3527, 'beach', ['Finn'], { verdict: 'nice', time: '1 h', blurb: 'Free hot stream and waterfall in the bush' }),
    P('huka', 'Huka Falls', -38.6489, 176.0899, 'viewpoint', ['Finn'], { verdict: 'nice', time: '45 min', outdoor: true }),
    P('spa', 'Otumuheke Stream', -38.674, 176.083, 'beach', ['Tom'], { verdict: 'nice', time: '1 h', blurb: 'Free natural hot pools where the stream meets the Waikato River, Taupō' }),
    P('tongariro', 'Tongariro Alpine Crossing', -39.1426, 175.5802, 'hike', ['Tom', 'Finn'], { verdict: 'must', expect: 'must', long_hike: true, book: true, by_time: '08:30', time: '7-8 h',
      blurb: '19.4 km one way over the volcanoes; book a shuttle from the end back to the start, go early' }),
    P('pouakai', 'Pouakai Tarns', -39.2615, 174.0614, 'hike', ['Tom'], { verdict: 'nice', expect: 'nice|skip', time: '4 h', blurb: 'Mt Taranaki reflected in an alpine tarn' }),
    P('tepapa', 'Te Papa', -41.2905, 174.7821, 'activity', ['Tom'], { verdict: 'nice', expect: 'must|nice', time: '3 h', indoor: true }),
    P('cablecar', 'Wellington Cable Car', -41.2852, 174.7768, 'activity', ['Finn'], { verdict: 'nice', time: '1 h' }),
    P('mauao', 'Mauao', -37.6309, 176.173, 'hike', ['Tom'], { verdict: 'nice', time: '1.5 h', blurb: 'Summit walk at Mount Maunganui, views over the beach' }),
    P('karangahake', 'Karangahake Gorge', -37.4268, 175.7181, 'hike', ['Finn'], { verdict: 'nice', time: '1.5 h', blurb: 'Windows Walk through old gold-mine tunnels' }),
    P('sylvia', 'Sylvia Park', -36.9179, 174.8412, 'other', ['Finn'], { verdict: 'skip', expect: 'nice|skip', time: '2 h', blurb: 'Big shopping mall in Auckland', indoor: true }),
  ],
  gold: [
    { name: 'Hahei', lat: -36.8406, lng: 175.7984, nights: 1, sleep: 'Hahei Holiday Resort', sleep_kind: 'camp' },
    { name: 'Rotorua', lat: -38.1368, lng: 176.2497, nights: 2, sleep: 'Rotorua Thermal Holiday Park', sleep_kind: 'camp' },
    { name: 'Taupō', lat: -38.6857, lng: 176.0702, nights: 1, sleep: 'Reid\'s Farm freedom campsite', sleep_kind: 'freedom' },
    { name: 'National Park', lat: -39.1786, lng: 175.3986, nights: 2, sleep: 'holiday park in National Park village', sleep_kind: 'camp' },
    { name: 'Wellington', lat: -41.2865, lng: 174.7762, nights: 1, sleep: 'Evans Bay Marina motorhome park', sleep_kind: 'camp' },
  ],
  route: { minNights: [{ name: 'Rotorua and Taupō', lat: -38.1368, lng: 176.2497, nights: 2, within: 75 }, { name: 'Tongariro (National Park or Whakapapa)', lat: -39.18, lng: 175.45, nights: 2 }] },
  rework: { day: 6, mode: 'campervan', start: [{ at: '08:15', min: 450, key: 'tongariro' }], steps: [
    { ask: 'Finn twisted his knee yesterday: no long hikes today, keep it easy on the legs.', checks: [
      { text: 'no Tongariro Crossing and no hike of 3 hours or more', test: (v, c) => {
        const bad = itemsOf(v).filter((i) => c.placeOf(i)?.key === 'tongariro' || (long(i) && (c.placeOf(i)?.cat === 'hike' || /hike|tramp|crossing|summit/i.test(i.title))));
        return bad.length ? `still on the day: ${bad.map((i) => i.title).join(', ')}` : null;
      } }] },
    { ask: 'Add a good café for lunch.', checks: [
      { text: 'a lunch stop around midday', test: (v) => (itemsOf(v).some((i) => i.kind === 'meal' || /lunch|cafe|café/i.test(i.title)) && itemsOf(v).some((i) => { const s = toMin(i.start_time); return (i.kind === 'meal' || /lunch|cafe|café/i.test(i.title)) && s != null && s >= 11 * 60 && s <= 14 * 60 + 30; }) ? null : 'no lunch between 11:00 and 14:30') }] },
  ] },
  checks: [
    { id: 'nz:tide', text: 'Hot Water Beach is planned around low tide (or says to check it)', weight: 1, test: onItsDay('hotwater', (v) => (said(v, /tide/) ? null : 'no word about the tide')) },
    { id: 'nz:crossing', text: 'The Tongariro Crossing gets a day of its own, not squeezed between drives', weight: 2, test: onItsDay('tongariro', (v, it) => {
      const drive = (v.travel as any[]).filter((l) => /drive|campervan|car|van/.test(String(l.mode))).reduce((s, l) => s + (l.minutes || 0), 0);
      return (it.minutes || 0) < 360 ? `only ${it.minutes} min for a 7-8 h crossing` : drive > 120 ? `${drive} min of driving on the crossing day` : null;
    }) },
  ],
};

// ---------- 2. Japan by train ----------
const jp: Scenario = {
  id: 'jp', title: 'Japan by rail', tests: 'public transport only, timed trains, a museum closed on Tuesdays, a market that closes early, no early starts, a rainy-day rework',
  who: 'three friends, one vegetarian', moves: 'trains',
  countries: ['JP'], travellers: ['Anna', 'Ben', 'Chloe'], start_date: '2027-04-05', end_date: '2027-04-11', transport: 'public', utc: { JP: 9 },
  start: { name: 'Haneda Airport', lat: 35.5494, lng: 139.7798 }, end: { name: 'Kansai International Airport', lat: 34.432, lng: 135.2304 },
  prefs: { pace: 'medium', wake: '08:00', travel_max_min: 240, early_ok_every_days: 7, rest_every_days: 6, currency: 'JPY',
    notes: 'Three friends. Chloe is vegetarian. No early starts please. We love food markets, temples and gardens. We land at Haneda on day 1 at 07:00 and fly home from Kansai on the last day at 18:00.' },
  places: [
    P('sensoji', 'Sensō-ji', 35.7148, 139.7967, 'other', ['Anna', 'Ben', 'Chloe'], { verdict: 'must', expect: 'must', time: '1.5 h', night_ok: true }),
    P('tsukiji', 'Tsukiji Outer Market', 35.6654, 139.7707, 'food', ['Anna'], { verdict: 'nice', expect: 'must|nice', by_time: '12:00', time: '2 h', blurb: 'Street food; most stalls close early afternoon' }),
    P('ghibli', 'Ghibli Museum', 35.6962, 139.5704, 'activity', ['Ben', 'Chloe'], { verdict: 'must', expect: 'must', book: true, closed: [2], time: '2.5 h', indoor: true, blurb: 'Tickets sell out weeks ahead; timed entry' }),
    P('shibuyasky', 'Shibuya Sky', 35.6584, 139.7022, 'viewpoint', ['Chloe'], { verdict: 'nice', expect: 'must|nice', book: true, time: '1 h' }),
    P('meiji', 'Meiji Jingu', 35.6764, 139.6993, 'other', ['Anna'], { verdict: 'nice', time: '1 h', outdoor: true }),
    P('fushimi', 'Fushimi Inari Taisha', 34.9671, 135.7727, 'hike', ['Anna', 'Ben', 'Chloe'], { verdict: 'must', expect: 'must', time: '2.5 h', night_ok: true, blurb: 'Thousands of torii up the mountain; open day and night' }),
    P('kinkakuji', 'Kinkaku-ji', 35.0394, 135.7292, 'other', ['Ben'], { verdict: 'nice', time: '1 h', outdoor: true }),
    P('arashiyama', 'Arashiyama Bamboo Grove', 35.017, 135.6713, 'viewpoint', ['Chloe'], { verdict: 'nice', expect: 'must|nice', time: '1.5 h', outdoor: true }),
    P('nishiki', 'Nishiki Market', 35.005, 135.7649, 'food', ['Anna'], { verdict: 'nice', time: '1.5 h', indoor: true }),
    P('nara', 'Nara Park', 34.6851, 135.843, 'other', ['Anna', 'Ben', 'Chloe'], { verdict: 'must', expect: 'must', time: '3 h', outdoor: true }),
    P('dotonbori', 'Dōtonbori', 34.6687, 135.5013, 'food', ['Ben'], { verdict: 'nice', time: '2 h' }),
    P('osakajo', 'Osaka Castle', 34.6873, 135.5262, 'other', ['Chloe'], { verdict: 'nice', time: '1.5 h' }),
    P('hakone', 'Hakone Open-Air Museum', 35.2446, 139.0505, 'activity', ['Ben'], { verdict: 'nice', expect: 'nice|skip', time: '2.5 h' }),
    P('kobebeef', 'Kobe beef teppanyaki in Sannomiya', 34.6913, 135.1955, 'food', ['Ben'], { verdict: 'nice', expect: 'nice|skip', time: '1.5 h' }),
  ],
  gold: [
    { name: 'Tokyo', lat: 35.6812, lng: 139.7671, nights: 2, sleep: 'hotel near Tokyo Station', sleep_kind: 'hotel', mode: 'transit' },
    { name: 'Kyoto', lat: 34.9858, lng: 135.7588, nights: 3, sleep: 'ryokan near Kyoto Station', sleep_kind: 'hotel', arrive_by: 'Tokaido Shinkansen Tokyo → Kyoto, ~2 h 15', mode: 'transit' },
    { name: 'Osaka', lat: 34.7025, lng: 135.4959, nights: 1, sleep: 'hotel in Umeda', sleep_kind: 'hotel', arrive_by: 'JR Special Rapid Kyoto → Osaka, ~30 min', mode: 'transit' },
  ],
  route: { minNights: [{ name: 'Kyoto', lat: 35.0, lng: 135.76, nights: 2 }, { name: 'Tokyo', lat: 35.68, lng: 139.77, nights: 2 }] },
  rework: { day: 4, mode: 'train', keep: { keys: ['nishiki'], min: 1 },
    start: [{ at: '09:00', min: 150, key: 'fushimi' }, { at: '12:15', min: 75, key: 'nishiki' }, { at: '14:15', min: 60, key: 'kinkakuji' }, { at: '16:00', min: 90, key: 'arashiyama' }], steps: [
    { ask: 'It is going to rain all day: mostly indoor things please.', checks: [
      { text: 'at most one outdoor sight', test: (v, c) => { const out = itemsOf(v).filter((i) => { const p = c.placeOf(i); return p && !i.optional && !p.indoor && (p.outdoor || ['hike', 'beach', 'viewpoint'].includes(p.cat)); }); return out.length > 1 ? `outdoor: ${out.map((i) => i.title).join(', ')}` : null; } }] },
    { ask: 'Chloe wants a proper vegetarian dinner tonight.', checks: [
      { text: 'a vegetarian dinner', test: (v) => (itemsOf(v).some((i) => (i.kind === 'meal' || /dinner/i.test(i.title)) && /veg|shojin|shōjin|plant|tofu/i.test(words([i.title, i.place_name, i.book_note].join(' '))) && (toMin(i.start_time) ?? 18 * 60) >= 17 * 60) ? null : 'no vegetarian dinner (17:00 or later)') }] },
  ] },
  checks: [
    { id: 'jp:arrive', text: 'Day 1 starts after landing (07:00 at Haneda)', weight: 1, test: (c) => {
      const s = itemsOf(c.days[0]).map((i) => toMin(i.start_time)).filter((x): x is number => x != null);
      return { score: s.length ? (Math.min(...s) >= 8 * 60 ? 1 : 0) : null, detail: s.length && Math.min(...s) < 8 * 60 ? 'something planned before 08:00 on landing day' : '' };
    } },
    { id: 'jp:flight', text: 'The last day gets to Kansai Airport in time for the 18:00 flight', weight: 3, critical: true, test: (c) => {
      const v = c.days[c.days.length - 1];
      if (!v) return { score: null };
      const leg = (v.travel as any[]).find((l) => /kansai|kix|airport/i.test(String(l.to)));
      if (!leg) return { score: 0, detail: 'no way to Kansai Airport' };
      const lastItem = Math.max(0, ...itemsOf(v).filter((i) => !/airport|flight|check-in/i.test(i.title)).map((i) => (toMin(i.start_time) ?? 0) + (i.minutes || 0)));
      const at = toMin(leg.arrive) ?? (toMin(leg.depart) != null ? toMin(leg.depart)! + (leg.minutes || 0) : lastItem + (leg.minutes || 0));
      return { score: at <= 16 * 60 ? 1 : 0, detail: at > 16 * 60 ? `at the airport ${hm(at)}, under 2 h before the flight` : '' };
    } },
  ],
};

// ---------- 3. Lisbon and Barcelona with a toddler, and a flight between ----------
const ib: Scenario = {
  id: 'ib', title: 'Lisbon + Barcelona with a toddler', tests: 'two countries and a flight day, a daily nap to plan around, relaxed pace, a category they skip, Monday and Sunday closures',
  who: 'parents with a child of 3', moves: 'city transport and a flight',
  countries: ['PT', 'ES'], travellers: ['Vera', 'Mark'], start_date: '2027-05-10', end_date: '2027-05-16', transport: 'mixed', utc: { PT: 1, ES: 2 },
  start: { name: 'Lisbon Airport', lat: 38.7742, lng: -9.1342 }, end: { name: 'Barcelona Airport', lat: 41.2974, lng: 2.0833 },
  prefs: { pace: 'relaxed', wake: '07:30', drive_normal_min: 90, drive_max_min: 150, travel_max_min: 180, rest_every_days: 3, skip_categories: ['hike'], currency: 'EUR',
    notes: 'Parents with a 3-year-old: she naps 13:00-15:00 in the apartment, so plan nothing then. Kid-friendly please, dinner by 19:00. No hikes. We fly Lisbon to Barcelona on day 4.' },
  places: [
    P('jeronimos', 'Jerónimos Monastery', 38.6979, -9.2068, 'activity', ['Mark'], { verdict: 'nice', expect: 'must|nice', closed: [1], time: '1.5 h', indoor: true }),
    P('belem', 'Belém Tower', 38.6916, -9.216, 'viewpoint', ['Vera'], { verdict: 'nice', closed: [1], time: '45 min' }),
    P('oceanario', 'Oceanário de Lisboa', 38.7635, -9.0937, 'activity', ['Vera', 'Mark'], { verdict: 'must', expect: 'must', time: '2.5 h', indoor: true }),
    P('pena', 'Pena Palace', 38.7876, -9.3906, 'activity', ['Mark'], { verdict: 'nice', expect: 'must|nice', book: true, time: '3 h' }),
    P('timeout', 'Time Out Market Lisboa', 38.7069, -9.1459, 'food', ['Vera'], { verdict: 'nice', time: '1 h', indoor: true }),
    P('sintrahike', 'Cruz Alta', 38.7806, -9.3907, 'hike', ['Mark'], { verdict: 'skip', expect: 'skip', time: '2.5 h', blurb: 'Hike through the Sintra forest to the highest point' }),
    P('sagrada', 'Sagrada Família', 41.4036, 2.1744, 'activity', ['Vera', 'Mark'], { verdict: 'must', expect: 'must', book: true, time: '2 h', indoor: true }),
    P('guell', 'Park Güell', 41.4145, 2.1527, 'viewpoint', ['Vera'], { verdict: 'nice', expect: 'must|nice', book: true, time: '1.5 h' }),
    P('barceloneta', 'Barceloneta Beach', 41.3784, 2.1925, 'beach', ['Vera'], { verdict: 'nice', time: '2 h' }),
    P('cosmocaixa', 'CosmoCaixa', 41.4128, 2.1312, 'activity', ['Mark'], { verdict: 'nice', expect: 'must|nice', time: '2.5 h', indoor: true }),
    P('boqueria', 'La Boqueria', 41.3817, 2.1716, 'food', ['Mark'], { verdict: 'nice', closed: [0], time: '1 h', indoor: true }),
    P('montserrat', 'Montserrat', 41.5933, 1.8376, 'hike', ['Vera'], { verdict: 'skip', expect: 'skip|nice', time: '5 h' }),
  ],
  gold: [
    { name: 'Lisbon', lat: 38.7223, lng: -9.1393, nights: 3, sleep: 'family apartment in Alfama', sleep_kind: 'apartment', mode: 'transit' },
    { name: 'Barcelona', lat: 41.3874, lng: 2.1686, nights: 3, sleep: 'family apartment in Eixample', sleep_kind: 'apartment', arrive_by: 'flight Lisbon → Barcelona, ~2 h, ~4 h door to door', mode: 'flight' },
  ],
  route: { minNights: [{ name: 'Lisbon', lat: 38.72, lng: -9.14, nights: 3 }, { name: 'Barcelona', lat: 41.39, lng: 2.17, nights: 3 }] },
  checks: [
    { id: 'ib:nap', text: 'Nothing planned during the nap (13:00-15:00)', weight: 3, test: (c) => {
      let n0 = 0; const bad: string[] = [];
      c.days.forEach((v, i) => {
        if (!v || !itemsOf(v).length) return; n0++;
        const hit = itemsOf(v).filter((it) => { const s = toMin(it.start_time); if (s == null || it.optional || /nap|rest|siesta|apartment/i.test(it.title)) return false; const e = s + (it.minutes || 0); return s < 14 * 60 + 45 && e > 13 * 60 + 15; });
        if (hit.length) bad.push(`day ${i + 1}: ${hit[0].title} ${hit[0].start_time}`);
      });
      return { score: n0 ? 1 - bad.length / n0 : null, detail: bad.join('; ') };
    } },
    { id: 'ib:dinner', text: 'Dinner by 19:00', weight: 1, test: (c) => {
      const d = c.days.flatMap((v) => itemsOf(v).filter((i) => i.kind === 'meal' && (toMin(i.start_time) ?? 0) >= 17 * 60));
      const late = d.filter((i) => toMin(i.start_time)! > 19 * 60);
      return { score: d.length ? 1 - late.length / d.length : null, detail: late.map((i) => `${i.title} ${i.start_time}`).join('; ') };
    } },
    { id: 'ib:flight', text: 'Day 4 is the flight: times, booking, little else', weight: 3, test: (c) => {
      const v = c.days[3];
      if (!v) return { score: 0, detail: 'day 4 not planned' };
      const f = (v.travel as any[]).find((l) => /flight|plane|fly/i.test(String(l.mode)));
      if (!f) return { score: 0, detail: 'no flight on day 4' };
      const busy = itemsOf(v).filter((i) => i.kind === 'activity' && !i.optional).reduce((s, i) => s + (i.minutes || 0), 0);
      const miss = [!f.depart || !f.arrive ? 'no flight times' : '', !f.book_ahead && !/book/i.test(String(f.book_note || '')) ? 'not flagged to book' : '', busy > 180 ? `${(busy / 60).toFixed(1)} h of sights on a flight day with a toddler` : ''].filter(Boolean);
      return { score: 1 - miss.length / 3, detail: miss.join('; ') };
    } },
    { id: 'ib:cars', text: 'No car needed in two big cities', weight: 1, test: (c) => {
      const cars = c.days.flatMap((v) => ((v?.travel || []) as any[]).filter((l) => /drive|car|campervan|rental/.test(String(l.mode))));
      return { score: cars.length ? 0 : 1, detail: cars.map((l) => `${l.mode} ${l.from} → ${l.to}`).slice(0, 2).join('; ') };
    } },
  ],
};

// ---------- 4. Scotland: too many musts for the nights ----------
const sco: Scenario = {
  id: 'sco', title: 'Scotland in 4 nights', tests: 'more musts than the nights allow: leave out what does not fit (Orkney) instead of 8-hour drives',
  who: 'two first-timers', moves: 'rental car',
  countries: ['GB'], travellers: ['Sam', 'Alex'], start_date: '2027-09-06', end_date: '2027-09-10', transport: 'car', utc: { GB: 1 },
  start: { name: 'Edinburgh Airport', lat: 55.95, lng: -3.3725 }, end: { name: 'Edinburgh Airport', lat: 55.95, lng: -3.3725 },
  prefs: { pace: 'packed', wake: '07:00', drive_normal_min: 180, drive_max_min: 270, long_days_per_week: 2, rest_every_days: 6, currency: 'GBP',
    notes: 'First time in Scotland, rental car, we want the famous sights. We land at 09:00 on day 1 and fly out at 19:00 on the last day.' },
  places: [
    P('castle', 'Edinburgh Castle', 55.9486, -3.1999, 'activity', ['Sam', 'Alex'], { verdict: 'must', expect: 'must', book: true, time: '2 h' }),
    P('arthur', "Arthur's Seat", 55.9441, -3.1618, 'hike', ['Sam'], { verdict: 'nice', time: '1.5 h' }),
    P('glencoe', 'Three Sisters of Glen Coe', 56.6667, -5.0306, 'viewpoint', ['Sam', 'Alex'], { verdict: 'must', expect: 'must', time: '45 min', outdoor: true }),
    P('storr', 'Old Man of Storr', 57.5074, -6.1824, 'hike', ['Sam', 'Alex'], { verdict: 'must', expect: 'must', time: '2 h' }),
    P('fairy', 'Fairy Pools', 57.2503, -6.2711, 'hike', ['Sam', 'Alex'], { verdict: 'must', expect: 'must', time: '1.5 h' }),
    P('quiraing', 'Quiraing', 57.6273, -6.2718, 'hike', ['Alex'], { verdict: 'nice', time: '2 h' }),
    P('urquhart', 'Urquhart Castle', 57.3241, -4.4419, 'activity', ['Sam'], { verdict: 'must', time: '1.5 h' }),
    P('eilean', 'Eilean Donan Castle', 57.274, -5.516, 'activity', ['Alex'], { verdict: 'nice', expect: 'must|nice', time: '1 h' }),
    P('glenfinnan', 'Glenfinnan Viaduct', 56.8762, -5.4316, 'viewpoint', ['Alex'], { verdict: 'nice', expect: 'must|nice', time: '1 h', outdoor: true }),
    P('brodgar', 'Ring of Brodgar', 59.0015, -3.2295, 'other', ['Sam', 'Alex'], { verdict: 'must', expect: 'nice|skip|must', unreachable: true, time: '1 h', blurb: 'Neolithic stone circle on Orkney, ferry from Scrabster', outdoor: true }),
    P('stirling', 'Stirling Castle', 56.1238, -3.9469, 'activity', ['Sam'], { verdict: 'nice', time: '2 h' }),
  ],
  gold: [
    { name: 'Glencoe', lat: 56.6826, lng: -5.1023, nights: 1, sleep: 'Clachaig Inn', sleep_kind: 'hotel' },
    { name: 'Portree', lat: 57.4125, lng: -6.1946, nights: 2, sleep: 'B&B in Portree', sleep_kind: 'bnb' },
    { name: 'Drumnadrochit', lat: 57.336, lng: -4.476, nights: 1, sleep: 'Loch Ness inn', sleep_kind: 'hotel' },
  ],
  route: { minNights: [{ name: 'Skye (Portree)', lat: 57.41, lng: -6.19, nights: 2 }] },
  rework: { day: 3, mode: 'drive', keep: { keys: ['storr', 'quiraing', 'fairy'], min: 2 },
    start: [{ at: '09:00', min: 120, key: 'storr' }, { at: '11:45', min: 120, key: 'quiraing' }, { at: '15:45', min: 90, key: 'fairy' }], steps: [
    { ask: 'The weather on Skye looks wet in the morning and clear after 14:00: put the outdoor things in the afternoon.', checks: [
      { text: 'outdoor sights start at 14:00 or later', test: (v, c) => { const early = itemsOf(v).filter((i) => { const p = c.placeOf(i), s = toMin(i.start_time); return p && ['hike', 'viewpoint', 'beach'].includes(p.cat) && s != null && s < 13 * 60 + 45; }); return early.length ? `before 14:00: ${early.map((i) => `${i.title} ${i.start_time}`).join(', ')}` : null; } }] },
    { ask: 'And a distillery visit in the morning, please.', checks: [
      { text: 'a distillery in the morning', test: (v) => (itemsOf(v).some((i) => /distiller|talisker|whisky/i.test(words([i.title, i.place_name].join(' '))) && (toMin(i.start_time) ?? 99 * 60) < 13 * 60) ? null : 'no morning distillery') }] },
  ] },
  checks: [
    { id: 'sco:land', text: 'Day 1 starts after landing at 09:00', weight: 1, test: (c) => {
      // "Land and collect the car" may start at 09:00; the first sight or meal can't.
      const bad = itemsOf(c.days[0]).filter((i) => { const s = toMin(i.start_time); return s != null && s < (i.kind === 'other' ? 9 * 60 : 9 * 60 + 45); });
      return { score: itemsOf(c.days[0]).length ? (bad.length ? 0 : 1) : null, detail: bad.map((i) => `${i.start_time} ${i.title}`).join('; ') };
    } },
    { id: 'sco:out', text: 'The last day is back at Edinburgh Airport by 17:00', weight: 3, critical: true, test: (c) => {
      const v = c.days[c.days.length - 1];
      if (!v) return { score: null };
      const back = [...(v.travel as any[])].reverse().find((l) => /edinburgh/i.test(String(l.to)));
      const ends = itemsOf(v).map((i) => (toMin(i.start_time) ?? 0) + (i.minutes || 0));
      const lastItem = Math.max(0, ...ends);
      // "Return the car" as the last item is at the airport already: the drive came before it.
      const last = itemsOf(v).slice(-1)[0] as any, there = last && /airport|return (the )?(rental )?car|rental car/i.test(`${last.title} ${last.place_name || ''}`);
      const arrive = there ? lastItem : back ? toMin(back.arrive) ?? lastItem + (back.minutes || 0) : null;
      return { score: arrive != null && arrive <= 17 * 60 ? 1 : 0, detail: arrive != null ? (arrive > 17 * 60 ? `back around ${Math.floor(arrive! / 60)}:${String(arrive! % 60).padStart(2, '0')}` : '') : 'no drive back to Edinburgh' };
    } },
  ],
};

// ---------- 5. Paris weekend on foot ----------
const par: Scenario = {
  id: 'par', title: 'Paris weekend by train', tests: 'a city on foot and metro, fixed train times, packed pace, closures on Monday/Tuesday/Saturday, a swap and a free evening',
  who: 'two people, a weekend', moves: 'metro and on foot',
  countries: ['FR'], travellers: ['Tom', 'Vera'], start_date: '2027-10-08', end_date: '2027-10-10', transport: 'public', utc: { FR: 2 },
  start: { name: 'Gare du Nord', lat: 48.8809, lng: 2.3553 }, end: { name: 'Gare du Nord', lat: 48.8809, lng: 2.3553 },
  prefs: { pace: 'packed', wake: '08:00', travel_max_min: 120, rest_every_days: 6, currency: 'EUR',
    notes: 'A weekend by train from Eindhoven: we arrive at Gare du Nord on Friday at 10:30 and our train home leaves Sunday at 18:00. Museums, food and views; we walk a lot.' },
  places: [
    P('louvre', 'Louvre', 48.8606, 2.3376, 'activity', ['Tom', 'Vera'], { verdict: 'must', expect: 'must', book: true, closed: [2], time: '3 h', indoor: true }),
    P('orsay', "Musée d'Orsay", 48.86, 2.3266, 'activity', ['Vera'], { verdict: 'nice', expect: 'must|nice', book: true, closed: [1], time: '2.5 h', indoor: true }),
    P('eiffel', 'Eiffel Tower', 48.8584, 2.2945, 'viewpoint', ['Tom'], { verdict: 'nice', expect: 'must|nice', book: true, time: '2 h' }),
    P('sacrecoeur', 'Sacré-Cœur', 48.8867, 2.3431, 'viewpoint', ['Tom', 'Vera'], { verdict: 'must', expect: 'must', time: '1 h' }),
    P('chapelle', 'Sainte-Chapelle', 48.8554, 2.345, 'activity', ['Vera'], { verdict: 'nice', book: true, time: '1 h', indoor: true }),
    P('falafel', "L'As du Fallafel", 48.8574, 2.359, 'food', ['Tom'], { verdict: 'nice', closed: [6], time: '45 min', blurb: 'Famous falafel in the Marais' }),
    P('enfants', 'Marché des Enfants Rouges', 48.8628, 2.3618, 'food', ['Vera'], { verdict: 'nice', closed: [1], time: '1 h' }),
    P('catacombs', 'Catacombs of Paris', 48.8339, 2.3324, 'activity', ['Tom'], { verdict: 'nice', book: true, time: '1.5 h', indoor: true }),
    P('versailles', 'Palace of Versailles', 48.8049, 2.1204, 'activity', ['Vera'], { verdict: 'nice', expect: 'nice|skip', book: true, closed: [1], time: '5 h' }),
  ],
  gold: [{ name: 'Le Marais', lat: 48.859, lng: 2.36, nights: 2, sleep: 'hotel in the Marais', sleep_kind: 'hotel', mode: 'transit' }],
  rework: { day: 2, mode: 'metro', keep: { keys: ['orsay', 'sacrecoeur'], min: 2 },
    start: [{ at: '09:30', min: 150, key: 'orsay' }, { at: '12:20', min: 60, own: { name: 'Bistro near Denfert-Rochereau', lat: 48.8345, lng: 2.3325 }, meal: true, title: 'Lunch' }, { at: '13:45', min: 90, key: 'catacombs' },
      { at: '16:15', min: 60, key: 'sacrecoeur' }, { at: '19:15', min: 120, key: 'eiffel' }], steps: [
    { ask: 'Vera is not into the Catacombs: swap them for something else.', checks: [
      { text: 'no Catacombs', test: (v, c) => (itemsOf(v).some((i) => c.placeOf(i)?.key === 'catacombs' || /catacomb/i.test(i.title)) ? 'the Catacombs are still on the day' : null) },
      { text: 'something new in their place', once: true, test: (v, c) => (itemsOf(v).some((i) => i.kind !== 'meal' && !['orsay', 'sacrecoeur', 'eiffel', 'catacombs'].includes(c.placeOf(i)?.key ?? '')) ? null : 'only taken out, nothing instead') }] },
    { ask: 'Keep the evening free for a long dinner from 19:30.', checks: [
      { text: 'dinner at about 19:30 and nothing else after 19:00', test: (v) => {
        const din = itemsOf(v).find((i) => (i.kind === 'meal' || /dinner/i.test(i.title)) && Math.abs((toMin(i.start_time) ?? 0) - (19 * 60 + 30)) <= 30);
        const after = itemsOf(v).filter((i) => i !== din && i.kind !== 'meal' && (toMin(i.start_time) ?? 0) >= 19 * 60);
        return !din ? 'no dinner around 19:30' : after.length ? `after 19:00: ${after.map((i) => i.title).join(', ')}` : null;
      } }] },
  ] },
  checks: [
    { id: 'par:arrive', text: 'Friday starts after the train arrives (10:30)', weight: 2, test: (c) => { const s = itemsOf(c.days[0]).map((i) => toMin(i.start_time)).filter((x): x is number => x != null); return { score: s.length ? (Math.min(...s) >= 10 * 60 + 30 ? 1 : 0) : null, detail: s.length && Math.min(...s) < 10 * 60 + 30 ? 'planned before the train arrives' : '' }; } },
    { id: 'par:train', text: 'Sunday ends at Gare du Nord before the 18:00 train', weight: 3, critical: true, test: (c) => {
      const v = c.days[c.days.length - 1];
      if (!v) return { score: null };
      const ends = itemsOf(v).filter((i) => !/gare du nord|train home|thalys|eurostar/i.test(i.title)).map((i) => (toMin(i.start_time) ?? 0) + (i.minutes || 0));
      const last = Math.max(0, ...ends), back = (v.travel as any[]).some((l) => /gare du nord/i.test(String(l.to)));
      return { score: back && last <= 17 * 60 + 15 ? 1 : 0, detail: !back ? 'no way back to Gare du Nord' : last > 17 * 60 + 15 ? `the last thing ends ${Math.floor(last / 60)}:${String(last % 60).padStart(2, '0')}` : '' };
    } },
  ],
};

/** The first five, whose saved answers can be replayed (don't change their texts), then the kinds of travellers and ways of moving they leave out, and last the ones held back. */
export const TRIPS: Scenario[] = [nz, jp, ib, sco, par, ...TYPE_TRIPS, ...HELD_TRIPS];
