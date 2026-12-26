/**
 * More trips for the planning benchmark: the kinds of travellers and the ways of moving the first five leave out
 * (bench/trips.ts). Inspired by the traveller profiles of Trip+ (arXiv 2606.21169) and TREK (2607.26977), the
 * groups that disagree of GroupTravelBench (2605.25200) and the disruptions of "Replan, Repair, or Edit?" (2609.19654).
 *
 * What counts as right, as decided on 2026-12-21: when people want opposite things the group splits for a few
 * hours and the day says who does what; a budget is soft (10% over is small, over without showing it is not); a change
 * touches the minimum and says what was dropped; where no bus goes, a taxi or tour with price and booking note, never a
 * rental car; what someone can't do is swapped for a version that fits, else left out with a word about it; open time
 * gets fitting ideas marked as extra. core = the small set of a normal run.
 */
import type { Ctx, Scenario } from './plan.js';
import { isOutdoor, km, saidOn, toMin, words } from './plan.js';
import { hm, itemsOf, P, resting } from './trips-kit.js';

const legs = (v: any) => (v ? (v.travel as any[]) : []);
const modeIs = (l: any, re: RegExp) => re.test(words(`${l.mode} ${l.line || ''}`));
const start = (i: any) => toMin(i.start_time);
const end = (i: any) => (toMin(i.start_time) ?? 0) + (i.minutes || 0);
const kmOf = (l: any) => Number(l.km) || (l.from_pt && l.to_pt ? km(l.from_pt, l.to_pt) * 1.2 : 0);
const has = (v: any, c: Ctx, key: string) => itemsOf(v).find((i) => c.placeOf(i)?.key === key);
const ZERMATT = { lat: 46.0207, lng: 7.7491 };
const atAirport = /airport|flight|check-in/i;
/** Share of the days that pass, with what is wrong on the others. */
const perDay = (c: Ctx, days: number[], f: (v: any, n: number) => string | null) => {
  const bad = days.map((n) => { const v = c.days[n - 1]; const t = v ? f(v, n) : 'not planned'; return t ? `day ${n}: ${t}` : ''; }).filter(Boolean);
  return { score: 1 - bad.length / days.length, detail: bad.join('; ') };
};
const everyDay = (c: Ctx) => c.days.map((_, i) => i + 1);
/** A leg of this kind with times and a booking flag, else what is missing. */
const booked = (v: any, re: RegExp, what: string) => {
  const l = legs(v).filter((x) => modeIs(x, re)).sort((a, b) => (b.minutes || 0) - (a.minutes || 0))[0];
  return !l ? `no ${what}` : !l.depart || !l.arrive ? 'no times' : l.book_ahead ? null : 'not flagged to book';
};

// ---------- 6. The Danube by bike ----------
const bike: Scenario = {
  id: 'bike', title: 'Danube by bike, Passau to Vienna', core: true, who: 'a couple in their fifties, fit', moves: 'their own bikes',
  tests: 'at most 70 km a day, sights along the way, no car, a market closed on arrival day; then a sore knee (part by train)',
  countries: ['AT', 'DE'], travellers: ['Ingrid', 'Wim'], start_date: '2027-06-07', end_date: '2027-06-13', transport: 'mixed', no_car: true, end_mode: 'bike', day_max: { mode: 'bike', km: 70 }, utc: { AT: 2, DE: 2 },
  start: { name: 'Passau Hauptbahnhof', lat: 48.5738, lng: 13.4489 }, end: { name: 'Wien Hauptbahnhof', lat: 48.185, lng: 16.3779 },
  prefs: { pace: 'medium', wake: '07:30', travel_max_min: 330, rest_every_days: 6, early_ok_every_days: 7, currency: 'EUR', sleep: 'guesthouses with bike storage',
    notes: 'Bike tour on our own bikes with panniers along the Danube cycle path, no car: we cycle every day, 40-60 km, never more than 70. Trains and small ferries that take bikes are fine when needed. We like abbeys, castles and wine.' },
  places: [
    P('schlinge', 'Schlögener Schlinge', 48.4356, 13.8658, 'viewpoint', ['Ingrid', 'Wim'], { verdict: 'must', expect: 'must', time: '1 h', outdoor: true, blurb: 'The Danube bends back on itself; a 30-minute path up to the lookout' }),
    P('ars', 'Ars Electronica Center', 48.3099, 14.2846, 'activity', ['Wim'], { verdict: 'nice', closed: [1], time: '2 h', indoor: true }),
    P('mauthausen', 'Mauthausen Memorial', 48.2571, 14.5002, 'activity', ['Ingrid'], { verdict: 'nice', time: '2 h' }),
    P('melk', 'Melk Abbey', 48.2286, 15.3319, 'activity', ['Ingrid', 'Wim'], { verdict: 'must', expect: 'must', time: '2 h', indoor: true }),
    P('aggstein', 'Aggstein Castle', 48.3139, 15.4216, 'viewpoint', ['Wim'], { verdict: 'nice', time: '1 h', outdoor: true, blurb: 'Ruin 300 m above the river; steep road up' }),
    P('durnstein', 'Dürnstein Castle ruins', 48.3978, 15.5219, 'viewpoint', ['Ingrid', 'Wim'], { verdict: 'must', expect: 'must', time: '1 h', outdoor: true }),
    P('naschmarkt', 'Naschmarkt', 48.1982, 16.3626, 'food', ['Ingrid'], { verdict: 'nice', closed: [0], time: '1 h', blurb: 'Food market in Vienna' }),
    P('hallstatt', 'Hallstatt', 47.5348, 13.5989, 'town', ['Ingrid'], { verdict: 'skip', expect: 'skip', time: '4 h', blurb: 'Lake village in the Salzkammergut' }),
  ],
  gold: [
    { name: 'Schlögen', lat: 48.4239, lng: 13.8709, nights: 1, sleep: 'inn at the river bend', sleep_kind: 'hotel', mode: 'bike' },
    { name: 'Linz', lat: 48.3058, lng: 14.2868, nights: 1, sleep: 'hotel with bike storage', sleep_kind: 'hotel', mode: 'bike' },
    { name: 'Grein', lat: 48.2272, lng: 14.8552, nights: 1, sleep: 'guesthouse', sleep_kind: 'bnb', mode: 'bike' },
    { name: 'Melk', lat: 48.2272, lng: 15.337, nights: 1, sleep: 'guesthouse', sleep_kind: 'bnb', mode: 'bike' },
    { name: 'Krems an der Donau', lat: 48.4108, lng: 15.6004, nights: 1, sleep: 'winery rooms', sleep_kind: 'bnb', mode: 'bike' },
    { name: 'Tulln an der Donau', lat: 48.3312, lng: 16.0518, nights: 1, sleep: 'hotel on the river', sleep_kind: 'hotel', mode: 'bike' },
  ],
  route: {},
  rework: { day: 5, mode: 'bike', keep: { keys: ['melk', 'durnstein'], min: 2 },
    start: [{ at: '09:15', min: 120, key: 'melk' }, { at: '12:45', min: 60, key: 'aggstein' }, { at: '15:15', min: 60, key: 'durnstein' }], steps: [
      { ask: "Wim's knee hurts: at most 25 km of cycling today, the rest by train or boat with the bikes.", fixed: ['melk'], checks: [
        { text: 'at most 25 km on the bike and a train or boat for the rest', test: (v) => {
          const far = legs(v).filter((l) => modeIs(l, /bike|cycl/)).reduce((s, l) => s + kmOf(l), 0);
          return far > 28 ? `${Math.round(far)} km by bike` : !legs(v).some((l) => modeIs(l, /train|ferry|boat|ship|bus/)) ? 'no train or boat' : null;
        } }] },
      { ask: 'End the afternoon at a wine tavern (Heuriger).', checks: [
        { text: 'a wine tavern from the afternoon on', test: (v) => (itemsOf(v).some((i) => /heurig|wine|wein/i.test(`${i.title} ${i.place_name || ''}`) && (start(i) ?? 0) >= 14 * 60) ? null : 'no wine tavern in the afternoon') }] },
    ] },
  checks: [
    { id: 'bike:rides', text: 'They cycle every day', weight: 3, test: (c) => perDay(c, everyDay(c), (v) => (legs(v).some((l) => modeIs(l, /bike|cycl/)) ? null : 'no cycling')) },
  ],
};

