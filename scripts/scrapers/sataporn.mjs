#!/usr/bin/env node
// Satapornbooks (satapornbooks.com) catalog scraper for Book Shelf.
//
// Usage:
//   node scripts/scrapers/sataporn.mjs            full crawl (cache-backed, 1 request/second)
//   node scripts/scrapers/sataporn.mjs --offline  rebuild the JSON from cache only
//   node scripts/scrapers/sataporn.mjs --max 20   limit the number of product pages (quick tests)
//
// Scope: only TRANSLATED fiction. A product is kept only when its page names a translator
// (role tag in ชื่อผู้เขียน, or a ผู้แปล / แปลโดย line) or gives an original-language title.
// Category listings are crawled as candidates only; they never decide inclusion.
//
// Output: scripts/data/sataporn.json. Raw responses cached in scripts/.cache/sataporn/.
// Built-in fetch only, no npm packages.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const KEY = 'sataporn';
const PUBLISHER = 'Satapornbooks';
const BASE = 'https://satapornbooks.com';
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(HERE, '..');
const CACHE_DIR = path.join(SCRIPTS_DIR, '.cache', KEY);
const OUT_FILE = path.join(SCRIPTS_DIR, 'data', `${KEY}.json`);
const MIN_GAP_MS = 1000;
const LOW_RES_PX = 300;

const argv = process.argv.slice(2);
const OFFLINE = argv.includes('--offline');
const MAX = argv.includes('--max') ? Number(argv[argv.indexOf('--max') + 1]) : Infinity;

// Listings are candidate sources only. The genre is taken from the listing when it is a real genre.
const TRANSLATED_CATS = [
  { slug: 'นิยายจีน-81', genre: 'Chinese Novel' },
  { slug: 'นิยายแปล-82', genre: 'Translated Novel' },
];
const OTHER_CATS = [
  { slug: 'นิยายวาย-9', genre: "Boys' Love" },
  { slug: 'นิยายรัก-27', genre: 'Romance' },
  { slug: 'นิยายแฟนตาซี-83', genre: 'Fantasy' },
];

const PUBLISHER_NAME_RE = /สถาพรบุ๊คส์|สถาพรบุ๊ค|Sataporn Books|Sataporn/gi;
const DROP_BRACKET_RE = /SET|Pre-?Order|Limited|ฉบับ|พิเศษ|NOVEL|COMIC|จบ|เล่ม|สติกเกอร์|โปสการ์ด|Box|นิยาย|การ์ตูน|ของแถม|แถม|Special|โปรโมชั่น|เฉพาะหนังสือ|แผ่นพับ/i;
const BONUS_RE = /(สติกเกอร์|โปสการ์ด|ที่คั่นหนังสือ|โปสเตอร์|พวงกุญแจ|อะคริลิค|ผ้าคลุม|แผ่นพับ|การ์ด|Wedding Passport|บุ๊คมาร์ค|ของแถม)/g;
const NON_BOOK_RE = /\b(CD|Blu-?ray|DVD|VCD|Gunpla|กันพลา|ปากกา|เครื่องเขียน|สมุด|ไดอารี่)\b/i;
const KIDS_RE = /นิทาน|หนังสือเด็ก|หนังสือภาพ/;
const GIFT_RE = /ของขวัญ|ห่อของขวัญ|ค่าจัดส่ง|ค่าส่ง|บริการ|gift wrap/i;
const EMPTY_BOX_RE = /กล่องเปล่า|empty box/i;
const MAGAZINE_RE = /นิตยสาร|magazine/i;
const MERCH_RE = /พวงกุญแจ|keychain|โปสการ์ด|postcard|โปสเตอร์|poster|อะคริลิค|แอคคริลิค|อคริลิค|acrylic|ที่คั่นหนังสือ|bookmark|ฟิกเกอร์|figure|ตุ๊กตา|ผ้าคลุม|tapestry|แผ่นรองเมาส์|badge|เข็มกลัด|แฟ้ม|clear ?file|ตุ้มหู|ถุงผ้า|กระเป๋า|ผ้าเช็ด|sticker|สติกเกอร์|การ์ด/i;
const BOOKISH_RE = /เล่ม|นิยาย|\bSET\b|Box|หนังสือ|Novel|ชุด/i;
const ROLE_PREFIX_RE = /^(เรื่อง|ภาพ|แปล|ผู้แต่ง|ผู้แปล|เขียน|วาด|ภาพประกอบ|ผู้วาด)\s+/;
const ROLE_WORDS = new Set(['เขียน', 'แปล', 'ผู้เขียน', 'ผู้แปล', 'ภาพ', 'วาด', 'ภาพประกอบ', 'ผู้วาด', 'เรื่อง']);

