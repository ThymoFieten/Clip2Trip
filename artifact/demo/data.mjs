// The demo page's data (npm run build-demo): public TikToks of travel creators, saved by two made-up people, and a made-up trip.
// The page only links to each video and names its maker: no copied video, picture or whole caption. `quote` = the few words
// of the caption that name the place, as the app keeps them. Videos disappear: npm run build-demo -- --links checks them.
let n = 0;
const id = (k) => `00000000-0000-4000-8000-${k}${String(++n).padStart(11, "0")}`;
const ROBIN = id(1), KIM = id(1);
export const users = [{ id: ROBIN, name: "Robin", slot: 1 }, { id: KIM, name: "Kim", slot: 2 }];
export const reels = [], pins = [];
const day = (back) => new Date(Date.parse("2026-12-20T18:00:00Z") - back * 864e5).toISOString();

/** One video with its places: [name, region, country, lat, lng, category, time needed, what to know, quote (default: the name)]. */
function reel(user, video, about, places, note = null) {
  const maker = video.split("/")[0];
  const r = { id: id(2), user_id: user, sender_name: user === ROBIN ? "Robin" : "Kim", kind: "ig_reel", source: "tiktok", permalink: `https://www.tiktok.com/${maker}/video/${video.split("/")[1]}`,
    caption: `${about} (Video by ${maker})`, note, status: "placed", received_at: day(reels.length), has_frames: false };
  reels.push(r);
  for (const [place_name, region, country, lat, lng, category, time_needed, blurb, quote] of places)
    pins.push({ id: id(3), reel_id: r.id, user_id: user, place_name, region, country, lat, lng, category, time_needed, blurb, confidence: 0.9,
      geo_source: "osm", precision: "exact", evidence: "caption", evidence_quote: quote || place_name, manual: false, created_at: r.received_at });
}
// Iceland: what the trip is made of
reel(ROBIN, "@guidetoiceland/7277000728911138081", "Two waterfalls you can walk behind", [
  ["Seljalandsfoss", "South Iceland", "IS", 63.6156, -19.9886, "viewpoint", "45 min", "Waterfall with a path behind the curtain. You will get wet."],
  ["Kvernufoss", "South Iceland", "IS", 63.5287, -19.4805, "viewpoint", "45 min", "Quieter waterfall, a short walk from the Skógar museum. You can go behind this one too."]]);
reel(KIM, "@megsandpat/7383331663452982546", "Where they filmed Game of Thrones in Iceland", [
  ["Skógafoss", "South Iceland", "IS", 63.5321, -19.5113, "viewpoint", "1 h", "Climb the stairs beside the falls; the river path goes on to more waterfalls.", "Skogafoss"],
  ["Fjaðrárgljúfur", "South Iceland", "IS", 63.7713, -18.1719, "viewpoint", "1 h", "Narrow green canyon with a path along the rim.", "Fjaðrárgljúfur Canyon"],
  ["Reynisfjara", "South Iceland", "IS", 63.4044, -19.0450, "beach", "1 h 30", "Black beach with basalt columns. Stay well away from the water: sneaker waves.", "Reynisfjara Black Sand Beach"],
  ["Kirkjufell", "West Iceland", "IS", 64.9417, -23.3069, "viewpoint", "1 h", "The view with the small waterfall is a few minutes from the car park.", "Kirkjufell Mountain"],
  ["Svínafellsjökull", "East Iceland", "IS", 64.0227, -16.8027, "viewpoint", "45 min", "Glacier tongue. Don't walk onto the ice without a guide."],
  ["Þingvellir", "South Iceland", "IS", 64.2591, -21.1213, "viewpoint", "2 h", "Rift valley where Iceland's first parliament met.", "Thingvellir National Park"]], "the black beach please!");