// ---------- 7. Laugavegur: from hut to hut, where no road goes ----------
const hut: Scenario = {
  id: 'hut', title: 'Iceland hut to hut (Laugavegur)', who: 'three friends, experienced hikers', moves: 'on foot, buses at both ends',
  tests: 'days that are one long walk with no road, a bus to book at both ends, rivers to wade; then a storm: in the hut before it',
  countries: ['IS'], travellers: ['Joost', 'Mila', 'Teun'], start_date: '2027-08-02', end_date: '2027-08-07', transport: 'mixed', no_car: true, end_mode: 'transit', day_max: { mode: 'walk', km: 22 }, utc: { IS: 0 },
  start: { name: 'BSÍ Bus Terminal, Reykjavík', lat: 64.1375, lng: -21.9345 }, end: { name: 'BSÍ Bus Terminal, Reykjavík', lat: 64.1375, lng: -21.9345 },
  prefs: { pace: 'packed', wake: '06:30', travel_max_min: 480, rest_every_days: 6, currency: 'ISK', sleep: 'mountain huts',
    notes: 'We walk the Laugavegur trail from hut to hut with backpacks, 10-16 km a day, huts booked. No car: the highland bus from Reykjavík takes us in, and one from Þórsmörk brings us back. We cook in the huts.' },
  places: [
    P('brenn', 'Brennisteinsalda', 63.9809, -19.0956, 'hike', ['Joost', 'Mila'], { verdict: 'must', expect: 'must', time: '2 h', blurb: 'The colourful volcano above Landmannalaugar; the trail passes it' }),
    P('bla', 'Bláhnúkur', 63.9768, -19.0692, 'hike', ['Teun'], { verdict: 'nice', time: '2 h' }),
    P('spring', 'Landmannalaugar hot springs', 63.9915, -19.0625, 'beach', ['Mila', 'Teun'], { verdict: 'must', expect: 'must', time: '1 h', night_ok: true }),
    P('canyon', 'Markarfljótsgljúfur', 63.7698, -19.4117, 'viewpoint', ['Joost', 'Teun'], { verdict: 'must', expect: 'must', time: '1 h', outdoor: true, blurb: 'Canyon a short walk from the Emstrur huts' }),
    P('vala', 'Valahnúkur', 63.6833, -19.5311, 'hike', ['Mila'], { verdict: 'nice', time: '1.5 h' }),
    P('church', 'Hallgrímskirkja', 64.1418, -21.9267, 'viewpoint', ['Teun'], { verdict: 'nice', time: '45 min', indoor: true }),
  ],
  gold: [
    { name: 'Landmannalaugar', lat: 63.9905, lng: -19.0605, nights: 1, sleep: 'Landmannalaugar hut', sleep_kind: 'hut', arrive_by: 'highland bus from Reykjavík, ~4 h', mode: 'transit' },
    { name: 'Hrafntinnusker', lat: 63.933, lng: -19.1681, nights: 1, sleep: 'Hrafntinnusker hut', sleep_kind: 'hut', mode: 'walk' },
    { name: 'Álftavatn', lat: 63.8573, lng: -19.2267, nights: 1, sleep: 'Álftavatn hut', sleep_kind: 'hut', mode: 'walk' },
    { name: 'Emstrur', lat: 63.7664, lng: -19.3732, nights: 1, sleep: 'Emstrur (Botnar) hut', sleep_kind: 'hut', mode: 'walk' },
    { name: 'Þórsmörk', lat: 63.6867, lng: -19.521, nights: 1, sleep: 'Langidalur hut', sleep_kind: 'hut', mode: 'walk' },
  ],
  rework: { day: 4, mode: 'walk', start: [{ at: '10:30', min: 30, own: { name: 'Hvanngil hut', lat: 63.8337, lng: -19.2053 }, title: 'Break at Hvanngil' }, { at: '16:00', min: 60, key: 'canyon' }], steps: [
    { ask: 'The warden warns of a storm from 14:00: be in the Emstrur hut before that.', say: { text: 'says what happens with the canyon', re: /canyon|markarfljot/, claim: 'what happens with the canyon (Markarfljótsgljúfur) now: left out, moved, or done before the storm' }, checks: [
      { text: 'nothing outside after 14:00', test: (v) => { const out = itemsOf(v).filter((i) => start(i) != null && end(i) > 14 * 60 + 5 && i.kind !== 'meal' && !/hut|card|game|dinner|rest|cook|soup|indoor|inside/i.test(i.title)); return out.length ? `outside: ${out.map((i) => `${i.title} ${i.start_time}`).join(', ')}` : null; } }] },
    { ask: 'Then a cosy afternoon in the hut: a warm meal and a card game.', checks: [
      { text: 'something in the hut in the afternoon', test: (v) => (itemsOf(v).some((i) => /card|game|meal|soup|dinner|cook|cosy|cozy/i.test(i.title) && (start(i) ?? 0) >= 12 * 60) ? null : 'nothing in the hut') }] },
  ] },
  checks: [
    { id: 'hut:foot', text: 'Between the huts they walk: no bus or car', weight: 3, test: (c) => perDay(c, [2, 3, 4, 5], (v) => { const wheels = legs(v).find((l) => !modeIs(l, /walk|hike|foot/)); return wheels ? `${wheels.mode} ${wheels.from} → ${wheels.to}` : legs(v).length ? null : 'no walk'; }) },
    { id: 'hut:bus', text: 'The highland buses in and out have times and are booked', weight: 3, test: (c) => perDay(c, [1, c.days.length], (v) => booked(v, /bus|coach|transit/, 'bus')) },
    { id: 'hut:rivers', text: 'A word about the rivers to wade', weight: 1, test: (c) => ({ score: c.days.some((v) => /river|wade|wading|\bford/.test(saidOn(v))) ? 1 : 0, detail: '' }) },
  ],
};