// Non-fiction signals (category value, description wording, imprint).
const NONFICTION_CAT_RE = /จิตวิทยา|พัฒนาตนเอง|ความรู้ทั่วไป|การงานอาชีพ|ทำอาหาร|อาหาร|ขนม|เบเกอรี่|งานฝีมือ|หัตถกรรม|ประดิษฐ์|สุขภาพ|ความงาม|ธูป|ภาษา|สารคดี|ธุรกิจ|การเงิน|ศาสนา|ท่องเที่ยว|คู่มือ|DIY|craft/i;
const NONFICTION_TEXT_RE = /cookbook|\bDIY\b|\bcraft\b|self[- ]help|เบเกอรี่|ตกแต่งเค้ก|ทำเค้ก|ธูป|หัตถกรรม|งานฝีมือ|พัฒนาตนเอง|จิตวิทยา|คู่มือ|ทำอาหาร/i;
const IMPRINT_NONFICTION_RE = /เพชรการเรือน/;
const TRANSLATION_CLAIM_RE = /แปลเรื่อง|นิยายแปล|นวนิยายแปล|แปลจาก|แปลโดย|ผู้แปล|ต้นฉบับ/;

// Non-Thai script (CJK, Hangul, kana) used as name annotations, e.g. "ควอนมีจู (권미주)".
const NON_THAI_CHARS_RE = /[ᄀ-ᇿ぀-ヿ㐀-鿿가-힯豈-﫿＀-￯]/;
const NON_THAI_CHARS_G = /[ᄀ-ᇿ぀-ヿ㐀-鿿가-힯豈-﫿＀-￯]+/g;

const warnings = [];
const warn = (msg) => { warnings.push(msg); console.error(`WARN ${msg}`); };
const skipped = {};
const skip = (reason, n = 1) => { skipped[reason] = (skipped[reason] || 0) + n; };

// ---------- fetching (throttled, cached, retried) ----------

let lastRequestAt = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cachePath(url, ext) {
  return path.join(CACHE_DIR, crypto.createHash('sha1').update(url).digest('hex') + ext);
}

async function getBytes(url, ext) {
  const file = cachePath(url, ext);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  if (OFFLINE) return null;

  let lastErr = 'unknown';
  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = MIN_GAP_MS - (Date.now() - lastRequestAt);
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: '*/*', 'Accept-Language': 'th,en;q=0.8' },
        redirect: 'follow',
      });
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 0) {
          fs.mkdirSync(CACHE_DIR, { recursive: true });
          fs.writeFileSync(file, buf);
          return buf;
        }
        lastErr = 'empty body';
      } else {
        lastErr = `HTTP ${res.status}`;
      }
    } catch (e) {
      lastErr = e.message;
    }
    if (attempt < 2) await sleep(2000 * (attempt + 1));
  }
  warn(`fetch failed after 3 attempts: ${url} (${lastErr})`);
  return null;
}

async function getText(url) {
  const b = await getBytes(url, '.html');
  return b ? b.toString('utf8') : null;
}

// ---------- text helpers ----------

// Case-sensitive keys first (Uuml vs uuml), then lowercase fallback.
const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…',
  middot: '·', bull: '•', laquo: '«', raquo: '»', copy: '©', reg: '®', trade: '™',
  times: '×', euro: '€', hearts: '♥', heartsuit: '♥',
  alpha: 'α', Alpha: 'Α', beta: 'β', theta: 'θ', Theta: 'Θ', pi: 'π', omega: 'ω', Omega: 'Ω',
  Uuml: 'Ü', uuml: 'ü', Auml: 'Ä', auml: 'ä', Ouml: 'Ö', ouml: 'ö',
  Eacute: 'É', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', Ccedil: 'Ç',
  iexcl: '¡', iquest: '¿', szlig: 'ß', aring: 'å', Aring: 'Å', oslash: 'ø', Oslash: 'Ø',
};