reel(ROBIN, "@guidetoiceland/7422548014146784545", "Icebergs and seals in a glacier lagoon", [["Jökulsárlón", "East Iceland", "IS", 64.0784, -16.2306, "viewpoint", "2 h", "Glacier lagoon. The ice washes up on the beach across the road.", "Jökulsárlón glacier lagoon"]]);
reel(ROBIN, "@andyescapes/7567299941513661714", "A waterfall on a different scale", [["Dettifoss", "North Iceland", "IS", 65.8147, -16.3846, "viewpoint", "1 h 30", "One of Europe's most powerful waterfalls. The west side has the paved road.", "dettifoss"]]);
reel(KIM, "@exploringelsewhere/7589337187582217503", "The whale watching capital", [["Húsavík", "North Iceland", "IS", 66.0449, -17.3389, "activity", "3 h", "Whale watching from the old harbour. Book a day ahead and dress warm."]], "can we do this one?");
reel(ROBIN, "@travelwithwes/7526627172560227615", "The hot dog stand of Reykjavík", [["Bæjarins Beztu", "Reykjavík", "IS", 64.1484, -21.9384, "food", "20 min", "Hot dog stand by the harbour. Order one with everything.", "@baejarinsbeztupylsur"]]);
reel(ROBIN, "@justin_hikes/7399426273958792491", "Arrowhead Mountain from Game of Thrones", [["Kirkjufell", "West Iceland", "IS", 64.9417, -23.3069, "viewpoint", "1 h", "Iceland's best-known mountain, with a small waterfall in front.", "Kirkjufell Mountain"]]);
// Elsewhere: places waiting for a trip of their own
reel(KIM, "@roadynz/7538214292923911442", "Five places for a week in New Zealand", [
  ["Milford Sound", "Southland", "NZ", -44.6718, 167.9255, "viewpoint", "full day", "Fjord with waterfalls. The road there is half the trip; take the boat."],
  ["Aoraki / Mount Cook", "Canterbury", "NZ", -43.7349, 170.0977, "hike", "full day", "The Hooker Valley Track is flat and ends at a glacier lake.", "Mount Cook National Park"],
  ["Wānaka", "Otago", "NZ", -44.6942, 169.1365, "town", "1 day", "Lake town with good walks around it.", "Wanaka"],
  ["Queenstown", "Otago", "NZ", -45.0322, 168.6610, "town", "1 day", "Lake, mountains and everything that raises your heart rate."],
  ["Kaikōura", "Canterbury", "NZ", -42.4006, 173.6811, "activity", "half day", "Whales and seals close to the coast.", "Kaikoura"]]);
const more = [
  [ROBIN, "@roadynz/7514794950802836744", "Up before the sun", "Roys Peak", "Otago", "NZ", -44.6380, 169.0690, "hike", "5-6 h", "Steep the whole way. Closed for lambing in October and early November.", "Roy’s Peak"],
  [KIM, "@alex.and.aimee/7324033661970435361", "Kyoto before the crowds", "Fushimi Inari Taisha", "Kyoto", "JP", 34.9671, 135.7727, "viewpoint", "2-3 h", "Thousands of red gates up the mountain. Quiet at sunrise, packed by nine.", "#fushimiinari"],
  [ROBIN, "@biteswithlily/7364025217993166087", "Eating through a market in Kyoto", "Nishiki Market", "Kyoto", "JP", 35.0050, 135.7649, "food", "1 h 30", "Covered street with a hundred food stalls. Most close around five."],
  [KIM, "@tiffiewanders/7254899291091782914", "The classic view of Mount Fuji", "Chureito Pagoda", "Yamanashi", "JP", 35.5012, 138.8014, "viewpoint", "1 h", "398 steps up to the pagoda with Fuji behind it."],
  [ROBIN, "@sandymakessense/7209221203419008261", "The one-day Inca trail", "Machu Picchu", "Cusco", "PE", -13.1631, -72.5450, "activity", "half day", "Tickets are for a fixed time and route; book weeks ahead."],
  [KIM, "@jamie.fisch/7513986559419354399", "Sandboarding down the dunes", "Huacachina", "Ica", "PE", -14.0875, -75.7626, "activity", "3 h", "Oasis between high dunes. Buggies leave before sunset.", "#huacachina"],
  [KIM, "@caitlinlaurent/7251596520309443841", "How the shuttle works", "Moraine Lake", "Alberta", "CA", 51.3217, -116.1860, "viewpoint", "2 h", "No private cars: take the shuttle. The road is closed in winter."],
  [ROBIN, "@renee.roaming/7340097185163414830", "The towers of Patagonia", "Mirador Las Torres", "Magallanes", "CL", -50.9427, -72.9497, "hike", "full day", "Hike to the towers: about eight hours there and back.", "Mirador las Torres"],
  [ROBIN, "@victormatara/7301178921209597189", "Cape Town from the cable car", "Table Mountain", "Western Cape", "ZA", -33.9628, 18.4098, "hike", "half day", "The cable car stops in strong wind; check in the morning."],
  [KIM, "@tripiwi/7260625554636836122", "Tips for two days in Petra", "Petra", "Ma'an", "JO", 30.3285, 35.4444, "activity", "full day", "Start early and walk on to the Monastery."],
  [KIM, "@jamie_travel/7520638744311958806", "A loop in the Dolomites, and how to park", "Tre Cime di Lavaredo", "Veneto", "IT", 46.6187, 12.3027, "hike", "4 h", "Loop of ten kilometres with huts on the way. Reserve parking online.", "Tre Cime"],
  [ROBIN, "@austin.rutland/7516571223984180511", "A day in Lofoten", "Haukland Beach", "Lofoten", "NO", 68.1980, 13.5292, "beach", "2 h", "White sand between mountains. The water stays cold."],
  [KIM, "@mazepatravel/7281989839698922785", "The story of the pastel de nata", "Manteigaria", "Lisbon", "PT", 38.7107, -9.1437, "food", "20 min", "Custard tarts at the counter, fresh from the oven."],
  [ROBIN, "@beautifuldestinations/7387775106874952992", "A hidden beach in the Algarve", "Praia do Carvalho", "Algarve", "PT", 37.0867, -8.4317, "beach", "2 h", "Small beach between cliffs; you get there through a tunnel in the rock."],
  [KIM, "@joslaloh/7265527116278631682", "Sunrise in the heart of Australia", "Uluru", "Northern Territory", "AU", -25.3444, 131.0369, "viewpoint", "half day", "Walk around the base early, before the heat."],
  [ROBIN, "@mattandkarensmith/7157776519815761198", "A short hike down into the canyon", "Ooh Aah Point", "Arizona", "US", 36.0615, -112.0870, "hike", "2 h", "On the South Kaibab Trail. Take the free shuttle, and bring water: there is none on the trail.", "Ooh-Aah Point"],
];
for (const [user, video, about, ...place] of more) reel(user, video, about, [place]);