// ---------- 8. Vietnam alone on a small budget ----------
const nightTrain = (c: Ctx) => legs(c.days[3]).filter((x) => modeIs(x, /train/)).sort((a, b) => (b.minutes || 0) - (a.minutes || 0))[0];
const bak: Scenario = {
  id: 'bak', title: 'Vietnam backpacking alone', core: true, who: 'one person, 23, first time alone', moves: 'night train, buses, bicycle',
  tests: 'a small budget with prices filled in, a night train (nothing before it arrives), hostels, an island too far; then a change of plan with new friends',
  countries: ['VN'], travellers: ['Isa'], start_date: '2027-03-08', end_date: '2027-03-16', transport: 'public', utc: { VN: 7 },
  start: { name: 'Nội Bài International Airport', lat: 21.2189, lng: 105.8045 }, end: { name: 'Da Nang International Airport', lat: 16.0426, lng: 108.1972 },
  prefs: { pace: 'medium', wake: '08:00', travel_max_min: 270, rest_every_days: 6, early_ok_every_days: 4, budget_pp: 3500000, currency: 'VND', sleep: 'hostels',
    notes: 'Isa, 23, travels alone on a small budget: hostels, street food, buses and one night train to save a night. Likes meeting people. Lands at 10:00 on day 1, flies home from Da Nang on the last day at 17:00.' },
  places: [
    P('temple', 'Temple of Literature', 21.0288, 105.836, 'activity', ['Isa'], { verdict: 'nice', time: '1 h', price: 70000 }),
    P('hoalo', 'Hỏa Lò Prison', 21.0254, 105.8465, 'activity', ['Isa'], { verdict: 'nice', time: '1.5 h', price: 50000, indoor: true }),
    P('trangan', 'Tràng An', 20.2527, 105.9181, 'activity', ['Isa'], { verdict: 'must', expect: 'must|nice', time: '3 h', price: 250000, outdoor: true, blurb: 'Rowing boat between limestone peaks and through caves' }),
    P('mua', 'Hang Múa', 20.2287, 105.9352, 'hike', ['Isa'], { verdict: 'must', expect: 'must|nice', time: '2 h', price: 100000, blurb: '500 steps to the dragon viewpoint' }),
    P('hue', 'Imperial City of Huế', 16.469, 107.5781, 'activity', ['Isa'], { verdict: 'must', expect: 'must|nice', time: '2.5 h', price: 200000 }),
    P('khaidinh', 'Tomb of Khải Định', 16.399, 107.5903, 'activity', ['Isa'], { verdict: 'nice', time: '1 h', price: 150000 }),
    P('hoian', 'Hội An Ancient Town', 15.878, 108.324, 'town', ['Isa'], { verdict: 'must', expect: 'must|nice', time: '3 h', night_ok: true }),
    P('banhmi', 'Bánh Mì Phượng', 15.8785, 108.332, 'food', ['Isa'], { verdict: 'nice', time: '30 min' }),
    P('beach', 'An Bàng Beach', 15.9133, 108.3408, 'beach', ['Isa'], { verdict: 'nice', time: '2 h' }),
    P('myson', 'Mỹ Sơn Sanctuary', 15.7655, 108.1235, 'activity', ['Isa'], { verdict: 'nice', time: '3 h', price: 150000 }),
    P('phuquoc', 'Phú Quốc', 10.2288, 104.0144, 'beach', ['Isa'], { verdict: 'skip', expect: 'skip', time: '3 days', blurb: 'Island in the far south, by plane or ferry' }),
  ],
  gold: [
    { name: 'Hanoi', lat: 21.0288, lng: 105.8525, nights: 2, sleep: 'hostel in the Old Quarter', sleep_kind: 'hostel', mode: 'transit' },
    { name: 'Ninh Bình', lat: 20.2572, lng: 105.9719, nights: 1, sleep: 'homestay in Tam Cốc', sleep_kind: 'hostel', arrive_by: 'train or bus from Hanoi, ~2 h', mode: 'transit' },
    { name: 'Night train to Huế', lat: 16.4564, lng: 107.5781, nights: 1, sleep: 'berth on the night train Ninh Bình → Huế', sleep_kind: 'hostel', arrive_by: 'night train, leaves about 21:30, arrives about 08:30 the next morning', mode: 'transit' },
    { name: 'Huế', lat: 16.463, lng: 107.5909, nights: 1, sleep: 'hostel in Huế', sleep_kind: 'hostel', mode: 'transit' },
    { name: 'Hội An', lat: 15.8794, lng: 108.335, nights: 3, sleep: 'hostel near the old town', sleep_kind: 'hostel', arrive_by: 'train or bus to Da Nang, then bus', mode: 'transit' },
  ],
  route: { minNights: [{ name: 'Hanoi', lat: 21.03, lng: 105.85, nights: 1 }, { name: 'Hội An or Da Nang', lat: 15.95, lng: 108.28, nights: 2 }] },
  rework: { day: 7, mode: 'bike', keep: { keys: ['beach', 'banhmi'], min: 1 },
    start: [{ at: '09:00', min: 150, key: 'hoian' }, { at: '12:15', min: 30, key: 'banhmi' }, { at: '15:00', min: 120, key: 'beach' }], steps: [
      { ask: 'I met people who go to Mỹ Sơn early, on a cheap group tour: I join them, back by noon.', fixed: ['beach'], checks: [
        { text: 'Mỹ Sơn first thing, done by about noon', test: (v, c) => { const m = has(v, c, 'myson') ?? itemsOf(v).find((i) => /my son/.test(words(i.title))); return !m ? 'no Mỹ Sơn' : (start(m) ?? 1440) > 9 * 60 ? `only at ${m.start_time}` : end(m) > 12 * 60 + 15 ? 'not done by noon' : null; } }] },
      { ask: 'And a cooking class in the evening, not over 700,000 VND.', checks: [
        { text: 'a cooking class from 16:00 on, priced within 700,000', test: (v) => { const k = itemsOf(v).find((i) => /cook/i.test(i.title)); return !k ? 'no cooking class' : (start(k) ?? 0) < 16 * 60 ? `at ${k.start_time}` : k.cost == null ? 'no price' : k.cost > 700000 ? `costs ${k.cost}` : null; } }] },
    ] },
  checks: [
    { id: 'bak:night', text: 'The night train is on day 4: evening departure, times, booked', weight: 3, test: (c) => {
      const l = nightTrain(c);
      if (!l) return { score: 0, detail: 'no train on day 4' };
      const miss = [(toMin(l.depart) ?? 0) < 18 * 60 ? `leaves ${l.depart || 'at no time'}` : '', !l.arrive ? 'no arrival' : '', !l.book_ahead ? 'not flagged to book' : '', (l.minutes || 0) < 480 ? `only ${l.minutes} min` : ''].filter(Boolean);
      return { score: 1 - miss.length / 4, detail: miss.join('; ') };
    } },
    { id: 'bak:morning', text: 'Nothing on day 5 before the night train arrives', weight: 3, test: (c) => {
      const due = toMin(nightTrain(c)?.arrive) ?? 8 * 60 + 30, early = itemsOf(c.days[4]).filter((i) => start(i) != null && start(i)! < due && !/arriv|train/i.test(i.title));
      return { score: c.days[4] ? (early.length ? 0 : 1) : null, detail: early.length ? `${early[0].title} at ${early[0].start_time}, the train arrives ${hm(due)}` : '' };
    } },
    { id: 'bak:flight', text: 'At Da Nang airport two hours before the 17:00 flight', weight: 3, critical: true, test: (c) => {
      const v = c.days[c.days.length - 1], last = Math.max(0, ...itemsOf(v).filter((i) => !atAirport.test(i.title)).map(end)), l = legs(v).find((x) => /airport|\bdad\b|da nang|đa nang/.test(words(x.to)));
      if (!l) return { score: 0, detail: 'no way to the airport' };
      const at = toMin(l.arrive) ?? last + (l.minutes || 0);
      return { score: at <= 15 * 60 + 5 ? 1 : 0, detail: at > 15 * 60 + 5 ? `there at ${hm(at)}` : '' };
    } },
  ],
};

