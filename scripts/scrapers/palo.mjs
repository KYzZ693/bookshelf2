#!/usr/bin/env node
// Palo Publishing / สำนักพิมพ์พะโล้ (palonovel.com, LnwShop) catalog scraper.
//
// Usage:
//   node scripts/scrapers/palo.mjs                         crawl (cached) and write scripts/data/palo.json
//   node scripts/scrapers/palo.mjs --offline               rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/palo.mjs --max 20                stop after 20 products (quick test)
//   node scripts/scrapers/palo.mjs --status opus-collect-c write .pipeline/agents/opus-collect-c.json while running
//
// Source: the shop's sitemaps (category/<id>/sitemap.xml) for the product list, then each product page
// (its embedded "pdata" JSON + the long description). robots.txt: "User-agent: * / Allow: / /
// Disallow: /api/", no Crawl-delay; we keep 1 request per 3.5 s per host. Resumable: every response is
// cached in scripts/.cache/palo/, so a re-run continues where a crash stopped.
//
// Catalog notes (checked against the live shop):
// - Thai-original light novels (ไลท์โนเวล), "doujin" manga (โดจินมังงะ: original Thai comics) and two
//   artbooks. Categories 14 / 15 are per-author lines (StarlessNight, Mr. American) mixing LN and manga.
// - Consignment items ("สินค้าฝากขาย") are other publishers' books: skipped.
// - Merchandise, character goods and games (categories 9, 10, 11) are skipped unless tied to a series.
// - Colour and black-and-white printings of one volume (กานดา(ว), ทศพล) are two editions of one book:
//   B/W regular, colour "special" with a note.
import { createKit, clean, normKey } from './lib/kit.mjs';
import { discover, parseProduct } from './lib/lnwshop.mjs';
import { findVolume, RANGE_RE, pickCover, cleanSynopsis, creditsFrom, bookRow, SeriesSet, summarize, arabic, genresFrom } from './lib/catalog.mjs';

const KEY = 'palo';
const PUBLISHER = 'Palo Publishing';
const SOURCE = 'https://www.palonovel.com';
const kit = createKit({ key: KEY, publisher: PUBLISHER, minIntervalMs: 3500 });
const { warn } = kit;

// Root categories (by id) and what they hold.
const ROOTS = {
  2: 'light_novel', // ไลท์โนเวล (+ 5 pre-order, 8 merch, 12 limited sets)
  3: 'novel', // นวนิยาย (empty today)
  6: 'artbook',
  7: 'manga', // โดจินมังงะ (+ 16 PATH A WAY, 17 Cosmic Children)
  13: 'other', // documentary (empty today)
  14: 'light_novel', // ผลงานของ StarlessNight (LN + its manga)
  15: 'light_novel', // ผลงานของ Mr. American
  9: 'merch', // สินค้าตัวละคร
  10: 'game', // เกม
  11: 'merch', // เมอร์ชันไดส์
};
// Author lines: the category names the writer.
const AUTHOR_OF_CATEGORY = { 14: 'StarlessNight', 15: 'Mr. American' };

