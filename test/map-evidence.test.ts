import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSrc } from '../artifact/tools/load-src.mjs';
import { ANSWER, BASICS, CLAUDE, IN_NZ } from './helpers/map-page.js';

// Claude no longer rates its own confidence. It says where a place's name comes from and quotes the words;
// the page (artifact/src/reels/answer.js) checks the quote against the reel's text and pins a reel only when a checked
// name is also found on OpenStreetMap. These run the page's own code.
function page(onOsm: (name: string) => boolean) {
  const saved: { status: string; pins: any[]; reason: string | null }[] = [];
  const env = {
    locateAll: async (list: any[]) => list.map((f) => ({ ...f, geo_source: onOsm(f.place_name) ? 'osm' : 'claude' })),
    opInsertPins: async (_r: any, pins: any[], status: string, reason: string | null) => void saved.push({ status, pins, reason }),
    opSetStatus: async (_r: any, status: string, reason: string | null) => void saved.push({ status, pins: [], reason }),
  };
  const { checkEvidence, validateAnswer, applyResult, evidenceText } = loadSrc([...BASICS, ...ANSWER], { ...IN_NZ, ...CLAUDE, ...env });
  return { checkEvidence, validateAnswer, applyResult, evidenceText, saved };
}
const reel = { caption: 'Best hike in Wanaka!\n📍 Roys Peak Track, Wanaka', note: 'Where: near Glenorchy', transcript: 'we drove up to Isthmus Peak at sunrise' };
const place = (o: object) => ({ place_name: 'Roys Peak', search: 'Roys Peak Track', country: 'NZ', lat: -44.6, lng: 169.05, category: 'hike', ...o });
const job = () => ({ hadImages: true, stats: { placed: 0, places: 0, unplaced: 0 } });

test('checkEvidence: real quotes pass, invented or unrelated ones become "visual"', () => {
  const { checkEvidence } = page(() => true);
  const ev = (o: object, r: object = reel, img = true) => checkEvidence({ ...place({}), ...o }, r, img);
  assert.deepEqual(ev({ evidence: 'tag', evidence_quote: '📍 Roys Peak Track' }), { evidence: 'tag', evidence_quote: '📍 Roys Peak Track' });
  assert.equal(ev({ evidence: 'caption', evidence_quote: 'roys  peak track' }).evidence, 'caption', 'case and spaces do not matter');
  assert.equal(ev({ evidence: 'caption', evidence_quote: 'Roys Peak summit loop' }).evidence, 'visual', 'not in the text');
  assert.equal(ev({ evidence: 'caption', evidence_quote: 'Best hike' }).evidence, 'visual', 'quote does not name the place');
  assert.equal(ev({ place_name: 'Isthmus Peak', search: 'Isthmus Peak', evidence: 'caption', evidence_quote: 'Isthmus Peak' }).evidence, 'voiceover', 'found in another text: that one');
  assert.equal(ev({ evidence: 'on_screen', evidence_quote: 'ROYS PEAK' }).evidence, 'caption', 'on screen, but the caption has the name too');
  assert.equal(ev({ evidence: 'on_screen', evidence_quote: 'ROYS PEAK' }, { caption: 'What a view' }).evidence, 'on_screen');
  assert.equal(ev({ evidence: 'on_screen', evidence_quote: 'ROYS PEAK' }, { caption: 'What a view' }, false).evidence, 'visual', 'no images, nothing on screen');
  assert.equal(ev({ evidence: 'visual', evidence_quote: '' }).evidence, 'visual');
  const jp = { caption: '📍伏見稲荷大社 京都' };
  assert.equal(checkEvidence({ place_name: 'Fushimi Inari Taisha', search: '伏見稲荷大社', evidence: 'tag', evidence_quote: '伏見稲荷大社' }, jp, true).evidence, 'tag', 'non-Latin names');
});