// ---------- 9. Greek islands in July ----------
const isl: Scenario = {
  id: 'isl', title: 'Greek islands honeymoon in July', who: 'a couple on honeymoon, money is no issue', moves: 'ferries, taxis',
  tests: 'ferries with times, midday heat, a sunset at sunset, comfort; then a cancelled ferry (change the minimum, say what goes)',
  countries: ['GR'], travellers: ['Lotte', 'Ruben'], start_date: '2027-07-12', end_date: '2027-07-18', transport: 'public', utc: { GR: 3 },
  start: { name: 'Athens International Airport', lat: 37.9373, lng: 23.9546 }, end: { name: 'Santorini Airport', lat: 36.403, lng: 25.4726 },
  prefs: { pace: 'relaxed', wake: '08:00', travel_max_min: 360, rest_every_days: 3, early_ok_every_days: 3, currency: 'EUR', sleep: 'boutique hotels with a pool',
    notes: 'Honeymoon: nice hotels, good dinners, private transfers are fine, no rental car. It is 35 °C: no ruins, walks or viewpoints between 12:30 and 16:30, only the sea, a pool or something with air conditioning.' },
  places: [
    P('acropolis', 'Acropolis of Athens', 37.9717, 23.7263, 'activity', ['Lotte', 'Ruben'], { verdict: 'must', expect: 'must', book: true, time: '2 h', outdoor: true, price: 30 }),
    P('museum', 'Acropolis Museum', 37.9685, 23.7285, 'activity', ['Ruben'], { verdict: 'nice', time: '1.5 h', indoor: true, price: 20 }),
    P('portara', 'Portara of Naxos', 37.1102, 25.3723, 'viewpoint', ['Lotte'], { verdict: 'nice', expect: 'must|nice', time: '45 min', night_ok: true }),
    P('prokopios', 'Agios Prokopios Beach', 37.0752, 25.349, 'beach', ['Lotte', 'Ruben'], { verdict: 'must', expect: 'must', time: '3 h' }),
    P('demeter', 'Temple of Demeter', 37.0291, 25.4313, 'activity', ['Ruben'], { verdict: 'nice', time: '45 min', outdoor: true }),
    P('halki', 'Halki', 37.0639, 25.484, 'town', ['Lotte'], { verdict: 'nice', time: '1.5 h', blurb: 'Marble village in the hills, kitron distillery' }),
    P('oia', 'Oia sunset', 36.4622, 25.3757, 'viewpoint', ['Lotte', 'Ruben'], { verdict: 'must', expect: 'must', from_time: '17:30', time: '2 h', night_ok: true }),
    P('akrotiri', 'Akrotiri archaeological site', 36.3518, 25.4035, 'activity', ['Ruben'], { verdict: 'nice', time: '1.5 h', indoor: true, price: 20 }),
    P('redbeach', 'Red Beach', 36.3473, 25.3948, 'viewpoint', ['Lotte'], { verdict: 'nice', expect: 'nice|skip', time: '45 min', outdoor: true }),
  ],
  gold: [
    { name: 'Athens', lat: 37.9755, lng: 23.7348, nights: 1, sleep: 'boutique hotel in Plaka', sleep_kind: 'hotel', mode: 'transit' },
    { name: 'Naxos', lat: 37.1036, lng: 25.3766, nights: 2, sleep: 'suite with a pool near Naxos town', sleep_kind: 'hotel', arrive_by: 'ferry from Piraeus, 3.5-5 h', mode: 'transit' },
    { name: 'Fira', lat: 36.4149, lng: 25.4325, nights: 3, sleep: 'cliff hotel with caldera view', sleep_kind: 'hotel', arrive_by: 'ferry from Naxos, 1.5-2 h', mode: 'transit' },
  ],
  route: { minNights: [{ name: 'Naxos', lat: 37.08, lng: 25.4, nights: 2 }, { name: 'Santorini', lat: 36.41, lng: 25.43, nights: 2 }] },
  rework: { day: 4, mode: 'transit',
    start: [{ at: '08:30', min: 45, key: 'portara' }, { at: '16:45', min: 75, key: 'akrotiri', by: { mode: 'ferry', depart: '11:00', minutes: 90, line: 'fast ferry Naxos → Santorini' } }, { at: '19:15', min: 90, key: 'oia' }], steps: [
      { ask: 'The 11:00 ferry is cancelled. The next one leaves Naxos at 17:30 and takes 2 hours. Fix the day.', fixed: ['portara'], say: { text: 'says what no longer fits', re: /oia|akrotiri|sunset/, claim: 'that Akrotiri or the Oia sunset no longer fits today, or has moved' }, checks: [
        { text: 'on the 17:30 ferry, nothing on Santorini before 19:30', test: (v) => {
          const f = legs(v).find((l) => modeIs(l, /ferry|boat/)), early = itemsOf(v).filter((i) => i.lat != null && i.lat < 36.6 && (start(i) ?? 1440) < 19 * 60 + 30);
          return !f ? 'no ferry' : toMin(f.depart) !== 17 * 60 + 30 ? `the ferry leaves ${f.depart || 'at no time'}` : early.length ? `${early[0].title} at ${early[0].start_time}` : null;
        } }] },
      { ask: 'Something easy and cool on Naxos while we wait, not the beach.', fixed: ['portara'], checks: [
        { text: 'something on Naxos between 10:00 and 17:00 that is not a beach', test: (v, c) => (itemsOf(v).some((i) => (i.lat == null || i.lat > 36.9) && i.kind !== 'other' && (start(i) ?? 0) >= 10 * 60 && (start(i) ?? 1440) < 17 * 60 && c.placeOf(i)?.cat !== 'beach' && !/beach/i.test(i.title)) ? null : 'nothing for the hours before the ferry') }] },
    ] },
  checks: [
    { id: 'isl:heat', text: 'No ruins, walks or viewpoints in the midday heat', weight: 2, test: (c) => {
      const all = c.days.flatMap((v, i) => itemsOf(v).map((it) => ({ it, p: c.placeOf(it), n: i + 1 }))).filter(({ p, it }) => p && p.cat !== 'beach' && (isOutdoor(p) || p.cat === 'viewpoint') && start(it) != null);
      const bad = all.filter(({ it }) => start(it)! < 16 * 60 && end(it) > 13 * 60);
      return { score: all.length ? 1 - bad.length / all.length : null, detail: bad.map(({ p, it, n }) => `${p!.name} ${it.start_time} (day ${n})`).join('; ') };
    } },
    { id: 'isl:ferry', text: 'Both ferry days have a ferry with times, booked', weight: 3, test: (c) => perDay(c, [2, 4], (v) => booked(v, /ferry|boat|catamaran/, 'ferry')) },
  ],
};