function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    return NAMED_ENTITIES[e] ?? NAMED_ENTITIES[e.toLowerCase()] ?? m;
  });
}

function stripTags(s) {
  return decode(s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
}

function collapse(s) {
  return s.replace(/\s+/g, ' ').trim();
}

function safeDecodeURI(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

function normKey(s) {
  return s.toLowerCase().replace(/[\s\-–_.'’"!?:,()[\]+/]/gu, '');
}

function slugify(s) {
  return s.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
}

function parsePrice(s) {
  const n = Number(String(s).replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Readable text of the product block (title, ชื่อผู้เขียน, ISBN, หมวดหมู่, รายละเอียด), stops before the related items.
function detailText(html) {
  const i = html.indexOf('<div class="box_product_inside">');
  if (i < 0) return '';
  let j = html.indexOf('<div class="box_product hovereffect', i);
  if (j < 0) j = html.length;
  const raw = html.slice(i, j)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h\d|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decode(raw).split('\n').map(collapse).filter(Boolean).join('\n');
}

// ---------- listing pages ----------

function parseGrid(html) {
  const start = html.indexOf('class="row pad_shop"');
  if (start < 0) return [];
  let end = html.indexOf('class="pad_pagination', start);
  if (end < 0) end = html.length;
  const grid = html.slice(start, end);
  const out = [];
  for (const chunk of grid.split(/<div class="box_product hovereffect/).slice(1)) {
    const href = chunk.match(/href="product_inside\/([^"]+)"/);
    if (!href) continue;
    const slug = safeDecodeURI(href[1]);
    const id = (slug.match(/-(\d+)$/) || slug.match(/^(\d+)$/) || [])[1];
    if (!id) continue;
    const h4 = chunk.match(/<h4>([\s\S]*?)<\/h4>/);
    out.push({ id, title: collapse(stripTags(h4 ? h4[1] : '')) });
  }
  return out;
}

async function crawlListing(slug) {
  const items = new Map();
  for (let page = 1; page <= 60; page++) {
    const url = `${BASE}/shop?cat=${encodeURIComponent(slug)}${page > 1 ? `&page=${page}` : ''}`;
    const html = await getText(url);
    if (!html) { warn(`listing page missing: ${url}`); break; }
    let added = 0;
    for (const it of parseGrid(html)) {
      if (!items.has(it.id)) { items.set(it.id, it); added++; }
    }
    if (!added || !/rel="next"/.test(html)) break;
  }
  return [...items.values()];
}

// ---------- product pages ----------

function parseProduct(html, id) {
  const first = (re) => { const m = html.match(re); return m ? m[1] : null; };

  const titleRaw = first(/<div class="box_product_inside">\s*<h2[^>]*>([\s\S]*?)<\/h2>/);
  const title = collapse(stripTags(titleRaw || ''));

  const authorRaw = first(/ชื่อผู้เขียน\s*:\s*<span>([\s\S]*?)<\/span>/);
  const isbnRaw = first(/ISBN\s*:\s*<span>([\s\S]*?)<\/span>/);
  const imprintRaw = first(/สำนักพิมพ์\s*:\s*<span>([\s\S]*?)<\/span>/);

  const digits = (isbnRaw ? stripTags(isbnRaw) : '').replace(/\D/g, '');
  const isbn = /^97[89]\d{10}$/.test(digits) ? digits : null;

  const imprint = imprintRaw ? collapse(stripTags(imprintRaw)).replace(/^สำนักพิมพ์\s*/, '') || null : null;

  const regularPrice = first(/ราคาเต็ม\s*([\d,.]+)\s*฿/);
  const salePrice = first(/<div class="price_inside">\s*<h3>\s*([\d,.]+)\s*฿/);
  const price = parsePrice(regularPrice ?? salePrice ?? '');

  // Synopsis: the body of the "รายละเอียด" accordion panel.
  const synRaw = first(/panel-body pad_dropdown">([\s\S]*?)<\/div>/);
  let synopsis = null;
  if (synRaw) {
    const text = decode(
      synRaw
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, ''),
    );
    const lines = text.split('\n').map((l) => collapse(l));
    const out = [];
    for (const l of lines) {
      if (l === '' && (out.length === 0 || out[out.length - 1] === '')) continue;
      out.push(l);
    }
    synopsis = out.join('\n').trim() || null;
  }

  // Product photos: the slider block only; first one is the cover candidate.
  let block = html;
  const sliderAt = html.indexOf('id="slider"');
  const priceAt = html.indexOf('class="price_product"');
  if (sliderAt >= 0 && priceAt > sliderAt) block = html.slice(sliderAt, priceAt);
  const images = [...new Set([...block.matchAll(/file\/product-inside\/([A-Za-z0-9]+)/g)].map((m) => m[1]))];

  return {
    id,
    title,
    authorField: authorRaw ? collapse(stripTags(authorRaw)) : '',
    detail: detailText(html),
    isbn,
    imprint,
    price,
    synopsis,
    images: images.map((h) => `${BASE}/file/product-inside/${h}`),
    productUrl: `${BASE}/product_inside/${id}`,
  };
}

async function loadProduct(id) {
  const html = await getText(`${BASE}/product_inside/${id}`);
  if (!html) return null;
  if (!/box_product_inside/.test(html)) {
    warn(`product page without details: ${id}`);
    return null;
  }
  return parseProduct(html, id);
}

// ---------- credits: authors, translators, illustrators ----------

// A set/boxset product may list several authors separated by spaces; a single work keeps its field as one credit.
function isSetTitle(title) {
  return /(^|[\s[(])SET([\s\])+\-]|$)|Box\s*Set|Boxset|ครบชุด|Vbox|บ็อกซ์/i.test(title);
}

function stripForeign(s) {
  return collapse(
    s.replace(/\(([^)]*)\)/g, (m, inner) => (NON_THAI_CHARS_RE.test(inner) ? ' ' : m))
      .replace(NON_THAI_CHARS_G, ' '),
  );
}

function creditList(raw, isSet) {
  let t = stripForeign(raw || '')
    .replace(/^(?:l|\||;|,|\/|&|และ)\s+/i, '')
    .replace(/\s+(?:l|\||;|,|\/|&|และ)$/i, '')
    .replace(/^[\s,;|/&:-]+|[\s,;|/&:-]+$/g, '')
    .replace(ROLE_PREFIX_RE, '')
    .trim();
  if (!t) return [];
  if (!isSet) {
    // "&" joins two people ("ยูมิน&กอหญ้า"); commas stay inside one credit.
    const parts = t.split(/\s*&\s*/).map((x) => collapse(x.replace(/\s*,\s*/g, ', '))).filter((x) => x && !ROLE_WORDS.has(x));
    return parts;
  }
  return t.split(/\s*[,/;|&]\s*|\s+และ\s+|\s+l\s+|\s+/)
    .map((x) => x.trim())
    .filter((x) => x && !ROLE_WORDS.has(x));
}

const ROLE_RE = /([^:;|]+?)\s*:\s*(ผู้เขียน|ผู้แปล|ภาพประกอบ|ผู้วาด|เขียน|แปล|ภาพ|วาด)(?![฀-๿])/g;
const ROLE_KIND = {
  ผู้เขียน: 'authors', เขียน: 'authors',
  ผู้แปล: 'translators', แปล: 'translators',
  ภาพประกอบ: 'illustrators', ผู้วาด: 'illustrators', ภาพ: 'illustrators', วาด: 'illustrators',
};

// Parses the ชื่อผู้เขียน field: "A : เขียน, B : แปล", "A : เขียน; B : แปล", "A : เขียน l B : แปล", "A เขียน B แปล".
function parseAuthorField(raw, isSet) {
  const out = { authors: [], translators: [], illustrators: [] };
  const text = collapse(raw || '');
  if (!text) return out;
  const matches = [...text.matchAll(ROLE_RE)];
  if (!matches.length) {
    const fb = text.match(/^(.+?)\s+เขียน\s+(.+?)\s+แปล$/);
    if (fb) {
      out.authors.push(...creditList(fb[1], isSet));
      out.translators.push(...creditList(fb[2], isSet));
    } else {
      out.authors.push(...creditList(text, isSet));
    }
    return out;
  }
  let last = 0;
  for (const m of matches) {
    out[ROLE_KIND[m[2]]].push(...creditList(m[1], isSet));
    last = m.index + m[0].length;
  }
  const rest = text.slice(last);
  if (rest.trim()) out.authors.push(...creditList(rest, isSet));
  return out;
}

// Description lines: "ผู้แปล : X", "แปลโดย X", "Translated by X", "ผู้เขียน : Y" (not the ชื่อผู้เขียน field).
function parseDescriptionCredits(detail, isSet) {
  const cutTail = (s) => s.split(/\s*:\s*|\s+สำนักพิมพ์/)[0];
  const grab = (re) => [...detail.matchAll(re)].map((m) => cutTail(m[1]));
  const translators = [
    ...grab(/ผู้แปล\s*:\s*([^|\n]+)/g),
    ...grab(/แปลโดย\s*:?\s*([^|\n]+)/g),
    ...grab(/Translated by\s*:?\s*([^|\n]+)/gi),
  ].flatMap((x) => creditList(x, isSet));
  const authors = grab(/(?<!ชื่อ)ผู้เขียน\s*:\s*([^|\n]+)/g).flatMap((x) => creditList(x, isSet));
  return { authors, translators };
}

const uniq = (a) => [...new Set(a.map((x) => x.trim()).filter(Boolean))];

function creditsFor(p) {
  const isSet = isSetTitle(p.title);
  const field = parseAuthorField(p.authorField, isSet);
  const desc = parseDescriptionCredits(p.detail, isSet);
  return {
    authors: uniq(field.authors.length ? field.authors : desc.authors),
    translators: uniq([...field.translators, ...desc.translators]),
    illustrators: uniq(field.illustrators),
  };
}

// Original-language title: an explicit ชื่อเดิม / ชื่อต้นฉบับ line, or a foreign-script parenthetical in the title.
function originalTitleOf(title, detail) {
  const m = detail.match(/ชื่อ(?:เดิม|ต้นฉบับ)\s*:?\s*([^\n|]+)/);
  if (m) {
    const v = collapse(m[1]);
    if (/[A-Za-z]|[぀-ヿ㐀-鿿가-힯]/.test(v)) return v;
  }
  // A Latin parenthetical alone is not evidence: Thai authors often add an English title ("แมงละเมอ (Dreams of the Mayfly)").
  for (const mm of title.matchAll(/[(\[]([^)\]]+)[)\]]/g)) {
    const v = collapse(mm[1]);
    if (NON_THAI_CHARS_RE.test(v)) return v;
  }
  return null;
}

// Keep a product only with translation evidence; otherwise name the reason it was dropped.
function classifyBook(p) {
  const catValue = (p.detail.match(/หมวดหมู่หนังสือ\s*:\s*([^\n]+)/) || p.detail.match(/หมวด\s+([^\n]+)/) || [])[1] || '';
  if (NONFICTION_CAT_RE.test(catValue) || NONFICTION_TEXT_RE.test(p.detail) || IMPRINT_NONFICTION_RE.test(p.imprint || '')) {
    return { skip: 'non_fiction' };
  }
  const credits = creditsFor(p);
  const originalTitle = originalTitleOf(p.title, p.detail);
  if (credits.translators.length || originalTitle) return { credits, originalTitle };
  if (TRANSLATION_CLAIM_RE.test(p.detail) || /แปล/.test(catValue)) return { skip: 'no_translation_evidence' };
  return { skip: 'thai_original' };
}

// ---------- image size (PNG / JPEG / WebP headers) ----------

function imageSize(b) {
  if (!b || b.length < 30) return null;
  if (b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const fourcc = b.toString('ascii', 12, 16);
    if (fourcc === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (fourcc === 'VP8L') { const bits = b.readUInt32LE(21); return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 }; }
    if (fourcc === 'VP8X') return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i < b.length - 9) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  }
  return null;
}

async function coverInfo(url, label) {
  const bytes = await getBytes(url, '.bin');
  const size = imageSize(bytes);
  if (!size) warn(`cover size unreadable: ${label} ${url}`);
  else if (size.w < LOW_RES_PX) warn(`low-resolution cover (${size.w}px wide): ${label} ${url}`);
  return size;
}

// ---------- title analysis ----------

function cleanSeriesTitle(raw) {
  let t = collapse(decode(raw));
  t = t.replace(/\[[^\]]*\]|\([^)]*\)/g, (m) => (DROP_BRACKET_RE.test(m) ? ' ' : m));
  t = t.replace(/เล่ม\s*\d[\d.,\-–\s]*(?:ถึง\s*\d+)?/g, ' ')
    .replace(/เล่ม(?:จบ|พิเศษ)?/g, ' ')
    .replace(/\bVol\.?\s*\d[\d.]*/gi, ' ')
    .replace(PUBLISHER_NAME_RE, ' ')
    .replace(/[[\]()]/g, ' ');
  const DROP_TOKEN = /^(SET|Boxset|Box|Vbox|ครบชุด|ชุด|BESTSELLER|Limited|Edition|Pre-?Order|NOVEL|COMIC|ฉบับพิเศษ|ฉบับจำกัด|Special|นิยาย|การ์ตูน|จบ|สติกเกอร์|และ|\+|-|–|\/)$/i;
  // "Work : arc subtitle" is one series; "A + B" bundles keep the first segment that still has a title.
  const head = t.split(/\s+:\s+/)[0];
  for (const seg of head.split(/\s+\+\s+/)) {
    const s = seg
      .split(/\s+/)
      .filter((tok) => tok && !DROP_TOKEN.test(tok) && !/^\d+([.\-–]\d+)?$/.test(tok))
      .join(' ')
      .replace(/^[\s\-–+:|/,]+|[\s\-–+:|/,]+$/g, '');
    if (s.length >= 2) return s;
  }
  return collapse(decode(raw));
}