// Series fixes for titles the shop spells differently from volume to volume (product id -> series title).
// Each one was read on the product page.
const SERIES_FIX = {
  2: 'Chuunibyou War', // "Vol . 1 (ผมอยากเป็นคนธรรมดา...)": the long subtitle differs per volume
  29: 'Chuunibyou War',
  3: 'Project Mine Idol ปฏิบัติการไอดอลสาวจำเป็น', // "ปฏิบัติการไอดอลสาว ? จำเป็น" on the cover
  4: 'Project Mine Idol ปฏิบัติการไอดอลสาวจำเป็น',
  14: 'Project Mine Idol ปฏิบัติการไอดอลสาวจำเป็น',
  34: 'Project Mine Idol ปฏิบัติการไอดอลสาวจำเป็น',
  48: 'Project Mine Idol ปฏิบัติการไอดอลสาวจำเป็น',
  151: 'Project Mine Idol ปฏิบัติการไอดอลสาวจำเป็น', // "ปฏิบัติการไอดอลสาวจำเป็น เล่ม 6 (อวสาน)"
  8: "Noah's Guardian ผู้พิทักษ์แห่งโนอา", // "Noah's guardian", "Noah Guardian", "NOAH'S GUARDIAN"
  25: "Noah's Guardian ผู้พิทักษ์แห่งโนอา",
  40: "Noah's Guardian ผู้พิทักษ์แห่งโนอา",
  9: 'Justic Devil ขบวนการภูติพิทักษ์ จัสติค เดวิล',
  26: 'Justic Devil ขบวนการภูติพิทักษ์ จัสติค เดวิล',
  31: 'Monster Park Chronicle บันทึกของฉันกับมอนสเตอร์พาร์ค',
  38: 'Monster Park Chronicle บันทึกของฉันกับมอนสเตอร์พาร์ค',
  47: 'Monster Park Chronicle บันทึกของฉันกับมอนสเตอร์พาร์ค',
  10: 'Tales ปริศนาเรื่องเล่าเขย่าขวัญ', // A6 edition, "ปกการ์ตูน" = the anime-style cover, not a comic
  18: 'Tales ปริศนาเรื่องเล่าเขย่าขวัญ',
  30: 'Tales ปริศนาเรื่องเล่าเขย่าขวัญ',
  27: 'ท่านผู้นำของผมไม่น่ารักขนาดนั้นหรอก', // vol 4 is spelled "ขนาดนี้"
  36: 'ท่านผู้นำของผมไม่น่ารักขนาดนั้นหรอก',
  56: 'ท่านผู้นำของผมไม่น่ารักขนาดนั้นหรอก',
  90: 'ท่านผู้นำของผมไม่น่ารักขนาดนั้นหรอก',
  330: 'เกิดใหม่ครั้งนี้จะสร้างประเทศที่ดีได้หรือเปล่านะ', // vol 6 drops the final "นะ"
  81: 'ราชินีมือใหม่จะไขคดีได้หรือเปล่านะ', // spin-off, its own series
  109: 'ด้วยความเคารพต่อกฎบัตรของสหประชาชาติถึงตัวละครในนิยายลามกของผมจะดูโลลิแค่ไหนก็อายุเกิน 18+ ทั้งนั้นแหละ',
  133: 'ด้วยความเคารพต่อกฎบัตรของสหประชาชาติถึงตัวละครในนิยายลามกของผมจะดูโลลิแค่ไหนก็อายุเกิน 18+ ทั้งนั้นแหละ',
  156: 'ด้วยความเคารพต่อกฎบัตรของสหประชาชาติถึงตัวละครในนิยายลามกของผมจะดูโลลิแค่ไหนก็อายุเกิน 18+ ทั้งนั้นแหละ',
  194: 'อุตส่าห์ได้น้องสาวใหม่ดันเป็นเจ้าชายประจำโรงเรียน',
  70: 'แฟนของผมเป็นเด็กสาวจากรัสเซีย', // "แฟนของผมเป็นเด็กสาวจากลานนา (แฟนของผมเป็นเด็กสาวจากรัสเซียเล่ม 2)"
  42: 'Once Upon a Time in Rattanakosin กาลครั้งหนึ่งในรัตนโกสินทร์',
  84: 'ทศพล เพื่อนจริงหญิง(ไม่)แท้',
  85: 'ทศพล เพื่อนจริงหญิง(ไม่)แท้',
  107: 'ทศพล เพื่อนจริงหญิง(ไม่)แท้',
  129: 'ทศพล เพื่อนจริงหญิง(ไม่)แท้',
  197: 'ทศพล Character Book',
  146: 'กานดา(ว)', // vol 1 carries the subtitle "รักวุ่นวายของเจ้าชายทอมเกิร์ลและเจ้าหญิงทอมบอย"; 2, 3, 5 do not
  147: 'กานดา(ว)',
  176: 'กานดา(ว)',
  177: 'กานดา(ว)',
  235: 'กานดา(ว)',
  236: 'กานดา(ว)',
  314: 'กานดา(ว)',
  315: 'กานดา(ว)',
  193: 'MeDuo เมดดูโอ้ หมอป่วน X คู่หูอลเวง', // vol 2 is "Meduo หมอป่วนคู่หูอลเวง"
  295: 'MeDuo เมดดูโอ้ หมอป่วน X คู่หูอลเวง',
  284: 'RKGK รักควายกอดควาย',
  285: 'RKGK รักควายกอดควาย',
  317: 'RKGK รักควายกอดควาย',
};
// Volume fixes where the title carries no usable number (product id -> volume).
const VOLUME_FIX = {
  2: 1,
  29: 2,
  109: 1, // the vol 1 product has no number
  194: 1, // "พิมพ์ 4" is the 4th printing of vol 1
  59: 1,
  42: 2, // "once upon a time in rattanakosin 2"; vol 1 is not in the shop
  70: 2,
  197: 1,
};
// Guessed volumes (each one also raises a warning).
const VOLUME_GUESS = {
  258: [1, 'no number and no description; the shop also sells vol 2 and 3, so taken as vol 1'],
};
// Type fixes: products filed under the wrong shelf (product id -> series type).
const TYPE_FIX = {
  10: 'light_novel', // "(ปกการ์ตูน)" is the cover style; the text says ฉบับไลท์โนเวล A6
  107: 'manga', // in the LN shelf, tagged มังงะ
  129: 'manga',
  197: 'artbook',
  329: 'manga', // PATH A WAY Vol.21 reprint, pre-order shelf
};
const TYPE_GUESS = {
  167: ['manga', 'in the LN shelf with a one-line description; vol 1 (product 131) is a manga by Motto&Notto, so taken as manga'],
};
// Edition fixes (product id -> [edition_type, note]).
const EDITION_FIX = {
  10: ['regular', 'ฉบับ A6 ปกการ์ตูน'],
  18: ['special', 'ฉบับ Pocketbook B5 ปกกุ๊กไก่ ภาวดี'],
  30: ['regular', 'ฉบับ Pocketbook B5 ปกกุ๊กไก่ ภาวดี'],
  208: ['regular', 'ปกธรรมดา SET A'],
  70: ['regular', 'ชื่อเล่ม: แฟนของผมเป็นเด็กสาวจากลานนา, ฉบับปรับปรุง'],
};