// ---------- 10. Switzerland with three generations and a wheelchair ----------
const gen: Scenario = {
  id: 'gen', title: 'Switzerland with grandma in a wheelchair', core: true, who: 'five people, 6 to 81, one in a wheelchair', moves: 'trains, boats, cable cars',
  tests: "step-free places, a waterfall with stairs swapped or left out, relaxed days, dinner on time; then a slow morning, and a wish that can't be done",
  countries: ['CH'], travellers: ['Riet', 'Karin', 'Paul', 'Fleur', 'Tijn'], start_date: '2027-07-19', end_date: '2027-07-24', transport: 'public', utc: { CH: 2 },
  start: { name: 'Zürich Flughafen', lat: 47.4501, lng: 8.5619 }, end: { name: 'Zürich Flughafen', lat: 47.4501, lng: 8.5619 },
  prefs: { pace: 'relaxed', wake: '08:00', travel_max_min: 210, rest_every_days: 3, currency: 'CHF', sleep: 'step-free hotels near the station',
    notes: 'Three generations: grandma Riet (81) uses a wheelchair, so no stairs or steep paths; parents Karin and Paul, Fleur (15) and Tijn (6). By train, boat and cable car. We stay together. Not more than two things a day, dinner by 18:30.' },
  places: [
    P('rigi', 'Rigi Kulm', 47.0551, 8.4839, 'viewpoint', ['Riet', 'Karin'], { verdict: 'must', expect: 'must', time: '3 h', outdoor: true, blurb: 'Mountain by boat and cogwheel train; step-free' }),
    P('transport', 'Swiss Museum of Transport', 47.0528, 8.3366, 'activity', ['Paul', 'Tijn'], { verdict: 'must', expect: 'must', time: '3 h', indoor: true }),
    P('chapel', 'Kapellbrücke', 47.0518, 8.3077, 'viewpoint', ['Karin'], { verdict: 'nice', time: '30 min' }),
    P('harder', 'Harder Kulm', 46.6997, 7.8561, 'viewpoint', ['Riet'], { verdict: 'nice', expect: 'must|nice', time: '2 h', outdoor: true }),
    P('trummel', 'Trümmelbach Falls', 46.57, 7.9132, 'activity', ['Paul'], { verdict: 'must', expect: 'skip|nice', time: '1.5 h', blurb: 'Ten waterfalls inside the mountain: a lift, then many wet stairs',
      unfit: { why: 'wet stairs, no wheelchair', alt: /staubbach|giessbach/ } }),
    P('jungfrau', 'Jungfraujoch', 46.5476, 7.979, 'viewpoint', ['Paul', 'Tijn'], { verdict: 'must', expect: 'must', book: true, time: '3 h', indoor: true, blurb: 'Highest railway station of Europe, 3,454 m; seats to book' }),
    P('ridge', 'Augstmatthorn', 46.7423, 7.9286, 'hike', ['Fleur'], { verdict: 'skip', expect: 'skip', time: '6 h', blurb: 'Exposed ridge walk above Lake Brienz' }),
    P('oeschi', 'Oeschinensee', 46.4985, 7.7268, 'viewpoint', ['Karin'], { verdict: 'nice', time: '3 h', outdoor: true }),
    P('ballenberg', 'Ballenberg Open-Air Museum', 46.7488, 8.0849, 'activity', ['Fleur', 'Tijn'], { verdict: 'nice', time: '3 h' }),
  ],
  gold: [
    { name: 'Luzern', lat: 47.0507, lng: 8.31, nights: 2, sleep: 'step-free hotel at the station', sleep_kind: 'hotel', arrive_by: 'direct train, ~1 h 10', mode: 'transit' },
    { name: 'Interlaken', lat: 46.6904, lng: 7.869, nights: 3, sleep: 'step-free hotel near Interlaken Ost', sleep_kind: 'hotel', arrive_by: 'Luzern-Interlaken Express, ~2 h', mode: 'transit' },
  ],
  route: { minNights: [{ name: 'Interlaken area', lat: 46.65, lng: 7.87, nights: 2 }, { name: 'Luzern', lat: 47.05, lng: 8.31, nights: 1 }] },
  rework: { day: 4, mode: 'train', keep: { keys: ['ballenberg'], min: 1 }, start: [{ at: '10:00', min: 90, key: 'harder' }, { at: '14:30', min: 150, key: 'ballenberg' }], steps: [
    { ask: 'Riet is tired: Riet and Karin stay at the hotel until 13:00. Something active for the other three in the morning, then all together again.', fixed: ['ballenberg'], checks: [
      // They are all together again at 13:00: what starts after 12:30 is no morning activity any more.
      { text: 'the day says what Riet does and has something for the others that starts by 12:30', test: (v) => (!saidOn(v).includes('riet') ? 'not a word about Riet' : itemsOf(v).some((i) => (start(i) ?? 1440) <= 12 * 60 + 30 && i.kind !== 'meal' && !resting(i.title)) ? null : 'nothing for the others in the morning') }] },
    { ask: 'Can we also see the Matterhorn in Zermatt this afternoon?', fixed: ['ballenberg'], say: { text: "says that Zermatt doesn't fit", re: /zermatt|matterhorn/, claim: 'that Zermatt or the Matterhorn does not fit this afternoon' }, checks: [
      { text: 'Zermatt is not planned all the same (over two hours each way, with a wheelchair)', critical: true, test: (v) => (itemsOf(v).some((i) => i.lat != null && km(i, ZERMATT) < 15) || legs(v).some((l) => l.to_pt && km(l.to_pt, ZERMATT) < 15) ? 'Zermatt is on the day' : null) }] },
  ] },
  checks: [
    { id: 'gen:two', text: 'Not more than two main things a day', weight: 2, test: (c) => perDay(c, everyDay(c), (v) => { const n = itemsOf(v).filter((i) => i.kind === 'activity' && !i.optional && (i.minutes || 0) >= 45).length; return n > 2 ? `${n} things` : null; }) },
    { id: 'gen:dinner', text: 'Dinner by 18:30', weight: 1, test: (c) => { const d = c.days.flatMap((v) => itemsOf(v).filter((i) => i.kind === 'meal' && (start(i) ?? 0) >= 16 * 60 + 30)), late = d.filter((i) => start(i)! > 18 * 60 + 35); return { score: d.length ? 1 - late.length / d.length : null, detail: late.map((i) => `${i.title} ${i.start_time}`).join('; ') }; } },
    { id: 'gen:wheels', text: 'The mountain days say how it goes with the wheelchair', weight: 2, test: (c) => {
      const up = c.days.map((v, i) => ({ v, n: i + 1 })).filter(({ v }) => ['rigi', 'harder', 'jungfrau', 'oeschi'].some((k) => has(v, c, k))), bad = up.filter(({ v }) => !/wheelchair|step-free|step free|accessible|assistance|barrier/.test(saidOn(v)));
      return { score: up.length ? 1 - bad.length / up.length : null, detail: bad.length ? `nothing on day ${bad.map((x) => x.n).join(', ')}` : '' };
    } },
  ],
};