// ---------- The trip: round Iceland in eight days ----------
const TRIP = id(4), START = "2027-06-12";
const date = (i) => new Date(Date.parse(START) + i * 864e5).toISOString().slice(0, 10);
const REYKJAVIK = { name: "Reykjavík", lat: 64.1466, lng: -21.9426, country: "IS" };
const STOPS = [["Vík", 63.4186, -19.0060, 2, "Vík campsite"], ["Höfn", 64.2539, -15.2082, 1, "Höfn campsite"], ["Egilsstaðir", 65.2669, -14.3948, 1, "Egilsstaðir campsite"],
  ["Akureyri", 65.6885, -18.1262, 2, "Hamrar campsite"], ["Grundarfjörður", 64.9240, -23.2630, 1, "Campsite by the harbour"]];
const DRIVES = [[150, 187], [200, 272], [195, 235], [215, 265], [300, 390], [140, 180]]; // minutes, km
const pt = (p) => ({ lat: p.lat, lng: p.lng });
const at = [REYKJAVIK, ...STOPS.map(([name, lat, lng]) => ({ name, lat, lng })), REYKJAVIK];
const routeLeg = (i) => ({ mode: "drive", minutes: DRIVES[i][0], km: DRIVES[i][1], est: false, from_pt: pt(at[i]), to_pt: pt(at[i + 1]) });
const stops = STOPS.map(([place_name, lat, lng, nights, sleep], i) => ({ id: id(5), seq: i, place_name, lat, lng, country: "IS", nights, sleep, sleep_kind: "camp", leg: routeLeg(i) }));
/** The day's drives past its stops: [to, minutes, km] each. */
const drive = (from, ...to) => { let a = from; return to.map(([b, minutes, km]) => { const l = { mode: "drive", from: a.name, to: b.name, minutes, km, est: false, from_pt: pt(a), to_pt: pt(b) }; a = b; return l; }); };
const saved = (name) => { const p = pins.find((x) => x.place_name === name); if (!p) throw new Error("no pin " + name); return { name, lat: p.lat, lng: p.lng, pin: p.id }; };
const spot = (name, lat, lng) => ({ name, lat, lng });
const item = (start_time, minutes, p, o = {}) => ({ id: id(6), kind: "activity", start_time, minutes, title: p.name, place_name: p.name, lat: p.lat, lng: p.lng, pin_id: p.pin || null, source: p.pin ? "reel" : "manual", ...o });
const [, VIK, HOFN, EGIL, AKU, GRUND] = at;
const SELJ = saved("Seljalandsfoss"), SKOG = saved("Skógafoss"), REYN = saved("Reynisfjara"), JOK = saved("Jökulsárlón"), HENG = spot("Hengifoss", 65.0739, -14.8900), DETT = saved("Dettifoss"), HUSA = saved("Húsavík"), KIRK = saved("Kirkjufell"), HOTDOG = saved("Bæjarins Beztu");
const DYRH = spot("Dyrhólaey", 63.4022, -19.1306), CANYON = saved("Fjaðrárgljúfur"), VESTRA = spot("Stokksnes", 64.2440, -14.9640), MYV = spot("Mývatn Nature Baths", 65.6310, -16.8480), HVIT = spot("Hvítserkur", 65.6063, -20.6353), ARN = spot("Arnarstapi", 64.7680, -23.6240);
const DAYS = [
  [0, drive(REYKJAVIK, [SELJ, 100, 127], [SKOG, 25, 29], [REYN, 35, 34], [VIK, 15, 11]), [item("10:30", 45, SELJ), item("12:00", 75, SKOG), item("14:15", 90, REYN), item("19:00", 75, spot("Dinner in Vík", 63.4190, -19.0080), { kind: "meal" })], "Never turn your back on the waves at Reynisfjara."],
  [0, drive(VIK, [DYRH, 20, 18], [VIK, 20, 18]), [item("10:00", 120, DYRH), item("14:00", 90, spot("Vík swimming pool", 63.4200, -19.0100), { optional: true })], "Puffins sit on the cliffs of Dyrhólaey until August."],
  [1, drive(VIK, [CANYON, 60, 76], [JOK, 100, 130], [HOFN, 65, 80]), [item("10:15", 60, CANYON), item("13:30", 120, JOK), item("19:00", 75, spot("Langoustine in Höfn", 64.2500, -15.2030), { kind: "meal" })], "Walk across the road from the lagoon to see the ice on the beach."],
  [2, drive(HOFN, [VESTRA, 20, 16], [HENG, 200, 240], [EGIL, 35, 35]), [item("08:30", 60, VESTRA), item("14:00", 120, HENG)]],
  [3, drive(EGIL, [DETT, 120, 165], [MYV, 60, 62], [AKU, 75, 87]), [item("11:00", 90, DETT), item("14:30", 120, MYV, { cost: 7500, currency: "ISK", book_ahead: true, book_note: "Book a time slot online" })]],
  [3, drive(AKU, [HUSA, 65, 76], [AKU, 65, 76]), [item("10:00", 180, HUSA, { title: "Whale watching in Húsavík", cost: 13500, currency: "ISK", book_ahead: true, book_note: "Book the 10:00 boat", booked: true })], "It is colder on the water than you think: bring a hat."],
  [4, drive(AKU, [HVIT, 165, 200], [GRUND, 165, 200]), [item("11:30", 45, HVIT), item("20:00", 60, KIRK)], "In June the light on Kirkjufell is best late in the evening."],
  [4, drive(GRUND, [ARN, 50, 55], [REYKJAVIK, 140, 190]), [item("10:00", 90, ARN), item("15:00", 30, HOTDOG, { kind: "meal" })]],
];
const trip = { id: TRIP, name: "Iceland ring road", country: "IS", countries: ["IS"], owner_id: ROBIN, members: [ROBIN, KIM], excluded: [], created_at: day(3) };
export const mock = {
  users, reels, pins, requests: [], bots: [], frames: {}, trips: [trip],
  plans: { [TRIP]: {
    trip: { ...trip, start_date: START, end_date: date(DAYS.length - 1), start_place: REYKJAVIK, end_place: REYKJAVIK, transport: "car", phase: "days", plan_rev: 1, end_leg: routeLeg(STOPS.length),
      prefs: { pace: "medium", wake: "08:00", drive_normal_min: 330, drive_max_min: 390 } },
    stops,
    days: DAYS.map(([s, travel, items, tips], i) => ({ id: id(7), day_no: i + 1, date: date(i), stop_id: i < DAYS.length - 1 ? stops[s].id : null, branch: null, branch_label: null, status: "locked", travel, items: items.map((x, seq) => ({ ...x, seq })), tips: tips || null })),
  } },
};
/** The route's legs, for drawing its roads (build-demo.mjs --roads). */
export const routeLegs = at.slice(1).map((b, i) => [pt(at[i]), pt(b)]);