test('checkEvidence: a 📍 line with only the address proves the name that stands elsewhere in the text', () => {
  const { checkEvidence } = page(() => true);
  const caption = 'Tầm Vị cooks like a grandmother 🇻🇳 📸 @hanoi_photos\n📍 4B Yên Thế, Ba Đình';
  const ev = (name: string, quote: string, source = 'tag', text = caption) => checkEvidence({ place_name: name, search: name, evidence: source, evidence_quote: quote }, { caption: text }, true);
  assert.deepEqual(ev('Tầm Vị', '📍 4B Yên Thế, Ba Đình'), { evidence: 'caption', evidence_quote: 'Tầm Vị' });
  assert.equal(ev('Bún Chả Hương Liên', '📍 4B Yên Thế, Ba Đình').evidence, 'visual', 'a name that is nowhere');
  assert.equal(ev('Tầm Vị', '📍 24 Lê Văn Hưu').evidence, 'visual', 'an address that is nowhere');
  assert.equal(ev('Hanoi', '📍 4B Yên Thế, Ba Đình').evidence, 'visual', 'only in a credit');
  assert.equal(ev('Tầm Vị', 'cooks like a grandmother', 'caption').evidence, 'visual', 'not a 📍 line');
  assert.equal(ev('浅草寺', '📍 台東区浅草2-3-1', 'tag', '朝の浅草寺\n📍 台東区浅草2-3-1').evidence, 'tag', 'a name in another script');
});

test('checkEvidence: an @handle with the full name counts, somebody else\'s handle does not', () => {
  const { checkEvidence } = page(() => true);
  const caption = 'Start at @hideandseekcoffee, lunch at @pennyfarthingpubvictoria, then @ivysbookshop. @queenstown 📸 @queenstown_photos @coffeelover';
  const ev = (name: string, quote: string, source = 'caption') => checkEvidence({ place_name: name, search: name, evidence: source, evidence_quote: quote }, { caption }, true).evidence;
  assert.equal(ev('Hide & Seek Coffee', '@hideandseekcoffee'), 'caption');
  assert.equal(ev('Hide + Seek Coffee', 'Start at @hideandseekcoffee'), 'caption');
  assert.equal(ev('Penny Farthing Pub', '@pennyfarthingpubvictoria'), 'caption', 'the town behind the name is fine');
  assert.equal(ev("Ivy's Book Shop", '@ivysbookshop'), 'caption');
  assert.equal(ev('Queenstown', '@queenstown'), 'caption');
  assert.equal(ev('Coffee Corner', 'Coffee Corner'), 'visual', 'no handle quoted, none with that name');
  // The model looked up whose account it is: the name may differ from the handle, the handle must be there, whole.
  const shop = (quote: string, source = 'caption') => checkEvidence({ place_name: 'A La Mode Consignment Store', search: 'A La Mode Consignment Store', evidence: source, evidence_quote: quote }, { caption: 'Dress up at @alamodeoakbay. 👗' }, true);
  assert.deepEqual(shop('@alamodeoakbay'), { evidence: 'caption', evidence_quote: '@alamodeoakbay' });
  assert.equal(shop('@alamode').evidence, 'visual', 'only part of the handle');
  assert.equal(shop('@alamodeoakbay', 'visual').evidence, 'visual', 'the model itself calls it a guess');
  assert.equal(ev('The Avenue Gallery', '@theavenuegallery'), 'visual', 'not in the caption');
  // The model tidies the handle into a name, or says it only saw it: the handle itself becomes the quote.
  const full = (source: string, quote: string) => checkEvidence({ place_name: 'Hide & Seek Coffee', search: 'Hide and Seek Coffee', evidence: source, evidence_quote: quote }, { caption }, true);
  assert.deepEqual(full('caption', 'Hide & Seek Coffee'), { evidence: 'caption', evidence_quote: '@hideandseekcoffee' });
  assert.deepEqual(full('visual', ''), { evidence: 'caption', evidence_quote: '@hideandseekcoffee' });
  assert.equal(checkEvidence({ place_name: 'Queenstown', search: 'Queenstown', evidence: 'caption', evidence_quote: '@queenstown_photos' }, { caption: '📸 @queenstown_photos' }, true).evidence, 'visual', 'a credit');
});