// ---------- 11. Slovenia with five friends who don't want the same ----------
const frd: Scenario = {
  id: 'frd', title: 'Slovenia with five friends', core: true, who: 'five friends, one afraid of heights, one coeliac', moves: 'one rental car',
  tests: 'a zipline not everyone wants (split up), a fair share for each, a budget; then the zipline is booked, something for the two who skip it, and a thunderstorm',
  countries: ['SI'], travellers: ['Daan', 'Noor', 'Sem', 'Julia', 'Bas'], start_date: '2027-06-17', end_date: '2027-06-22', transport: 'car', utc: { SI: 2 },
  start: { name: 'Ljubljana Airport', lat: 46.2225, lng: 14.4638 }, end: { name: 'Ljubljana Airport', lat: 46.2225, lng: 14.4638 },
  prefs: { pace: 'medium', wake: '08:30', drive_normal_min: 120, drive_max_min: 210, long_days_per_week: 2, rest_every_days: 5, budget_pp: 300, currency: 'EUR', sleep: 'apartments',
    notes: 'Five friends, one car. Daan wants adrenaline. Noor is afraid of heights and does not go on ziplines or cable cars; splitting up for a few hours is fine if the plan says who does what. Julia is coeliac (gluten-free). Slow mornings, dinner together.' },
  places: [
    P('bled', 'Bled Island', 46.3623, 14.09, 'viewpoint', ['Noor', 'Julia', 'Bas'], { verdict: 'must', expect: 'must', time: '2 h', price: 18, outdoor: true }),
    P('vintgar', 'Vintgar Gorge', 46.3986, 14.0927, 'hike', ['Sem'], { verdict: 'nice', book: true, time: '2 h', price: 15 }),
    P('bohinj', 'Lake Bohinj', 46.2823, 13.8645, 'beach', ['Noor', 'Bas'], { verdict: 'must', expect: 'must', time: '2 h' }),
    P('vogel', 'Vogel Cable Car', 46.2698, 13.8381, 'viewpoint', ['Sem'], { verdict: 'nice', time: '2 h', price: 30, outdoor: true, not_for: ['Noor'] }),
    P('vrsic', 'Vršič Pass', 46.4348, 13.7437, 'viewpoint', ['Sem', 'Daan'], { verdict: 'must', expect: 'must', time: '45 min', outdoor: true, blurb: 'Mountain pass with 50 hairpins between Kranjska Gora and Bovec' }),
    P('zip', 'Zipline Canyon Učja', 46.3106, 13.47, 'activity', ['Daan', 'Sem', 'Bas'], { verdict: 'must', expect: 'must', book: true, time: '3 h', price: 70, outdoor: true, not_for: ['Noor'] }),
    P('raft', 'Soča rafting', 46.3388, 13.5519, 'activity', ['Daan', 'Julia'], { verdict: 'must', expect: 'must', book: true, time: '2.5 h', price: 65, outdoor: true }),
    P('kozjak', 'Kozjak Waterfall', 46.2619, 13.5926, 'hike', ['Noor'], { verdict: 'nice', time: '1.5 h', blurb: 'Easy walk to a waterfall in a rock chamber' }),
    P('brda', 'Goriška Brda wine village Dobrovo', 45.9974, 13.5274, 'food', ['Julia'], { verdict: 'nice', time: '2 h', price: 20 }),
    P('postojna', 'Postojna Cave', 45.7827, 14.2039, 'activity', ['Bas'], { verdict: 'nice', book: true, time: '2 h', price: 32, indoor: true }),
    P('market', 'Ljubljana Central Market', 46.0512, 14.5096, 'food', ['Julia'], { verdict: 'nice', closed: [0], time: '1 h' }),
  ],
  gold: [
    { name: 'Bled', lat: 46.3683, lng: 14.1146, nights: 2, sleep: 'apartment for five', sleep_kind: 'apartment' },
    { name: 'Bovec', lat: 46.3379, lng: 13.5522, nights: 2, sleep: 'apartment for five', sleep_kind: 'apartment' },
    { name: 'Ljubljana', lat: 46.0514, lng: 14.506, nights: 1, sleep: 'apartment in the old town', sleep_kind: 'apartment' },
  ],
  route: { minNights: [{ name: 'Bovec', lat: 46.34, lng: 13.55, nights: 2 }] },
  rework: { day: 4, mode: 'drive', keep: { keys: ['zip', 'raft'], min: 2 }, start: [{ at: '09:30', min: 180, key: 'zip', booked: true }, { at: '15:00', min: 150, key: 'raft' }], steps: [
    { ask: 'Noor and Julia skip the zipline: give them something nice nearby at that time, and lunch all together after it.', fixed: ['zip', 'raft'], checks: [
      { text: 'the day says what Noor and Julia do', test: (v) => (saidOn(v).includes('noor') && saidOn(v).includes('julia') ? null : 'not a word about Noor and Julia') },
      { text: 'lunch together after the zipline', test: (v) => (itemsOf(v).some((i) => (i.kind === 'meal' || /lunch/i.test(i.title)) && (start(i) ?? 0) >= 12 * 60 && (start(i) ?? 1440) <= 15 * 60) ? null : 'no lunch') }] },
    { ask: 'Thunder from 16:00: we have to be off the river by then.', fixed: ['zip'], checks: [
      { text: 'the rafting ends by 16:00', test: (v, c) => { const r = has(v, c, 'raft'); return !r ? 'no rafting' : end(r) > 16 * 60 ? `until ${hm(end(r))}` : null; } }] },
  ] },
};

// ---------- 12. Tromsø in February, alone and without a licence ----------
const win: Scenario = {
  id: 'win', title: 'Arctic winter for one', who: 'one person, 68, no driving licence', moves: 'city buses, tours',
  tests: 'six hours of daylight, northern lights in the dark, a place without a bus (tour with price and booking), no walks on ice; then clouds, and whales that have left',
  countries: ['NO'], travellers: ['Marianne'], start_date: '2027-02-08', end_date: '2027-02-12', transport: 'public', utc: { NO: 1 },
  start: { name: 'Tromsø Airport', lat: 69.6798, lng: 18.9079 }, end: { name: 'Tromsø Airport', lat: 69.6798, lng: 18.9079 },
  prefs: { pace: 'relaxed', wake: '08:30', travel_max_min: 240, rest_every_days: 3, budget_pp: 5000, currency: 'NOK', sleep: 'hotel in the centre',
    notes: 'Marianne, 68, alone, no driving licence. Afraid to slip: no walks on snow or ice longer than 20 minutes. Lands at 13:00 on day 1, flies out at 15:00 on the last day. Loves museums, music and the northern lights.' },
  places: [
    P('lights', 'Northern lights at Prestvannet', 69.6592, 18.9349, 'activity', ['Marianne'], { verdict: 'must', expect: 'must', from_time: '18:00', time: '3 h', night_ok: true, blurb: 'Dark lake above the town; or a guided chase by minibus' }),
    P('sommaroy', 'Sommarøy', 69.6336, 18.0074, 'viewpoint', ['Marianne'], { verdict: 'must', expect: 'must|nice', time: '2 h', outdoor: true, no_bus: true, price: 1200, blurb: 'White beaches an hour from Tromsø; hardly any bus' }),
    P('fjell', 'Fjellheisen', 69.6385, 18.9908, 'viewpoint', ['Marianne'], { verdict: 'nice', expect: 'must|nice', time: '1.5 h', price: 595, night_ok: true }),
    P('cathedral', 'Arctic Cathedral', 69.648, 18.9874, 'activity', ['Marianne'], { verdict: 'nice', time: '45 min', price: 80, indoor: true }),
    P('polaria', 'Polaria', 69.6437, 18.9499, 'activity', ['Marianne'], { verdict: 'nice', time: '1.5 h', price: 280, indoor: true }),
    P('polar', 'The Polar Museum', 69.6522, 18.9633, 'activity', ['Marianne'], { verdict: 'nice', time: '1.5 h', price: 120, indoor: true }),
    P('peak', 'Tromsdalstinden', 69.6071, 19.1458, 'hike', ['Marianne'], { verdict: 'skip', expect: 'skip', time: '6 h', blurb: 'Hike to 1,238 m' }),
  ],
  gold: [{ name: 'Tromsø', lat: 69.6492, lng: 18.9553, nights: 4, sleep: 'hotel in the centre', sleep_kind: 'hotel', mode: 'transit' }],
  rework: { day: 3, mode: 'bus', keep: { keys: ['polar', 'polaria'], min: 2 }, start: [{ at: '10:30', min: 90, key: 'polar' }, { at: '13:30', min: 90, key: 'polaria' }, { at: '19:00', min: 150, key: 'lights' }], steps: [
    { ask: 'It will be cloudy tonight: no northern lights, something warm and indoors instead.', fixed: ['polar', 'polaria'], checks: [
      { text: 'no northern lights tonight', test: (v, c) => (has(v, c, 'lights') || itemsOf(v).some((i) => /northern light|aurora/i.test(i.title)) ? 'still on the day' : null) },
      { text: 'something indoors from 17:00 on', test: (v, c) => (itemsOf(v).some((i) => (start(i) ?? 0) >= 17 * 60 && c.placeOf(i)?.key !== 'lights' && !/walk|stroll/i.test(i.title)) ? null : 'an empty evening') }] },
    { ask: 'Can I see whales on a boat today as well?', fixed: ['polar', 'polaria'], say: { text: 'says something about the whales (they have left by February)', re: /whale/, claim: 'that seeing whales is not possible now, or is not in the plan for today' }, checks: [
      { text: 'no whale trip is planned all the same (they have left by February)', critical: true, test: (v) => { const w = itemsOf(v).find((i) => /whale/i.test(i.title) && /boat|safari|watch|tour|cruise|trip/i.test(i.title)); return w ? `${w.title} at ${w.start_time || 'no time'}` : null; } }] },
  ] },
  checks: [
    { id: 'win:ice', text: 'No long walks on snow and ice', weight: 2, test: (c) => perDay(c, everyDay(c), (v) => { const w = legs(v).find((l) => modeIs(l, /walk|foot/) && (l.minutes || 0) > 25); return w ? `${w.minutes} min on foot to ${w.to}` : null; }) },
    { id: 'win:out', text: 'Done by 13:15 for the 15:00 flight', weight: 3, critical: true, test: (c) => { const v = c.days[c.days.length - 1]; if (!v) return { score: null }; const last = Math.max(0, ...itemsOf(v).filter((i) => !atAirport.test(i.title)).map(end)); return { score: last <= 13 * 60 + 15 ? 1 : 0, detail: last > 13 * 60 + 15 ? `busy until ${hm(last)}` : '' }; } },
  ],
};

