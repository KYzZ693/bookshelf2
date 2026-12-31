#!/usr/bin/env node
// Punica / พูนิก้า (blackaholicshop.com, "Black Aholic Shop by Punica", LnwShop) catalog scraper.
//
// Usage:
//   node scripts/scrapers/punica.mjs                          crawl (cached) and write scripts/data/punica.json
//   node scripts/scrapers/punica.mjs --offline                rebuild from the on-disk cache only (no network)
//   node scripts/scrapers/punica.mjs --max 20                 stop after 20 products (quick test)
//   node scripts/scrapers/punica.mjs --status opus-collect-c  write .pipeline/agents/opus-collect-c.json while running
//
// Source: the shop's sitemaps (category/<id>/sitemap.xml) for the product list, then each product page
// (embedded "pdata" JSON: name, price, barcode = ISBN, category path, tags; plus the long description).
// robots.txt: "User-agent: * / Allow: / / Disallow: /api/", no Crawl-delay; 1 request per 3.5 s per host.
// Resumable: every response is cached in scripts/.cache/punica/.
//
// Catalog notes (checked against the live shop):
// - The publisher row is named exactly "Punica" (seeded already); this file must say the same.
// - Book tree = category 3 "หนังสือ": 4 นิยาย (novels, one sub-category per series), 5 การ์ตูน (comics, one
//   per series), 6 สารานุกรม / 79 สารานุตูน (illustrated encyclopedias), 8 หนังสือรวมภาพ (artbooks),
//   7 นิตยสาร Blacx (magazine), 9 หนังสืออื่นๆ (fanbooks, guide books).
// - Category 83 "หนังสือ SET สุดคุ้ม" re-bundles volumes that are listed one by one: skipped.
// - Category 10 "สินค้า Premium" is goods; kept as merchandise only when it names a Punica series.
// - Same story as a novel and as a comic (การิน, ภาม, วงกต, โซเชียลพิพากษา ...): two series, the novel's
//   title gets "(นิยาย)".
import { createKit, clean, normKey, isbn13 } from './lib/kit.mjs';
import { discover, parseProduct } from './lib/lnwshop.mjs';
import { findVolume, RANGE_RE, pickCover, cleanSynopsis, creditsFrom, bookRow, SeriesSet, summarize, arabic, genresFrom } from './lib/catalog.mjs';

const KEY = 'punica';
const PUBLISHER = 'Punica';
const SOURCE = 'https://www.blackaholicshop.com';
const kit = createKit({ key: KEY, publisher: PUBLISHER, minIntervalMs: 3500 });
const { warn } = kit;

// Branch (category id directly under "หนังสือ") -> series type.
// สารานุกรม (illustrated lore encyclopedias) and the Blacx magazine are neither novels nor manga: "other".
const BRANCH_TYPE = { 4: 'novel', 5: 'manga', 6: 'other', 79: 'manga', 8: 'artbook', 7: 'other', 9: 'other' };
const BOOK_ROOT = 3;
const SET_ROOT = 83;
const PREMIUM_ROOT = 10;