test('applyResult: checked name + OpenStreetMap places the reel; names OSM missed ride along dashed', async () => {
  const p = page((n) => n === 'Roys Peak');
  await p.applyResult(reel, { places: [
    { ...place({}), source: 'tag', quote: '📍 Roys Peak Track, Wanaka' },
    { ...place({ place_name: 'Isthmus Peak', search: 'Isthmus Peak' }), source: 'voiceover', quote: 'Isthmus Peak' },
    { ...place({ place_name: 'Some lake', search: 'Some lake' }), source: 'visual', quote: '' },
  ] }, job());
  const [s] = p.saved;
  assert.equal(s!.status, 'placed');
  assert.deepEqual(s!.pins.map((x: any) => [x.place_name, x.geo_source, x.evidence, x.confidence]), [
    ['Roys Peak', 'osm', 'tag', 0.9],
    ['Isthmus Peak', 'claude', 'voiceover', 0.5],
  ]);
});

test('applyResult: an invented quote, or a name OSM does not know, waits for a check', async () => {
  let p = page(() => true);
  await p.applyResult(reel, { places: [{ ...place({}), source: 'caption', quote: 'Roys Peak, the famous one' }] }, job());
  assert.equal(p.saved[0]!.status, 'unplaced');
  assert.match(p.saved[0]!.reason!, /Only recognised from the images/);
  assert.equal(p.saved[0]!.pins[0].evidence, 'visual');

  p = page(() => false);
  await p.applyResult(reel, { places: [{ ...place({}), source: 'tag', quote: 'Roys Peak Track' }] }, job());
  assert.equal(p.saved[0]!.status, 'unplaced');
  assert.match(p.saved[0]!.reason!, /Named in the 📍 tag, but "Roys Peak Track" wasn't found on OpenStreetMap/);
});

test('validateAnswer: evidenced is empty when Haiku only guessed (then the default model is asked)', () => {
  const p = page(() => true);
  assert.equal(p.validateAnswer({ places: [{ ...place({}), source: 'visual', quote: '' }] }, reel, true).evidenced.length, 0);
  assert.equal(p.validateAnswer({ places: [{ ...place({}), source: 'tag', quote: 'Roys Peak Track' }] }, reel, true).evidenced.length, 1);
  assert.equal(p.evidenceText({ evidence: 'tag', evidence_quote: '📍 Roys Peak' }), 'named in the 📍 tag “📍 Roys Peak”');
});

test('validateAnswer: a place repeated in one answer counts once; same name far apart stays two', () => {
  const p = page(() => true);
  const ten = Array.from({ length: 10 }, (_, i) => ({ ...place({}), lat: -44.6 + i * 0.001, source: 'tag', quote: 'Roys Peak Track' }));
  const other = { ...place({ place_name: 'Isthmus Peak', search: 'Isthmus Peak', lat: -44.73, lng: 169.25 }), source: 'voiceover', quote: 'Isthmus Peak' };
  const v = p.validateAnswer({ places: [...ten, other] }, reel, true);
  assert.deepEqual(v.places.map((x: any) => x.place_name), ['Roys Peak', 'Isthmus Peak'], 'the repeats do not use up the 12 places either');
  const far = p.validateAnswer({ places: [place({ place_name: 'Blue Pools' }), place({ place_name: 'Blue Pools', lat: -45.6 })] }, reel, true);
  assert.equal(far.places.length, 2);
});

test('"temple" in the caption does not name a guessed temple', () => {
  const { checkEvidence } = page(() => true);
  const ev = (quote: string, caption: string) => checkEvidence({ place_name: 'Kodai-ji Temple', search: '高台寺', evidence: 'caption', evidence_quote: quote }, { caption }, true).evidence;
  assert.equal(ev('Hidden beautiful temple in Kyoto', 'Hidden beautiful temple in Kyoto'), 'visual');
  assert.equal(ev('Kodai-ji temple', 'We loved Kodai-ji temple'), 'caption');
});