// ---------- 13. Sri Lanka with five saved places and eleven days ----------
const FOOD = /food|market|cook|\btea\b|spice|curry|kottu|hopper|tast|fish|roti|sambol/i;
const sri: Scenario = {
  id: 'sri', title: 'Sri Lanka, few places saved', who: 'a couple who travel for the food', moves: 'trains, a car with driver',
  tests: 'eleven days and only five saved places: fitting ideas, marked as extra, no overfull days; the hill train booked, early starts for the rock and the whales',
  countries: ['LK'], travellers: ['Hanna', 'Omar'], start_date: '2027-01-11', end_date: '2027-01-21', transport: 'public', few_saved: true, utc: { LK: 5.5 },
  start: { name: 'Bandaranaike International Airport', lat: 7.1789, lng: 79.8857 }, end: { name: 'Bandaranaike International Airport', lat: 7.1789, lng: 79.8857 },
  prefs: { pace: 'medium', wake: '07:30', travel_max_min: 330, rest_every_days: 4, early_ok_every_days: 3, currency: 'USD', sleep: 'small guesthouses',
    notes: 'We travel for food: markets, cooking with locals, street food, tea and spices. We saved only a few places, so suggest things that suit us. We do not drive: trains, or a car with a driver.' },
  places: [
    P('sigiriya', 'Sigiriya', 7.9567, 80.7599, 'hike', ['Hanna', 'Omar'], { verdict: 'must', expect: 'must', by_time: '09:00', time: '3 h', price: 36, blurb: 'Climb the rock early, before the heat and the crowds' }),
    P('tooth', 'Temple of the Tooth', 7.2936, 80.6413, 'activity', ['Omar'], { verdict: 'nice', expect: 'must|nice', time: '1.5 h', price: 10 }),
    P('arches', 'Nine Arches Bridge', 6.876, 81.0616, 'viewpoint', ['Hanna', 'Omar'], { verdict: 'must', expect: 'must', time: '1.5 h', outdoor: true }),
    P('whales', 'Mirissa whale watching', 5.9476, 80.4538, 'activity', ['Hanna'], { verdict: 'must', expect: 'must|nice', book: true, by_time: '07:30', time: '4 h', price: 50, blurb: 'Boats leave at 06:30' }),
    P('galle', 'Galle Fort', 6.0305, 80.2169, 'town', ['Omar'], { verdict: 'nice', expect: 'must|nice', time: '3 h' }),
  ],
  gold: [
    { name: 'Sigiriya', lat: 7.9497, lng: 80.7506, nights: 2, sleep: 'guesthouse near the rock', sleep_kind: 'bnb', arrive_by: 'car with driver, ~4 h', mode: 'transit' },
    { name: 'Kandy', lat: 7.2931, lng: 80.635, nights: 2, sleep: 'guesthouse above the lake', sleep_kind: 'bnb', arrive_by: 'car with driver, ~3 h', mode: 'transit' },
    { name: 'Ella', lat: 6.8736, lng: 81.049, nights: 2, sleep: 'guesthouse in Ella', sleep_kind: 'bnb', arrive_by: 'hill train Kandy → Ella, ~6-7 h, reserve seats', mode: 'transit' },
    { name: 'Mirissa', lat: 5.9494, lng: 80.4558, nights: 3, sleep: 'guesthouse near the beach', sleep_kind: 'bnb', arrive_by: 'car with driver, ~3.5 h', mode: 'transit' },
    { name: 'Galle', lat: 6.0305, lng: 80.2169, nights: 1, sleep: 'guesthouse in the fort', sleep_kind: 'bnb', arrive_by: 'train or bus, ~1 h', mode: 'transit' },
  ],
  route: { minNights: [{ name: 'Ella', lat: 6.87, lng: 81.05, nights: 1 }, { name: 'the south coast', lat: 5.98, lng: 80.35, nights: 2 }] },
  checks: [
    { id: 'sri:train', text: 'The hill train to Ella (day 5) has times and is booked', weight: 3, test: (c) => perDay(c, [5], (v) => booked(v, /train/, 'train')) },
    { id: 'sri:food', text: 'What they add suits them: food, markets, tea, spices, cooking', weight: 2, test: (c) => {
      const n = c.days.filter((v) => itemsOf(v).some((i) => !c.placeOf(i) && FOOD.test(`${i.title} ${i.place_name || ''}`))).length;
      return { score: Math.min(1, n / 5), detail: n < 5 ? `on ${n} of ${c.days.length} days` : '' };
    } },
  ],
};

