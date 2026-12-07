// Catalog-building helpers shared by the palo, punica, salmonbooks and tmcx scrapers:
// volume / edition parsing, cover choice, synopsis clean-up, credits, series assembly and the output file
// in the shape scripts/import/files.mjs reads.
import { normKey, slugify, clean } from './kit.mjs';

export const MIN_COVER_WIDTH = 300;

const THAI_DIGITS = { '๐': '0', '๑': '1', '๒': '2', '๓': '3', '๔': '4', '๕': '5', '๖': '6', '๗': '7', '๘': '8', '๙': '9' };
export const arabic = (s) => String(s ?? '').replace(/[๐-๙]/g, (d) => THAI_DIGITS[d]);

/** A set of volumes in one product: "เล่ม 1-3", "1-3 จบ", "Vol.1-2". */
export const RANGE_RE = /(?:เล่มที่|เล่ม|vol\.?|volume|boxset|box set)\s*(\d+)\s*[-–~]\s*(\d+)/i;
// Volume markers, most specific first. The number may be glued to the word ("เล่ม2ขาวดำ").
const VOLUME_RES = [
  /(?:เล่มที่|เล่ม)\s*(\d+(?:\.\d+)?)(?!\s*[-–~]\s*\d)/i,
  /\bvol(?:ume)?\.?\s*(\d+(?:\.\d+)?)(?!\s*[-–~]\s*\d)/i,
  /(?:คดีที่|ลำดับที่|ตอนที่|issue|ภาคที่|บทที่|ภารกิจที่|ปริศนาที่|วิถีที่|สัญญาฉบับที่)\s*(\d+(?:\.\d+)?)/i,
  /#\s*(\d+)\b/,
  // "สารานุกรมสีดำ 10 : เรื่องเร้นลับ", "Illustration Book 4 : Eclipse": a bare number before a colon
  /\s(\d{1,3})\s*[:：]\s/,
];

/** { volume, index, length } of the first volume marker in a title, or null. */
export function findVolume(title) {
  const t = arabic(title);
  for (const re of VOLUME_RES) {
    const m = t.match(re);
    if (m) return { volume: Number(m[1]), index: m.index, length: m[0].length, marker: m[0] };
  }
  return null;
}

/** Portrait images only (height >= 1.25 x width): squares and landscapes are promo mock-ups. */
export function isFlatCoverShape(size) {
  return Boolean(size && size.height >= size.width * 1.25 && size.height <= size.width * 1.9);
}

/**
 * First image that looks like a flat front cover: portrait shape, at least 300 px wide, and no
 * "mockup / 3D / promo" hint in the file name. Returns { url, size, reason } (url null when none fits).
 */
export async function pickCover(kit, images, { label, shapeOk = null }) {
  const tried = [];
  for (const url of images) {
    if (/mock-?up|3d|_3d|promo|banner|set[-_]?all|preview|sample/i.test(url.split('/').pop())) {
      tried.push(`${url.split('/').pop()}: name looks like a mock-up/promo`);
      continue;
    }
    const size = await kit.imageInfo(url);
    if (!size) {
      tried.push(`${url.split('/').pop()}: size unknown`);
      continue;
    }
    if (!(shapeOk ? shapeOk(size, url) : isFlatCoverShape(size))) {
      tried.push(`${url.split('/').pop()}: ${size.width}x${size.height} not a flat-cover shape`);
      continue;
    }
    if (size.width < MIN_COVER_WIDTH) {
      tried.push(`${url.split('/').pop()}: only ${size.width}px wide`);
      continue;
    }
    return { url, size, reason: null };
  }
  const reason = images.length ? tried.join('; ') : 'no image';
  kit.warn(`${label}: no flat front cover >= ${MIN_COVER_WIDTH}px (${reason}); cover_url left null`);
  return { url: null, size: null, reason };
}