// Series decided by hand (product id -> series title); each was read on the product page.
const BLACX = 'การิน Blacx ปริศนาอาถรรพ์ ‘สีดำ’';
const SERIES_FIX = {
  // "การิน ปริศนาอาถรรพ์ "สีดำ" ฉบับ Re-Cover เล่ม N": the same books as "การิน Blacx ปริศนาอาถรรพ์ ‘สีดำ’ เล่ม N"
  435: BLACX, 436: BLACX, 444: BLACX, 445: BLACX, 588: BLACX, 589: BLACX,
  172: 'ภาม คนรับจ้างตาย Comic Special', 173: 'ภาม คนรับจ้างตาย Comic Special', 174: 'ภาม คนรับจ้างตาย Comic Special', 175: 'ภาม คนรับจ้างตาย Comic Special',
  41: 'โซเชียลพิพากษา Witch Hunt', 42: 'โซเชียลพิพากษา Witch Hunt', 43: 'โซเชียลพิพากษา Witch Hunt', 44: 'โซเชียลพิพากษา Witch Hunt',
  1165: 'ภาม คนรับจ้างตาย ภาคผู้แสวงกรรม', 1171: 'ภาม คนรับจ้างตาย ภาคผู้แสวงกรรม', 1208: 'ภาม คนรับจ้างตาย ภาคผู้แสวงกรรม',
  354: 'ภาม คนรับจ้างตาย ภาคปริศนาชายผมแดง', // "ภาค 2 ปริศนาชายผมแดง ตอน 8"
  656: 'ภาม คนรับจ้างตาย ปฐมบทคนจ้างตาย', // "ปฐมบทคนจ้างตาย จากซีรีส์ ภาม คนรับจ้างตาย"
  408: 'ผู้พิทักษ์หนูน้อยหมวกแดง', // "- Guardian Corporation Next - ภารกิจที่ 6"
  85: 'วงกต เรื่องเฮี้ยนหลังห้อง เทอมหลอก-หลอน', 462: 'วงกต เรื่องเฮี้ยนหลังห้อง เทอมหลอก-หลอน', // "เทอม : หลอก-หลอน"
  622: 'การิน : อาถรรพ์ X สาป X อสูร',
  15: 'BRIGHT BLACK เกมสะบั้นประสาท', 16: 'BRIGHT BLACK เกมสะบั้นประสาท',
  157: 'Black Blood', 158: 'Black Blood', 159: 'Black Blood',
  211: 'บริษัทพิทักษ์คุณหนู The Lost Guardian: Kapper Version',
  212: 'บริษัทพิทักษ์คุณหนู The Lost Guardian: Akin Version', 213: 'บริษัทพิทักษ์คุณหนู The Lost Guardian: Akin Version',
  111: 'โฮล์ม สมาพันธ์คนอัจฉริยะ', 112: 'โฮล์ม สมาพันธ์คนอัจฉริยะ',
  351: 'เชียร ภาคีทัณฑ์อาถรรพ์', 619: 'เชียร ภาคีทัณฑ์อาถรรพ์', 1175: 'เชียร ภาคีทัณฑ์อาถรรพ์', // "[comico] 4 / 5"
};
// Volume fixes (product id -> volume, null = no number).
const VOLUME_FIX = {
  172: 1, 173: 2, 174: 3, 175: 4,
  15: 1, 16: 2,
  157: 1, 158: 2, 159: 3, // "Black Blood -Black Tohfu's special-" is "Black Blood Short Stories 1" in its text
  212: 1, 213: 2,
  351: 4, 619: 5, 1175: 5, // "เชียร ภาคีทัณฑ์อาถรรพ์ [comico] 4 / 5"
  // "การิน ปริศนาคดีอาถรรพ์ คดีที่ 16 (Novel Edition)": the novel of comic case 16, not novel volume 16
  // (the novel line ends at คดีที่ 11 จบภาค).
  1176: null,
};
// Edition fixes (product id -> [edition_type, note]).
const EDITION_FIX = {
  // Two products for เชียร [comico] 5: 1175 (ISBN ...1168, "เล่มจบภาค comico") and 619 (ISBN ...1342, sold with a jacket).
  619: ['other', 'พิมพ์ภายหลัง (ISBN 9786164321342), แถมปก Jacket'],
  622: ['regular', 'ภาคพิเศษ'],
  1176: ['regular', 'Novel Edition ของคดีที่ 16'],
};
// Type fixes (product id -> series type).
const TYPE_FIX = {
  107: 'novel', 109: 'novel', 110: 'novel', // F.I.C.X สาปศพนางฟ้า, under "หนังสืออื่นๆ": the text is a novel blurb
  111: 'manga', 112: 'manga', // โฮล์ม สมาพันธ์ คนอัจฉริยะ: "การ์ตูนโฮล์ม สมาพันธ์ คนอัจฉริยะ" in its text
};
// Barcodes that are wrong on the shop (product id -> reason); the ISBN is left null.
const ISBN_FIX = {
  1164: "same barcode as ลำดับที่ 2 (product 1027, 2021); the shop ISBNs run 657 -> ...1427 (2020), 1027 -> ...1502 (2021), 1170 -> ...1694 (2023), so it belongs to 1027",
};
// Not catalogued: how-to books on writing (non-fiction).
const SKIP_IDS = { 1169: 'non-fiction (writing guide)', 1161: 'non-fiction (writing guide)' };
// Romanised names used on goods -> the Thai series stem they belong to.
// Character goods name the hero, not the book: each name goes to the franchise's main series (a guess, warned).
const GOODS_ALIASES = [
  [/garin|การิน/i, 'การิน ปริศนาคดีอาถรรพ์', 'manga'],
  [/wongkot|วงกต/i, 'วงกต เรื่องเฮี้ยนหลังห้อง', 'manga'],
  [/paam|ภาม/i, 'ภาม คนรับจ้างตาย', 'novel'],
  [/watson|holmes|วัตสัน|โฮล์ม/i, 'วัตสัน & โฮล์ม ถอดรหัสยีนส์ฆาตกรรม', 'novel'],
  [/shi-?en|chian|เชียร/i, 'เชียร ภาคีทัณฑ์อาถรรพ์', 'manga'],
];