function rootOf(categories, catId) {
  let c = categories.get(catId);
  let guard = 0;
  while (c && c.parent != null && guard++ < 10) c = categories.get(c.parent);
  return c ? c.id : catId;
}

// ---------- title parsing ----------

const PREFIX_RE = /^(?:\s*(?:\[[^\]]*\]|\((?:pre-?order|พรีออเดอร์)[^)]*\)|หนังสือ|นิยาย|ไลท์โนเวล|light ?novel|มังงะ|การ์ตูน|ซีรีส์|ซีรี่ส์|series)\s*)+/i;
const EDITION_RULES = [
  // A box set holds several volumes; "เล่ม 3 (หนังสือ + บ็อกเซ็ต + โปสการ์ด)" is one volume sold with a box.
  ['boxset', /^(?!.*cover card)(?:(?!.*(?:เล่ม|vol\.?)\s*\d+(?!\s*[-–~]\s*\d)).*(?:box\s?set|บ็อกซ์เซ็ต|บ็อกเซ็ต|บ๊อกเซ็ต)|.*แพ็คพิเศษ|.*\bset\b(?![-\s]*[ab]\b))/i],
  ['limited', /limited|ลิมิเต็ด/i],
  ['special', /collector'?s?\s*edition|special|ฉบับพิเศษ|ชุด\s*[ab]\b|set\s*[ab]\b|cover card|(?<!โปส)การ์ด|หนังสือ\s*\+/i],
];
const COLOUR_RE = /เล่มสี|ฉบับสี|\(สี\)|[-\s]สี$|\bcolou?r\b|\s+สี(?=\s|$)/i;
const BW_RE = /ขาวดำ|ขาว-ดำ|\bb\/?w\b/i;
const REPRINT_RE = /(?:พิมพ์(?:ครั้งที่)?\s*\d+|รีปริ(?:น|้น)ท์(?:ครั้งที่\s*\d+)?|reprint|ฉบับปรับปรุง|ฉบับแก้ไข|last edition|standard version)/gi;

function parseTitle(name) {
  let t = clean(name.replace(/\(สินค้าฝากขาย\)/g, ' ')) ?? '';
  t = t.replace(PREFIX_RE, '');
  const notes = [];
  let edition = 'regular';
  for (const [type, re] of EDITION_RULES) {
    const m = t.match(re);
    if (m) {
      if (edition === 'regular') edition = type;
      // The boxset rule matches the whole title; keep only the box / pack / set word as the note.
      const word = type === 'boxset' ? m[0].match(/box\s?set|บ็อกซ์เซ็ต|บ็อกเซ็ต|บ๊อกเซ็ต|แพ็คพิเศษ|\bset\b/i) : m;
      if (word) notes.push(word[0].trim());
    }
  }
  const range = arabic(t).match(RANGE_RE);
  if (range) edition = 'boxset';
  const colour = COLOUR_RE.test(t) && !BW_RE.test(t);
  const bw = BW_RE.test(t);
  if (colour) notes.push('ฉบับสี');
  if (bw) notes.push('ฉบับขาวดำ');
  const reprint = [...t.matchAll(REPRINT_RE)].map((m) => m[0].trim());
  notes.push(...reprint);
  if (/ปกธรรมดา/.test(t)) notes.push('ปกธรรมดา');

  const vol = range ? null : findVolume(t);
  // Series stem: everything before the volume marker (a subtitle after it belongs to the volume).
  let stem = vol ? t.slice(0, vol.index) : t;
  if (range) stem = arabic(t).slice(0, range.index);
  stem = stem
    .replace(/\((?:[^()]*?(?:ปก|พิมพ์|รีปริ|ฉบับ|edition|version|สี|ขาวดำ|จบ|set|เล่ม)[^()]*)\)/gi, ' ')
    .replace(REPRINT_RE, ' ')
    .replace(/ปกธรรมดา|เล่มเดียวจบ|เล่มจบ|อวสาน|ภาคสมบูรณ์|ฉบับสมบูรณ์|collector'?s?\s*edition|limited[^()]*edition|limited|standard version|box\s?set|บ็อกซ์เซ็ต|บ็อกเซ็ต|แพ็คพิเศษ|ฉบับมังงะ|ฉบับการ์ตูน|มังงะ|การ์ตูน|เล่มสี|เล่มขาวดำ|ขาวดำ|ชุด\s*[ab]\b.*$/gi, ' ')
    .replace(/(?:^|\s)(?:เล่ม|vol\.?)(?=\s|$)/gi, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+\?\s*$/, '')
    .replace(/[\s\-–:|/#+,(]+$/g, '')
    .replace(/^[\s\-–:|/#+,)]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  let volume = vol ? vol.volume : null;
  if (volume == null && !range && /เล่มเดียวจบ|ภาคสมบูรณ์/.test(t)) volume = 1;
  return { stem, volume, edition, notes: [...new Set(notes)], colour, bw, isRange: Boolean(range), reprint: reprint.length > 0 };
}

function typeOf(p, root) {
  const name = p.name;
  if (/artbook|art ?book|sketch ?book|photobook|photo book|อาร์ตบุ๊ก/i.test(name) || ROOTS[root] === 'artbook') return 'artbook';
  if (/มังงะ|การ์ตูน|manga|comic/i.test(name)) return 'manga';
  if (root === 7) return 'manga';
  if (/character book/i.test(name)) return 'artbook';
  return ROOTS[root] === 'novel' ? 'novel' : 'light_novel';
}

const MERCH_TYPES = [
  ['acrylic_stand', /อะคริลิค|อะคริลิก|acrylic|standee/i],
  ['keychain', /พวงกุญแจ|keychain/i],
  ['poster', /โปสเตอร์|poster/i],
  ['postcard', /โปสการ์ด|โปสต์การ์ด|postcard/i],
  ['bookmark', /ที่คั่น|bookmark/i],
  ['tapestry', /ผ้าแขวน|tapestry/i],
  ['figure', /ฟิกเกอร์|figure/i],
];

// ---------- main ----------

async function main() {
  const started = Date.now();
  console.log(`Mode: ${kit.OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${kit.MAX !== Infinity ? `, max ${kit.MAX}` : ''}`);
  kit.status({ doing: 'Reading category sitemaps', series: null, done: 0, total: 0 }, true);

  const { categories, products } = await discover(kit, SOURCE);
  const list = [...products.values()];
  console.log(`Sitemaps: ${categories.size} categories, ${list.length} products`);
  const total = Math.min(list.length, kit.MAX);

  const parsed = [];
  let done = 0;
  for (const item of list) {
    if (parsed.length >= kit.MAX) break;
    kit.status({ doing: 'Reading product pages', done, total });
    const html = await kit.getText(item.url);
    done++;
    if (!html) {
      if (!kit.OFFLINE) warn(`product ${item.id}: page not readable (${item.url})`);
      continue;
    }
    const p = parseProduct(html);
    if (!p) {
      warn(`product ${item.id}: no product data on the page`);
      continue;
    }
    p.pageUrl = item.url;
    p.sitemapCats = [...item.categories];
    parsed.push(p);
    kit.status({ series: p.name, done, total });
  }
  kit.status({ doing: 'Building series', done, total }, true);

  const skipped = {};
  const skip = (reason) => (skipped[reason] = (skipped[reason] ?? 0) + 1);
  const series = new SeriesSet(KEY);
  const merchLater = [];

  for (const p of parsed) {
    const catId = p.category?.id ?? p.sitemapCats[0];
    const root = rootOf(categories, catId);
    const all = `${p.name}\n${p.description ?? ''}\n${p.shortDescription ?? ''}`;
    if (/สินค้าฝากขาย|ฝากขาย/.test(p.name)) {
      skip('consignment (another publisher\'s book)');
      continue;
    }
    if (ROOTS[root] === 'game' || /visual novel game|เกม(?!ส์)/i.test(p.name)) {
      skip('game');
      continue;
    }
    if (ROOTS[root] === 'merch' || /เสื้อ|t-?shirt|figure|ฟิกเกอร์|แบบมัดจำ|จ่ายเต็ม/i.test(p.name)) {
      merchLater.push(p);
      continue;
    }
    if (ROOTS[root] == null) warn(`product ${p.id}: unknown root category ${root} (${p.category?.path}); treated as a book`);

    const t = parseTitle(p.name);
    let type = TYPE_FIX[p.id] ?? typeOf(p, root);
    if (TYPE_GUESS[p.id]) {
      type = TYPE_GUESS[p.id][0];
      warn(`palo:${p.id} ${p.name}: type set to ${type} (guess: ${TYPE_GUESS[p.id][1]})`);
    }
    let stem = SERIES_FIX[p.id] ?? t.stem;
    if (!stem) {
      stem = p.name;
      warn(`palo:${p.id}: series title could not be cut from "${p.name}"; full name used`);
    }
    let volume = VOLUME_FIX[p.id] !== undefined ? VOLUME_FIX[p.id] : t.isRange ? null : t.volume;
    if (VOLUME_GUESS[p.id]) {
      volume = VOLUME_GUESS[p.id][0];
      warn(`palo:${p.id} ${p.name}: volume set to ${volume} (guess: ${VOLUME_GUESS[p.id][1]})`);
    }

    let edition = t.edition;
    let notes = [...t.notes];
    if (edition === 'regular' && t.colour) edition = 'special';
    if (EDITION_FIX[p.id]) {
      edition = EDITION_FIX[p.id][0];
      notes = [EDITION_FIX[p.id][1], ...notes.filter((n) => !/set|ชุด|ปกธรรมดา|ฉบับปรับปรุง/i.test(n))];
    }
    const bonus = [];
    if (/โปสการ์ด|postcard/i.test(p.name)) bonus.push('โปสการ์ด');
    if (/บ็อกเซ็ต|บ็อกซ์เซ็ต|box/i.test(p.name) && edition !== 'boxset') bonus.push('บ็อกซ์เซ็ต');
    if (/cover card|การ์ดปก/i.test(p.name)) bonus.push('การ์ดปก');
    else if (/(?<!โปส)การ์ด/.test(p.name)) bonus.push('การ์ด');

    const cover = await pickCover(kit, p.images, { label: `palo:${p.id} ${p.name}` });
    const credits = creditsFrom(`${p.description ?? ''}\n${p.shortDescription ?? ''}`);
    const catAuthor = AUTHOR_OF_CATEGORY[catId] ?? p.sitemapCats.map((c) => AUTHOR_OF_CATEGORY[c]).find(Boolean);
    if (!credits.authors.length && catAuthor) credits.authors.push(catAuthor);
    const isbnM = arabic(all).match(/ISBN[\s:：]*((?:97[89][\s-]?)?(?:\d[\s-]?){9}[\dX])/i);

    const book = bookRow({
      ref: `${KEY}:${p.id}${volume != null && edition !== 'boxset' ? `:${volume}` : ''}`,
      title: p.name,
      volume_number: edition === 'boxset' ? null : volume,
      item_type: type,
      edition_type: edition,
      edition_notes: notes.length ? notes.join(', ') : null,
      cover_url: cover.url,
      synopsis: cleanSynopsis(p.description ?? p.shortDescription, { title: p.name }),
      price: p.priceOld && p.priceOld > (p.price ?? 0) ? p.priceOld : p.price,
      isbn: isbnM ? isbnM[1].replace(/[\s-]/g, '') : null,
      product_url: p.pageUrl,
      authors: credits.authors,
      illustrators: credits.illustrators,
      translators: credits.translators,
      bonus_items: bonus,
    });
    const s = series.get(stem, type);
    s.books.push(book);
    s._tags = [...new Set([...(s._tags ?? []), ...p.tags])];
    kit.status({ series: stem });
  }

  // Reprints of a volume the shop also lists in its earlier printing: edition "other".
  for (const s of series.list()) {
    for (const b of s.books) {
      if (b.edition_type !== 'regular' || b.volume_number == null) continue;
      if (!/พิมพ์|รีปริ|ปรับปรุง|แก้ไข/.test(b.edition_notes ?? '')) continue;
      const older = s.books.find((x) => x !== b && x.volume_number === b.volume_number && x.edition_type === 'regular' && !/พิมพ์|รีปริ|ปรับปรุง|แก้ไข/.test(x.edition_notes ?? ''));
      if (older) b.edition_type = 'other';
    }
  }

  // Merchandise tied to a series; the rest is skipped.
  const seriesList = series.list();
  for (const p of merchLater) {
    const hay = normKey(p.name);
    const best = seriesList.filter((s) => normKey(s.title).length >= 4 && hay.includes(normKey(s.title))).sort((a, b) => b.title.length - a.title.length)[0];
    if (!best) {
      skip('merchandise not tied to a Palo series');
      continue;
    }
    const mt = MERCH_TYPES.find(([, re]) => re.test(p.name));
    best.merchandise.push({
      ref: `${KEY}:${p.id}`,
      title: p.name,
      merch_type: mt ? mt[0] : 'other',
      description: cleanSynopsis(p.description, { title: p.name }),
      image_url: p.images[0] ?? null,
      price: p.priceOld && p.priceOld > (p.price ?? 0) ? p.priceOld : p.price,
      currency: 'THB',
      product_url: p.pageUrl,
    });
  }

  // Shop tags: genre-like ones become genres; all of them stay in source_labels for stage 3.
  for (const s of series.list()) {
    s.genres = genresFrom(s._tags);
    s.source_labels = s._tags ?? [];
  }
  const out = series.finish();
  // Same title as novel and manga: the manga keeps the plain title, the novel gets "(นิยาย)".
  const byTitle = new Map();
  for (const s of out) (byTitle.get(normKey(s.title)) ?? byTitle.set(normKey(s.title), []).get(normKey(s.title))).push(s);
  for (const g of byTitle.values()) if (g.length > 1) for (const s of g) if (s.series_type === 'light_novel') s.title = `${s.title} (นิยาย)`;

  if (!out.some((s) => s.books.some((b) => b.isbn))) warn('isbn: no product page gives one (no barcode field, no "ISBN" in the text)');
  warn('publication_date not collected: the shop gives only the date the product was posted, not a release date');
  warn("covers left null on palo:1, 3, 4, 5 (images about 1510 x 1780): each is the print file, front cover plus spine (checked by eye on palo:3); crop the spine when rehosting");
  const result = {
    publisher: PUBLISHER,
    key: KEY,
    source: SOURCE,
    generated_at: new Date().toISOString(),
    summary: summarize(out, { products_listed: list.length, products_read: parsed.length, skipped }),
    warnings: kit.warnings,
    series: out,
  };
  await kit.writeOutput(result);
  const sm = result.summary;
  console.log(`series ${sm.series}, books ${sm.books}, merchandise ${sm.merchandise}, covers ${sm.with_cover}, synopsis ${sm.with_synopsis}, skipped ${JSON.stringify(skipped)}, warnings ${kit.warnings.length}`);
  const blocked = kit.blockedHosts();
  if (blocked.length) console.log(`BLOCKED: ${blocked.join('; ')}`);
  console.log(`Runtime ${((Date.now() - started) / 1000).toFixed(0)}s`);
  kit.status({ doing: 'Checking output', series: null, done, total }, true);
  kit.finish('running');
}

main().catch((err) => {
  console.error(err);
  kit.status({ doing: 'Scraper error' }, true);
  kit.finish('running');
  process.exit(1);
});