// Lines that are shop text, not the story.
const SHOP_LINE_RE =
  /ราคา\s*[\d,]+|[\d,]+\s*บาท|ความหนา|จำนวน\s*\d+\s*หน้า|^\s*\d+\s*หน้า|ขนาด\s*(?:หนังสือ|รูปเล่ม)|ค่าส่ง|ค่าจัดส่ง|จัดส่ง|โอนเงิน|ชำระเงิน|สั่งซื้อ|พรีออเดอร์|pre-?order|ช่องทางการซื้อ|e-?book\s*:|สินค้าฝากขาย|ฝากขาย|ของแถม|แถมฟรี|โปรโมชั่น|ส่วนลด|isbn|บาร์โค้ด|barcode|line\s*@|facebook|inbox|ติดตามข่าวสาร|ทักแชท|ประกาศสินค้า|ลิงค์|ลิงก์|https?:\/\/|www\.|ลิขสิทธิ์|ขอประกาศ|ดำเนินคดี|^\s*[-=_*~.•·]{1,}\s*$|^\s*[-=_*~]{5,}/i;
// A line that opens the story part of a description ("เรื่องย่อ", "เรื่องย่อ :", "Synopsis").
const SYNOPSIS_HEAD_RE = /^\s*(?:เรื่องย่อ|เนื้อเรื่องย่อ|เนื้อเรื่อง|synopsis|story)\s*[:：]?\s*(.*)$/i;

/**
 * Story text from a shop description. When the description has a "เรื่องย่อ" heading, only what follows
 * it is kept. Shop lines (price, pages, shipping, pre-order, e-book / read links, copyright notices,
 * separators), credit lines and a line that only repeats the title are dropped. Null when under 40
 * characters (a title or a one-line notice, not a synopsis).
 */
export function cleanSynopsis(text, { title = '', dropLine = null } = {}) {
  if (!text) return null;
  let lines = String(text).split('\n');
  const head = lines.findIndex((l) => SYNOPSIS_HEAD_RE.test(l) && l.trim().length < 200);
  if (head >= 0) {
    const rest = lines.slice(head + 1);
    const inline = lines[head].match(SYNOPSIS_HEAD_RE)[1];
    lines = inline ? [inline, ...rest] : rest;
  }
  const tk = normKey(title);
  lines = lines
    .map((l) => l.trim())
    .filter((l) => !SHOP_LINE_RE.test(l))
    .filter((l) => !isCreditLine(l))
    .filter((l) => !(l && tk && (normKey(l) === tk || (normKey(l).length >= 6 && tk.includes(normKey(l))))))
    .filter((l) => !(dropLine && dropLine(l)));
  const out = lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (out.length < 40) return null;
  if (normKey(out) === tk) return null;
  return out;
}