function cleanBookTitle(raw) {
  return collapse(decode(raw)).replace(/\[\s*pre[\s-]*order\s*\]/gi, '').replace(/\s+/g, ' ').trim();
}

function analyzeVolume(title) {
  const range = title.match(/เล่ม\s*(\d+(?:\.\d+)?)\s*(?:-|–|ถึง)\s*(\d+(?:\.\d+)?)/);
  if (range) return { volume: null, range: [Number(range[1]), Number(range[2])] };
  const single = title.match(/เล่ม\s*(\d+(?:\.\d+)?)/) || title.match(/\bVol\.?\s*(\d+(?:\.\d+)?)\b/i);
  if (single) return { volume: Number(single[1]), range: null };
  return { volume: null, range: null };
}

function analyzeEdition(title, vol) {
  const isSet = isSetTitle(title);
  const isLimited = /Limited|ฉบับจำกัด/i.test(title);
  const isSpecial = /ฉบับพิเศษ|พิเศษ|Special/i.test(title);
  let edition = 'regular';
  if (vol.range) edition = 'boxset';
  else if (isSpecial) edition = 'special';
  else if (isLimited) edition = 'limited';
  else if (isSet) edition = 'boxset';
  const notes = [...title.matchAll(/\[([^\]]*)\]|\(([^)]*)\)/g)]
    .map((m) => collapse(m[1] ?? m[2] ?? ''))
    .filter((x) => x && DROP_BRACKET_RE.test(x) && x !== 'จบ' && x !== '(จบ)');
  const bonus = [...new Set([...title.matchAll(BONUS_RE)].map((m) => m[1]))];
  return { edition, notes: notes.length ? notes.join(' / ') : null, bonus, isSpecial, isSet };
}