// Book titles without the shop's product-type prefix ("หนังสือนิยาย", "หนังสือการ์ตูน", ...).
const bookTitle = (name) => String(name).replace(/^\s*(?:ชุด)?หนังสือ(?:(?:นิยาย|การ์ตูน(?:ความรู้)?|ไลท์โนเวล|ไลต์โนเวล)\s*|\s+)/, '').trim() || String(name).trim();

function chainOf(categories, catId) {
  const chain = [];
  let c = categories.get(catId);
  let guard = 0;
  while (c && guard++ < 10) {
    chain.unshift(c.id);
    c = c.parent != null ? categories.get(c.parent) : null;
  }
  return chain;
}

// ---------- title parsing ----------

const PREFIX_RE = /^(?:\s*(?:\[[^\]]*\]|\((?:pre-?order|พรีออเดอร์)[^)]*\)|หนังสือนิยาย|หนังสือการ์ตูนความรู้|หนังสือการ์ตูนรวมเรื่องสั้น|การ์ตูนความรู้|หนังสือการ์ตูน|หนังสือรวมภาพ|หนังสือ|นิยาย|การ์ตูน|ไลท์โนเวล|light ?novel|เรื่อง)\s*)+/i;
const EDITION_RULES = [
  ['boxset', /box\s?set|บ็อกซ์เซ็ต|บ็อกเซ็ต|ครบเซ็ต|ครบชุด/i],
  ['limited', /limited|ลิมิเต็ด/i],
  // Not "Comic Special", "บทพิเศษ" or "ภาคพิเศษ": those are titles of a chapter / arc, not an edition.
  ['special', /special edition|special black|ฉบับพิเศษ|premium edition|collector'?s?\s*edition/i],
];
// Re-Cover / Remaster / Re-Print: a later printing. It is the regular book when the shop lists no other
// printing of that volume, else edition "other" (decided after the series is built).
const REPRINT_RE = /(?:พิมพ์(?:ครั้งที่)?\s*\d+|รีปริ(?:น|้น)ท์|re-?print|re-?cover|remaster|รีคัฟเวอร์|ปกใหม่|ฉบับปรับปรุง|ฉบับแก้ไข)/gi;
// Garin comics split one case into parts: "คดีที่ 5 บทแรก / บทกลาง / บทจบ" share volume 5, the part is the note.
const PARTS = ['บทสูญ', 'บทแรก', 'บทกลาง', 'บทจบ', 'บทพิเศษ'];
const PART_RE = new RegExp(PARTS.join('|'));

function parseTitle(name) {
  let t = clean(name) ?? '';
  t = t.replace(PREFIX_RE, '');
  const notes = [];
  let edition = 'regular';
  for (const [type, re] of EDITION_RULES) {
    const m = t.match(re);
    if (m) {
      if (edition === 'regular') edition = type;
      notes.push(m[0].trim());
    }
  }
  const range = arabic(t).match(RANGE_RE);
  if (range) edition = 'boxset';
  const reprint = [...t.matchAll(REPRINT_RE)].map((m) => m[0].trim());
  notes.push(...reprint);
  const editionTag = t.match(/\((novel|comic|manga|complete)\s*edition\)/i);
  if (editionTag) notes.push(editionTag[0].replace(/[()]/g, ''));
  const part = t.match(PART_RE);
  if (part) notes.unshift(part[0]);
  if (/ขาวดำ/.test(t)) notes.push('ฉบับขาวดำ');
  if (/4 ?สีทั้งเล่ม|ฉบับสี/.test(t)) notes.push('ฉบับ 4 สีทั้งเล่ม');

  const vol = range ? null : findVolume(t);
  let stem = vol ? t.slice(0, vol.index) : t;
  if (range) stem = arabic(t).slice(0, range.index);
  stem = stem
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:[^()]*?(?:edition|พิมพ์|ปก|set|เซ็ต|จบ|ขาวดำ|re-?cover|re-?print)[^()]*)\)/gi, ' ')
    .replace(REPRINT_RE, ' ')
    .replace(/ครบเซ็ต|ครบชุด|เล่มเดียวจบ|เล่มจบ|limited edition|special edition|ฉบับ(?=\s|$)|•/gi, ' ')
    .replace(/(?:^|\s)(?:เล่ม|vol\.?|ตอน)(?=\s|$)/gi, ' ')
    .replace(/\(\s*\)/g, ' ')
    .replace(/[\s\-–:|/#+,(]+$/g, '')
    .replace(/^[\s\-–:|/#+,)]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  let volume = vol ? vol.volume : null;
  if (volume == null && !range && /เล่มเดียวจบ/.test(t)) volume = 1;
  return { stem, volume, edition, notes: [...new Set(notes)], isRange: Boolean(range), marker: vol?.marker ?? null, reprint: reprint.length > 0, part: part?.[0] ?? null };
}

const MERCH_TYPES = [
  ['keychain', /พวงกุญแจ|keychain/i], // before acrylic: "พวงกุญแจอะคริลิก" is a keychain, not a stand
  ['acrylic_stand', /อะคริลิค|อะคริลิก|acrylic|standee|สแตนดี/i],
  ['poster', /โปสเตอร์|poster/i],
  ['postcard', /โปสการ์ด|โปสต์การ์ด|postcard/i],
  ['bookmark', /ที่คั่น|bookmark/i],
  ['tapestry', /ผ้าแขวน|tapestry/i],
  ['figure', /ฟิกเกอร์|figure/i],
  ['art_print', /canvas|แคนวาส|ภาพพิมพ์/i],
  ['collectible', /เข็มกลัด|badge|การ์ด|card|cheki|polaroid/i],
  ['character_goods', /เสื้อ|t-?shirt|กระเป๋า|bag|ปลอกหมอน|แก้ว|mug|แท่งไฟ|coolba|เครื่องเขียน|ดินสอ|pencil|ปากกา|สมุด|notebook/i],
];

// ---------- main ----------

async function main() {
  const started = Date.now();
  console.log(`Mode: ${kit.OFFLINE ? 'offline (cache only)' : 'online (cache first)'}${kit.MAX !== Infinity ? `, max ${kit.MAX}` : ''}`);
  kit.status({ doing: 'Reading category sitemaps', series: null, done: 0, total: 0 }, true);

  const { categories, products } = await discover(kit, SOURCE, { wantRoot: (slug, id) => id !== 98 });
  // Books first, then goods; set bundles are not read at all (their volumes are listed one by one).
  const rank = (p) => {
    const roots = [...p.categories].map((c) => chainOf(categories, c)[0]);
    return roots.includes(BOOK_ROOT) ? 0 : roots.includes(PREMIUM_ROOT) ? 1 : 2;
  };
  const all = [...products.values()];
  const setOnly = all.filter((p) => [...p.categories].every((c) => chainOf(categories, c)[0] === SET_ROOT));
  const list = all.filter((p) => !setOnly.includes(p)).sort((a, b) => rank(a) - rank(b));
  console.log(`Sitemaps: ${categories.size} categories, ${all.length} products (${setOnly.length} set bundles not read)`);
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
    kit.status({ series: p.category?.name ?? p.name, done, total });
  }
  kit.status({ doing: 'Building series', done, total }, true);

  const skipped = { 'set bundle (volumes listed one by one)': setOnly.length };
  const skip = (reason) => (skipped[reason] = (skipped[reason] ?? 0) + 1);
  const series = new SeriesSet(KEY);
  const goods = [];

  for (const p of parsed) {
    const catId = p.category?.id ?? p.sitemapCats[0];
    const chain = chainOf(categories, catId);
    const root = chain[0];
    if (p.publisher && !/พูนิก้า|punica/i.test(p.publisher)) {
      skip(`other publisher (${p.publisher})`);
      warn(`punica:${p.id} ${p.name}: publisher field says "${p.publisher}"; skipped`);
      continue;
    }
    if (root === PREMIUM_ROOT) {
      goods.push(p);
      continue;
    }
    if (root !== BOOK_ROOT) {
      skip(`not a book (category ${p.category?.path ?? catId})`);
      continue;
    }
    if (SKIP_IDS[p.id]) {
      skip(SKIP_IDS[p.id]);
      continue;
    }
    const branch = chain[1];
    let type = BRANCH_TYPE[branch] ?? 'other';
    if (BRANCH_TYPE[branch] == null) warn(`punica:${p.id} ${p.name}: unknown book branch ${p.category?.path}; type "other"`);
    if (/artbook|art ?book|illustration book|fanbook|fan book|หนังสือรวมภาพ/i.test(p.name)) type = 'artbook';
    // The shop's novels are "หนังสือนิยาย"; a title that calls itself ไลท์โนเวล is a light novel.
    if (type === 'novel' && /^\s*(?:ไลท์โนเวล|light ?novel)/i.test(p.name)) type = 'light_novel';
    if (TYPE_FIX[p.id]) type = TYPE_FIX[p.id];

    const t = parseTitle(p.name);
    if (EDITION_FIX[p.id]) {
      t.edition = EDITION_FIX[p.id][0];
      t.notes = [EDITION_FIX[p.id][1], ...t.notes.filter((n) => !/novel edition/i.test(n))];
    }
    const leafName = chain.length >= 3 ? categories.get(chain.at(-1)) && p.category?.name : null;
    let stem = SERIES_FIX[p.id] ?? t.stem;
    // When the cut title starts with the series category's own name, use the category's spelling.
    if (leafName && normKey(stem) === normKey(leafName)) stem = leafName;
    if (!stem) {
      stem = leafName || p.name;
      warn(`punica:${p.id}: series title could not be cut from "${p.name}"; used "${stem}"`);
    }
    let volume = VOLUME_FIX[p.id] !== undefined ? VOLUME_FIX[p.id] : t.isRange ? null : t.volume;
    let edition = t.edition;
    // Blacx magazine: "เล่ม 39-40" is one double issue, not a set.
    if (branch === 7 && t.isRange) {
      const r = arabic(p.name).match(RANGE_RE);
      volume = Number(r[1]);
      edition = 'regular';
      t.notes.push(`ฉบับรวมเล่ม ${r[1]}-${r[2]}`);
    }

    const text = `${p.shortDescription ?? ''}\n${p.description ?? ''}`;
    const credits = creditsFrom(text);
    if (p.author && !credits.authors.length) credits.authors.push(p.author);
    let isbn = isbn13(p.barcode);
    if (p.id in ISBN_FIX) {
      warn(`punica:${p.id} ${p.name}: barcode ${p.barcode} dropped (${ISBN_FIX[p.id]})`);
      isbn = null;
    }
    if (p.barcode && !isbn && !(p.id in ISBN_FIX)) warn(`punica:${p.id} ${p.name}: barcode "${p.barcode}" is not an ISBN; isbn left null`);
    // Synopsis: the long description (the volume's own blurb); else the short one before its "-----" line.
    let synopsis = cleanSynopsis(p.description, { title: p.name });
    if (!synopsis && p.shortDescription) synopsis = cleanSynopsis(p.shortDescription.split(/\n\s*[-=_]{5,}\s*\n/)[0], { title: p.name });
    const cover = await pickCover(kit, p.images, { label: `punica:${p.id} ${p.name}` });

    const book = bookRow({
      ref: `${KEY}:${p.id}${volume != null && edition !== 'boxset' ? `:${volume}` : ''}`,
      title: bookTitle(p.name),
      volume_number: edition === 'boxset' ? null : volume,
      item_type: type,
      edition_type: edition,
      edition_notes: t.notes.length ? t.notes.join(', ') : null,
      cover_url: cover.url,
      synopsis,
      price: p.priceOld && p.priceOld > (p.price ?? 0) ? p.priceOld : p.price,
      isbn,
      product_url: p.pageUrl,
      authors: credits.authors,
      illustrators: credits.illustrators,
      translators: credits.translators,
    });
    book._order = t.part ? PARTS.indexOf(t.part) + 1 : 0;
    book._reprint = t.reprint;
    book._part = t.part;
    const s = series.get(stem, type);
    s.books.push(book);
    s._category = p.category?.path ?? null;
    s._tags = [...new Set([...(s._tags ?? []), ...p.tags])];
    s.genres = genresFrom(s._tags);
    kit.status({ series: stem });
  }

  // A Re-Cover / Re-Print of a volume (and part) the shop also lists in another printing: edition "other".
  for (const s of series.list()) {
    for (const b of s.books) {
      if (!b._reprint || b.edition_type !== 'regular' || b.volume_number == null) continue;
      const twin = s.books.find((x) => x !== b && !x._reprint && x.edition_type === 'regular' && x.volume_number === b.volume_number && x._part === b._part);
      if (twin) b.edition_type = 'other';
    }
  }

  // Goods that name a Punica series -> merchandise of that series; the rest is skipped.
  const seriesList = series.list();
  const guessed = [];
  for (const p of goods) {
    if (/เกม/.test(p.category?.path ?? '')) {
      skip('game or game accessory');
      continue;
    }
    const hay = p.name;
    let target = seriesList
      .filter((s) => normKey(s.title).length >= 4 && normKey(hay).includes(normKey(s.title)))
      .sort((a, b) => b.title.length - a.title.length)[0];
    if (!target) {
      const hits = GOODS_ALIASES.filter(([re]) => re.test(hay));
      if (hits.length > 1) {
        skip('goods for several series');
        continue;
      }
      const alias = hits[0];
      if (alias) {
        target = seriesList.find((s) => normKey(s.title) === normKey(alias[1]) && s.series_type === alias[2]);
        if (target) guessed.push(`punica:${p.id} -> ${target.title}`);
      }
    }
    if (!target) {
      skip('goods not tied to one series');
      continue;
    }
    const mt = MERCH_TYPES.find(([, re]) => re.test(p.name));
    target.merchandise.push({
      ref: `${KEY}:${p.id}`,
      title: p.name,
      merch_type: mt ? mt[0] : 'other',
      description: cleanSynopsis(p.description ?? p.shortDescription, { title: p.name }),
      image_url: p.images[0] ?? null,
      price: p.priceOld && p.priceOld > (p.price ?? 0) ? p.priceOld : p.price,
      currency: 'THB',
      product_url: p.pageUrl,
    });
  }

  warn('Garin comic cases come in parts (บทแรก / บทกลาง / บทจบ): the parts share the case number as volume_number and carry the part in edition_notes');
  warn('series_type: the shop calls its prose books "หนังสือนิยาย" (illustrated Thai novels), so they are typed novel; only titles that say ไลท์โนเวล are light_novel');
  warn('publication_date not collected: the shop gives only the date the product was posted, not a release date');
  if (guessed.length) warn(`${guessed.length} goods attached to a series by the character name in their title (guess; the franchise main series): ${guessed.join("; ")}`);
  for (const s of series.list()) {
    s.source_labels = [s._category, ...(s._tags ?? [])].filter(Boolean);
  }
  const out = series.finish();
  // Same title as a novel and a comic: the novel gets "(นิยาย)".
  const byTitle = new Map();
  for (const s of out) (byTitle.get(normKey(s.title)) ?? byTitle.set(normKey(s.title), []).get(normKey(s.title))).push(s);
  for (const g of byTitle.values()) if (g.length > 1 && g.some((s) => s.series_type !== 'novel')) for (const s of g) if (s.series_type === 'novel') s.title = `${s.title} (นิยาย)`;

  const result = {
    publisher: PUBLISHER,
    key: KEY,
    source: SOURCE,
    generated_at: new Date().toISOString(),
    summary: summarize(out, { products_listed: all.length, products_read: parsed.length, skipped }),
    warnings: kit.warnings,
    series: out,
  };
  await kit.writeOutput(result);
  const sm = result.summary;
  console.log(`series ${sm.series}, books ${sm.books}, merchandise ${sm.merchandise}, covers ${sm.with_cover}, synopsis ${sm.with_synopsis}, isbn ${sm.with_isbn}, skipped ${JSON.stringify(skipped)}, warnings ${kit.warnings.length}`);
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