// Credit labels. With a colon the label may be any of these; without one ("เขียน Mr.American",
// "ภาพ Yakimi27") only on a short line, so a sentence is never read as a name.
const CREDIT_LABELS = {
  authors: /^(?:ผู้แต่ง|ผู้เขียน|นักเขียน|เขียนโดย|เขียน|เรื่องโดย|เรื่อง|นามปากกา|ผลงานของ|ผลงานโดย|บทโดย|author|written by|writer|story by|story)(?=[\s:：]|$)\s*[:：]?\s*/i,
  illustrators: /^(?:ภาพ\s*\/\s*สี|ภาพปก\s*\/\s*comic|ภาพปกพิเศษ|ภาพประกอบโดย|ภาพประกอบ|ภาพปก(?:โดย)?|ภาพสีปก|งานภาพโดย|ภาพโดย|ภาพ|วาดภาพโดย|วาดโดย|นักวาด|illustrat(?:or|ion|ed by)|illust|artist|art by|cover)(?=[\s:：]|$)\s*[:：]?\s*/i,
  translators: /^(?:ผู้แปล|แปลโดย|translator|translated by)(?=[\s:：]|$)\s*[:：]?\s*/i,
};
// "เรื่อง / ภาพ Sinzire", "เรื่องและภาพโดย X", "story & art X": one person credited as writer and artist.
const BOTH_LABEL = /^(?:เรื่อง\s*(?:\/|และ|&|-)\s*ภาพ(?:โดย)?|เขียนและวาด(?:โดย)?|story\s*(?:&|and|\/)\s*art(?:\s*by)?)(?=[\s:：]|$)\s*[:：]?\s*/i;
// Values that are counts ("8 หน้า", "6 ภาพ จาก ..."), quoted titles or sentence starts, not names.
const NOT_A_NAME = /^(?:\d+\s*(?:ภาพ|หน้า|แผ่น|pages?|สี)|["“”'‘’«]|ย่อ|ราว)/i;
function creditOf(line) {
  const l = line.trim();
  if (!l || l.length > 60) return null;
  const hasColon = /^[^:：]{1,25}[:：]/.test(l);
  if (!hasColon && l.length > 40) return null;
  if (BOTH_LABEL.test(l)) {
    const name = clean(l.replace(BOTH_LABEL, '').replace(/^[:：\-\s/]+/, ''));
    if (!name || name.length > 50 || NOT_A_NAME.test(name)) return null;
    return { field: 'both', name };
  }
  for (const [field, re] of Object.entries(CREDIT_LABELS)) {
    if (!re.test(l)) continue;
    if (!hasColon && /^(?:เรื่อง|ภาพ|story)$/i.test(l.match(re)[0].trim()) && l.split(/\s+/).length > 4) return null;
    const name = clean(l.replace(re, '').replace(/^[:：\-\s]+/, '').replace(/^[\u0e3a\u0e47-\u0e4e]+/, ''));
    if (!name || name.length > 50 || NOT_A_NAME.test(name)) return null;
    return { field, name };
  }
  return null;
}
const isCreditLine = (l) => creditOf(l) != null;

/** Credits from "label : name" (or short "label name") lines of a description. */
export function creditsFrom(text) {
  const out = { authors: [], illustrators: [], translators: [] };
  if (!text) return out;
  const add = (field, name) => {
    // "Mr. American , StarlessNight", "Mr. American X Seberjung": several people on one line.
    for (let n of name.split(/\s*[,、]\s*|\s+(?:x|และ|&|\/)\s+/i)) {
      n = clean(n.replace(/^Mr\.(?=\S)/, 'Mr. '));
      // A part that still holds a label ("Design : Dantehill", "/ ภาพประกอบ : Blue Cat") is not a name.
      if (n && !NOT_A_NAME.test(n) && !/[:：]|^\//.test(n) && !out[field].includes(n)) out[field].push(n);
    }
  };
  for (const raw of String(text).split('\n')) {
    const c = creditOf(raw);
    if (!c) continue;
    if (c.field === 'both') {
      add('authors', c.name);
      add('illustrators', c.name);
    } else add(c.field, c.name);
  }
  return out;
}

// Source genre labels -> genre names the catalog already uses. Exact (lower-case) matches only; every
// other label stays in the series' source_labels for stage 3 and is never sent as a genre (a genre the
// importer does not know becomes a new site-wide shelf).
const GENRE_MAP = new Map(
  Object.entries({
    Horror: ['สยองขวัญ', 'horror', 'ผี', 'เรื่องผี', 'นิยายผี', 'ghost', 'สยอง', 'หลอน', 'kaidan'],
    Mystery: ['สืบสวน', 'นักสืบ', 'mystery', 'detective', 'สืบสวนสอบสวน', 'ไขคดี'],
    Thriller: ['thriller', 'ระทึกขวัญ'],
    Comedy: ['ตลก', 'comedy', 'humour', 'humor', 'ตลกเฮฮา'],
    'Romantic Comedy': ['เลิฟคอมเมดี้', 'เลิฟคอเมดี้', 'love comedy', 'rom-com', 'romcom', 'romantic comedy'],
    Romance: ['โรแมนติก', 'โรแมนติค', 'romance', 'love', 'ความรัก'],
    Drama: ['ดราม่า', 'drama'],
    Fantasy: ['แฟนตาซี', 'fantasy'],
    Action: ['แอ็คชั่น', 'แอคชั่น', 'action', 'ต่อสู้'],
    Adventure: ['ผจญภัย', 'adventure'],
    'Science Fiction': ['ไซไฟ', 'sci-fi', 'science fiction'],
    "Boys' Love": ['ยาโอย', 'วาย', 'bl', 'boys love', "boys' love", 'yaoi'],
    Yuri: ['ยูริ', 'yuri', 'girls love', "girls' love", 'หญิงรักหญิง'],
    School: ['โรงเรียน', 'school', 'school life', 'ชีวิตในโรงเรียน'],
    Isekai: ['ต่างโลก', 'isekai'],
    Idol: ['ไอดอล', 'idol'],
    Psychological: ['จิตวิทยา', 'psychological'],
    Supernatural: ['เหนือธรรมชาติ', 'supernatural', 'ไสยศาสตร์'],
    'Slice of Life': ['slice of life', 'ชีวิตประจำวัน'],
    Historical: ['ประวัติศาสตร์', 'historical'],
  }).flatMap(([genre, labels]) => labels.map((l) => [l.toLowerCase(), genre])),
);
/** Canonical genres for a list of source labels (order kept, no duplicates). */
export function genresFrom(labels) {
  const out = [];
  for (const l of labels ?? []) {
    const g = GENRE_MAP.get(String(l).trim().toLowerCase());
    if (g && !out.includes(g)) out.push(g);
  }
  return out;
}

/** Empty book row in the files.mjs shape. */
export function bookRow(fields) {
  return {
    ref: null,
    title: null,
    volume_number: null,
    item_type: 'manga',
    edition_type: 'regular',
    edition_notes: null,
    cover_url: null,
    synopsis: null,
    price: null,
    currency: 'THB',
    isbn: null,
    product_url: null,
    publication_date: null,
    authors: [],
    illustrators: [],
    translators: [],
    bonus_items: [],
    ...fields,
  };
}

/** Series registry: same type + same normalised title = one series. */
export class SeriesSet {
  constructor(key) {
    this.key = key;
    this.map = new Map();
  }
  get(title, type, extra = {}) {
    const k = `${type}|${normKey(title)}`;
    if (!this.map.has(k)) {
      this.map.set(k, { ref: '', title, original_title: null, series_type: type, genres: [], books: [], merchandise: [], ...extra });
    }
    return this.map.get(k);
  }
  list() {
    return [...this.map.values()];
  }
  /** Sets refs (<key>:series:<slug>), sorts books by volume and series by ref. */
  finish() {
    const list = this.list().filter((s) => s.books.length || s.merchandise.length);
    const used = new Set();
    for (const s of list) {
      const slug = slugify(s.title) || 'untitled';
      let ref = `${this.key}:series:${slug}`;
      if (used.has(ref)) ref = `${this.key}:series:${slug}-${s.series_type}`;
      let n = 2;
      while (used.has(ref)) ref = `${this.key}:series:${slug}-${n++}`;
      used.add(ref);
      s.ref = ref;
      s.books.sort(
        (a, b) =>
          (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) ||
          (a.edition_type === 'regular' ? 0 : 1) - (b.edition_type === 'regular' ? 0 : 1) ||
          (a._order ?? 0) - (b._order ?? 0) ||
          a.ref.localeCompare(b.ref, undefined, { numeric: true }),
      );
      s.merchandise.sort((a, b) => a.ref.localeCompare(b.ref, undefined, { numeric: true }));
      for (const k of Object.keys(s)) if (k.startsWith('_')) delete s[k];
      for (const b of s.books) for (const k of Object.keys(b)) if (k.startsWith('_')) delete b[k];
    }
    return list.sort((a, b) => a.ref.localeCompare(b.ref));
  }
}

/** Summary counts for the output file. */
export function summarize(series, extra = {}) {
  const books = series.flatMap((s) => s.books);
  return {
    series: series.length,
    books: books.length,
    merchandise: series.reduce((n, s) => n + s.merchandise.length, 0),
    with_cover: books.filter((b) => b.cover_url).length,
    with_synopsis: books.filter((b) => b.synopsis).length,
    with_isbn: books.filter((b) => b.isbn).length,
    with_price: books.filter((b) => b.price != null).length,
    with_date: books.filter((b) => b.publication_date).length,
    with_authors: books.filter((b) => b.authors.length).length,
    series_with_genres: series.filter((s) => s.genres.length).length,
    ...extra,
  };
}