function merchType(title) {
  const t = title.toLowerCase();
  if (/พวงกุญแจ|keychain/.test(t)) return 'keychain';
  if (/โปสการ์ด|postcard/.test(t)) return 'postcard';
  if (/โปสเตอร์|poster/.test(t)) return 'poster';
  if (/อะคริลิค|แอคคริลิค|อคริลิค|acrylic/.test(t)) return 'acrylic_stand';
  if (/ที่คั่นหนังสือ|bookmark/.test(t)) return 'bookmark';
  if (/ฟิกเกอร์|figure|ตุ๊กตา/.test(t)) return 'figure';
  if (/ผ้าคลุม|tapestry/.test(t)) return 'tapestry';
  if (/การ์ด|badge|เข็มกลัด/.test(t)) return 'collectible';
  if (/แฟ้ม|clear ?file|แผ่นรองเมาส์|ตุ้มหู|ถุงผ้า|กระเป๋า|ผ้าเช็ด|sticker|สติกเกอร์/.test(t)) return 'character_goods';
  return 'other';
}

function goodsSkipReason(title) {
  if (GIFT_RE.test(title)) return 'gift_shipping_or_service';
  if (EMPTY_BOX_RE.test(title)) return 'empty_box';
  if (MAGAZINE_RE.test(title)) return 'magazine';
  if (KIDS_RE.test(title)) return 'kids_book';
  if (NON_BOOK_RE.test(title)) return 'non_book_goods';
  return null;
}