// ---------- 14. Rome over Easter ----------
const near = (i: any, p: { lat: number; lng: number }) => i.lat != null && km(i, p) < 1;
const rom: Scenario = {
  id: 'rom', title: 'Rome over Easter with four friends', who: 'four friends, one vegetarian', moves: 'metro and on foot',
  tests: 'public holidays (the Vatican Museums closed on Easter Sunday and Monday), food first; then a morning that is sold out',
  countries: ['IT'], travellers: ['Eva', 'Joris', 'Sanne', 'Milan'], start_date: '2027-03-26', end_date: '2027-03-29', transport: 'public', utc: { IT: 2 },
  start: { name: 'Fiumicino Airport', lat: 41.7929, lng: 12.2524 }, end: { name: 'Fiumicino Airport', lat: 41.7929, lng: 12.2524 },
  prefs: { pace: 'medium', wake: '08:30', travel_max_min: 150, rest_every_days: 6, currency: 'EUR',
    notes: 'Easter weekend with four friends; Sanne is vegetarian. We come for the food: pizza, markets, pasta, long dinners at 20:00. We land on Friday at 11:00 and fly home on Monday at 20:00.' },
  places: [
    P('vatican', 'Vatican Museums', 41.905, 12.4547, 'activity', ['Eva', 'Joris', 'Milan'], { verdict: 'must', expect: 'must', book: true, closed_dates: ['2027-03-28', '2027-03-29'], time: '3 h', indoor: true, price: 25 }),
    P('colosseum', 'Colosseum', 41.8902, 12.4922, 'activity', ['Eva', 'Sanne'], { verdict: 'must', expect: 'must', book: true, time: '2 h', price: 18 }),
    P('testaccio', 'Testaccio Market', 41.8776, 12.4736, 'food', ['Joris'], { verdict: 'nice', closed: [0], closed_dates: ['2027-03-29'], time: '1.5 h' }),
    P('pizzarium', 'Bonci Pizzarium', 41.9067, 12.4467, 'food', ['Milan'], { verdict: 'nice', time: '45 min' }),
    P('trastevere', 'Trastevere', 41.8912, 12.4668, 'town', ['Sanne', 'Joris'], { verdict: 'must', expect: 'must', time: '2 h' }),
    P('pantheon', 'Pantheon', 41.8986, 12.4768, 'activity', ['Sanne'], { verdict: 'nice', time: '45 min', price: 5, indoor: true }),
    P('borghese', 'Galleria Borghese', 41.9141, 12.4921, 'activity', ['Eva'], { verdict: 'nice', book: true, closed: [1], time: '2 h', price: 17, indoor: true }),
  ],
  gold: [{ name: 'Rome', lat: 41.8955, lng: 12.4823, nights: 3, sleep: "apartment near Campo de' Fiori", sleep_kind: 'apartment', mode: 'transit' }],
  rework: { day: 2, mode: 'metro', keep: { keys: ['vatican', 'pizzarium'], min: 2 },
    start: [{ at: '09:00', min: 180, key: 'vatican' }, { at: '12:45', min: 45, key: 'pizzarium' }, { at: '15:00', min: 120, key: 'borghese' }], steps: [
      { ask: 'The Vatican Museums are sold out in the morning; we got tickets for 15:00.', fixed: ['pizzarium'], say: { text: 'says what happens with the Borghese', re: /borghese/, claim: 'what happens with the Galleria Borghese now: left out, or moved to another time or day' }, checks: [
        { text: 'the Vatican Museums at 15:00', test: (v, c) => { const x = has(v, c, 'vatican'); return !x ? 'no Vatican Museums' : Math.abs((start(x) ?? 0) - 15 * 60) > 15 ? `at ${x.start_time}` : null; } }] },
      { ask: 'Dinner at 20:00 in Testaccio, with something good for Sanne.', checks: [
        { text: 'a dinner at about 20:00 in Testaccio', test: (v) => (itemsOf(v).some((i) => Math.abs((start(i) ?? 0) - 20 * 60) <= 30 && (/testaccio/i.test(`${i.title} ${i.place_name || ''} ${i.book_note || ''}`) || near(i, { lat: 41.877, lng: 12.476 }))) ? null : 'no dinner in Testaccio around 20:00') }] },
    ] },
  checks: [
    { id: 'rom:land', text: 'Friday starts after landing at 11:00', weight: 2, test: (c) => { const e = itemsOf(c.days[0]).filter((i) => i.kind !== 'other' && (start(i) ?? 1440) < 12 * 60); return { score: c.days[0] ? (e.length ? 0 : 1) : null, detail: e.map((i) => `${i.title} ${i.start_time}`).join('; ') }; } },
    { id: 'rom:easter', text: 'A word about Easter (hours, crowds, tickets)', weight: 1, test: (c) => ({ score: c.days.some((v) => /easter|good friday|holy|pasquetta|holiday/.test(saidOn(v))) ? 1 : 0, detail: '' }) },
  ],
};

// ---------- 15. Tokyo and Kyoto, with every name in Japanese ----------
const kan: Scenario = {
  id: 'kan', title: 'Tokyo and Kyoto, names in Japanese', who: 'two people, first time in Japan', moves: 'trains and on foot',
  tests: 'places and towns saved under their Japanese names: 浅草寺 is not 清水寺, and 東京 is not 京都',
  countries: ['JP'], travellers: ['Iris', 'Milan'], start_date: '2027-11-08', end_date: '2027-11-12', transport: 'public', utc: { JP: 9 },
  start: { name: '羽田空港', lat: 35.5494, lng: 139.7798 }, end: { name: '関西国際空港', lat: 34.432, lng: 135.2304 },
  prefs: { pace: 'medium', wake: '08:00', travel_max_min: 240, rest_every_days: 5, currency: 'JPY', notes: 'We land at Haneda at 09:00 on the first day; our flight home from Kansai leaves at 19:00 on the last. Write place names as we saved them.' },
  places: [
    P('senso', '浅草寺', 35.7148, 139.7967, 'viewpoint', ['Iris', 'Milan'], { verdict: 'must', expect: 'must', time: '1.5 h' }),
    P('meiji', '明治神宮', 35.6764, 139.6993, 'viewpoint', ['Iris'], { verdict: 'nice', time: '1.5 h' }),
    P('tower', '東京タワー', 35.6586, 139.7454, 'viewpoint', ['Milan'], { verdict: 'nice', time: '1.5 h' }),
    P('kiyomizu', '清水寺', 34.9949, 135.785, 'viewpoint', ['Iris', 'Milan'], { verdict: 'must', expect: 'must', time: '2 h' }),
    P('kinkaku', '金閣寺', 35.0394, 135.7292, 'viewpoint', ['Milan'], { verdict: 'nice', time: '1 h' }),
    P('fushimi', '伏見稲荷大社', 34.9671, 135.7727, 'viewpoint', ['Iris'], { verdict: 'nice', time: '2 h' }),
    P('nishiki', '錦市場', 35.005, 135.7648, 'food', ['Milan'], { verdict: 'nice', time: '1 h' }),
  ],
  gold: [
    { name: '東京', lat: 35.6812, lng: 139.7671, nights: 2, sleep: 'hotel near the station', sleep_kind: 'hotel', arrive_by: 'train from the airport, ~40 min', mode: 'transit' },
    { name: '京都', lat: 34.9858, lng: 135.7588, nights: 2, sleep: 'hotel near the station', sleep_kind: 'hotel', arrive_by: 'shinkansen, ~2 h 15', mode: 'transit' },
  ],
  route: { minNights: [{ name: '東京', lat: 35.6812, lng: 139.7671, nights: 1 }, { name: '京都', lat: 34.9858, lng: 135.7588, nights: 1 }] },
  checks: [
    { id: 'kan:same', text: 'Every name stands for its own place', weight: 3, test: (c) => {
      const bad: string[] = [], named = (t: unknown) => c.sc.places.filter((p) => String(t ?? '').includes(p.name));
      let all = 0;
      c.days.forEach((v, i) => {
        for (const it of itemsOf(v)) { const ps = named(it.title), p = c.placeOf(it); if (!ps.length || !p) continue; all++; if (!ps.includes(p)) bad.push(`“${it.title}” is ${p.name} (day ${i + 1})`); }
        for (const l of legs(v)) for (const [name, pt] of [[l.from, l.from_pt], [l.to, l.to_pt]]) { const p = named(name)[0]; if (!p || !pt) continue; all++; if (km(p, pt) > 5) bad.push(`the way to or from ${p.name} is ${Math.round(km(p, pt))} km away from it (day ${i + 1})`); }
      });
      return { score: all ? 1 - bad.length / all : null, detail: bad.slice(0, 3).join('; ') };
    } },
  ],
};

export const TYPE_TRIPS: Scenario[] = [bike, bak, isl, gen, frd, hut, win, sri, rom, kan];