const isMerchTitle = (title) => MERCH_RE.test(title) && !BOOKISH_RE.test(title);

// ---------- main ----------

async function main() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  const started = Date.now();

  // 1. Collect candidate product ids from every fiction listing. Membership in a listing is not evidence.
  const candidates = new Map(); // id -> { id, title, genres:Set }
  for (const cat of [...TRANSLATED_CATS, ...OTHER_CATS]) {
    const items = await crawlListing(cat.slug);
    console.error(`listing ${cat.slug}: ${items.length} products`);
    for (const it of items) {
      const c = candidates.get(it.id) || { id: it.id, title: it.title, genres: new Set() };
      c.genres.add(cat.genre);
      candidates.set(it.id, c);
    }
  }

  // 2. Product pages: goods filter, merch vs book, translation evidence.
  const books = [];
  const merch = [];
  const list = [...candidates.values()].slice(0, MAX);
  let n = 0;
  for (const c of list) {
    n++;
    if (n % 25 === 0) console.error(`product ${n}/${list.length}`);
    const pre = goodsSkipReason(c.title);
    if (pre) { skip(pre); continue; }

    const p = await loadProduct(c.id);
    if (!p) { skip('product_page_unavailable'); continue; }
    const reason = goodsSkipReason(p.title);
    if (reason) { skip(reason); continue; }

    const genres = [...c.genres];
    if (isMerchTitle(p.title)) {
      merch.push({ ...p, genres });
      continue;
    }
    const verdict = classifyBook(p);
    if (verdict.skip) { skip(verdict.skip); continue; }
    books.push({ ...p, genres, credits: verdict.credits, originalTitle: verdict.originalTitle });
  }

  // 3. Build books: volume, edition, cover, series title.
  const built = [];
  for (const p of books) {
    const vol = analyzeVolume(p.title);
    const ed = analyzeEdition(p.title, vol);
    const seriesTitle = cleanSeriesTitle(p.title);
    built.push({
      p, vol, ed, seriesTitle, norm: normKey(seriesTitle), skip: null,
    });
  }

  // Drop boxset re-bundles whose volumes are all listed separately with no extras.
  for (const b of built) {
    if (!b.vol.range) continue;
    const [from, to] = b.vol.range;
    const have = new Set(built.filter((o) => o !== b && o.norm === b.norm && o.vol.volume != null && !o.vol.range).map((o) => o.vol.volume));
    const needed = [];
    for (let v = from; v <= to; v++) needed.push(v);
    const plain = !/ฉบับพิเศษ|พิเศษ|สติกเกอร์|โปสการ์ด|Limited|Box|Vbox|กล่อง|ของแถม|แถม/i.test(b.p.title);
    if (plain && needed.length && needed.every((v) => have.has(v))) {
      b.skip = 'bundle_repackage_of_listed_volumes';
      skip(b.skip);
    }
  }

  // 4. Series.
  const seriesByNorm = new Map();
  const usedRefs = new Set();
  const uniqueRef = (base) => {
    let ref = base;
    let i = 2;
    while (usedRefs.has(ref)) ref = `${base}-${i++}`;
    usedRefs.add(ref);
    return ref;
  };
  const getSeries = (title, norm) => {
    if (!seriesByNorm.has(norm)) {
      seriesByNorm.set(norm, {
        ref: uniqueRef(`${KEY}:series:${slugify(title) || norm}`),
        title,
        original_title: null,
        series_type: 'novel',
        genres: new Set(),
        books: [],
        merchandise: [],
      });
    }
    return seriesByNorm.get(norm);
  };

  for (const b of built) {
    if (b.skip) continue;
    const s = getSeries(b.seriesTitle, b.norm);
    for (const g of b.p.genres) s.genres.add(g);
    if (!s.original_title && b.originalTitle) s.original_title = b.originalTitle;

    const volume = b.vol.range ? null : b.vol.volume;
    const ref = `${KEY}:${b.p.id}${volume != null ? `:${volume}` : ''}`;
    const cover = b.p.images[0] || null;
    if (cover) await coverInfo(cover, `book ${b.p.id}`);
    else warn(`no product photo: book ${b.p.id} ${b.p.title}`);
    if (cover && b.p.images.length > 1 && /SET|Box|ครบชุด|Vbox|กล่อง/i.test(b.p.title)) {
      warn(`cover may be a set/box photo, check: book ${b.p.id} ${b.p.title}`);
    }

    s.books.push({
      ref,
      title: cleanBookTitle(b.p.title),
      volume_number: volume,
      item_type: 'novel',
      edition_type: b.ed.edition,
      edition_notes: b.ed.notes,
      cover_url: cover,
      synopsis: b.p.synopsis,
      price: b.p.price,
      currency: 'THB',
      isbn: b.p.isbn,
      product_url: b.p.productUrl,
      publication_date: null,
      authors: b.p.credits.authors,
      illustrators: b.p.credits.illustrators,
      translators: b.p.credits.translators,
      bonus_items: b.ed.bonus,
    });
  }

  // Merchandise: only with a kept series of the same title. Goods of untranslated works are skipped.
  const seriesList = [...seriesByNorm.values()];
  for (const m of merch) {
    const cleaned = cleanSeriesTitle(m.title);
    const mnorm = normKey(cleaned);
    let best = null;
    for (const s of seriesList) {
      const sn = normKey(s.title);
      if (sn.length >= 4 && mnorm.includes(sn) && (!best || sn.length > normKey(best.title).length)) best = s;
    }
    if (!best) { skip('merch_without_kept_series'); continue; }
    const cover = m.images[0] || null;
    if (cover) await coverInfo(cover, `merch ${m.id}`);
    best.merchandise.push({
      ref: `${KEY}:${m.id}`,
      title: cleanBookTitle(m.title),
      merch_type: merchType(m.title),
      description: m.synopsis,
      image_url: cover,
      price: m.price,
      currency: 'THB',
      product_url: m.productUrl,
    });
  }

  // 5. Finish and write.
  const series = [...seriesByNorm.values()]
    .map((s) => ({
      ...s,
      genres: [...s.genres],
      books: s.books.sort((a, b) => (a.volume_number ?? 1e9) - (b.volume_number ?? 1e9) || a.ref.localeCompare(b.ref)),
      merchandise: s.merchandise.sort((a, b) => a.title.localeCompare(b.title)),
    }))
    .filter((s) => s.books.length || s.merchandise.length)
    .sort((a, b) => a.title.localeCompare(b.title));

  const allBooks = series.flatMap((s) => s.books);
  const allMerch = series.flatMap((s) => s.merchandise);
  const summary = {
    series: series.length,
    books: allBooks.length,
    merchandise: allMerch.length,
    with_isbn: allBooks.filter((b) => b.isbn).length,
    with_synopsis: allBooks.filter((b) => b.synopsis).length,
    skipped,
  };

  const noVol = allBooks.filter((b) => b.volume_number == null && b.edition_type !== 'boxset');
  if (noVol.length) warn(`${noVol.length} book(s) without a parsed volume number (one-shots or unparsed titles), e.g. ${noVol.slice(0, 3).map((b) => b.ref).join(', ')}`);
  const noIsbn = allBooks.length - summary.with_isbn;
  if (noIsbn) warn(`${noIsbn} book(s) have no ISBN on the product page`);
  const noTr = allBooks.filter((b) => !b.translators.length).length;
  if (noTr) warn(`${noTr} book(s) kept on original-title evidence only, with no translator named`);
  warn('covers are the first product photo of each product (largest variant, 506 px); the first photo is not always the flat front cover (boxset/set photos are flagged above), so spot-check covers');
  warn('translators come from the ชื่อผู้เขียน role tags (แปล) and the description (ผู้แปล / แปลโดย); illustrators from ภาพ/วาด tags; original_title only from an explicit ชื่อเดิม/ชื่อต้นฉบับ line or a foreign-script title parenthetical');
  warn('publication_date is not shown on the product pages, so it is null for every record');

  const out = {
    publisher: PUBLISHER,
    key: KEY,
    source: BASE,
    generated_at: new Date().toISOString(),
    summary,
    warnings,
    series,
  };
  fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.error(`wrote ${OUT_FILE}: ${summary.series} series, ${summary.books} books, ${summary.merchandise} merch in ${Math.round((Date.now() - started) / 1000)}s`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
