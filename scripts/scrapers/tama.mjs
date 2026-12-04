#!/usr/bin/env node
// TAMA STUDIO scraper: reads https://www.tamastudioshop.com (LnwX / Nuxt shop) and
// writes scripts/data/tama.json in the Book Shelf publisher catalog format.
//
// Usage:
//   node scripts/scrapers/tama.mjs              full crawl (cached, 1 request/second)
//   node scripts/scrapers/tama.mjs --offline    rebuild the JSON from .cache/tama only
//   node scripts/scrapers/tama.mjs --max 5      limit to the first 5 product pages (quick test)

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const KEY = 'tama';
const PUBLISHER = 'TAMA STUDIO';
const SHOP = 'https://www.tamastudioshop.com';
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const MIN_GAP_MS = 1000;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS_DIR = path.resolve(HERE, '..');
const DATA_DIR = path.join(SCRIPTS_DIR, 'data');
const CACHE_DIR = path.join(SCRIPTS_DIR, '.cache', KEY);
const OUT_FILE = path.join(DATA_DIR, `${KEY}.json`);

const args = process.argv.slice(2);
const OFFLINE = args.includes('--offline');
const maxIdx = args.indexOf('--max');
const MAX = maxIdx >= 0 ? Number(args[maxIdx + 1]) : Infinity;

const started = Date.now();
const warnings = [];
const warn = (msg) => {
  if (!warnings.includes(msg)) warnings.push(msg);
  console.warn('WARN', msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- HTTP + cache
let lastRequestAt = 0;
async function throttle() {
  const wait = lastRequestAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

function cacheFile(url, kind) {
  const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 20);
  return path.join(CACHE_DIR, hash + (kind === 'bin' ? '.bin' : '.txt'));
}

// Returns the body (string, or Buffer for kind 'bin') or null when unavailable.
async function getCached(url, kind = 'text') {
  const file = cacheFile(url, kind);
  if (fs.existsSync(file)) {
    return kind === 'bin' ? fs.readFileSync(file) : fs.readFileSync(file, 'utf8');
  }
  if (OFFLINE) {
    warn(`offline: not in cache, skipped ${url}`);
    return null;
  }
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  for (let attempt = 0; attempt <= 2; attempt++) {
    try {
      await throttle();
      const res = await fetch(url, {
        headers: { 'user-agent': UA, accept: kind === 'bin' ? 'image/*' : 'text/html,application/xml,*/*' },
        redirect: 'follow',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(file, kind === 'bin' ? buf : buf.toString('utf8'));
      return kind === 'bin' ? buf : buf.toString('utf8');
    } catch (e) {
      if (attempt < 2) await sleep(2000 * (attempt + 1));
      else {
        warn(`fetch failed after 3 tries: ${url} (${e.message})`);
        return null;
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------- text helpers
const NAMED_ENTITIES = { nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', ndash: '-', mdash: '-', lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"', hellip: '...' };
function decodeEntities(s) {
  if (s == null) return s;
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    const v = NAMED_ENTITIES[e.toLowerCase()];
    return v !== undefined ? v : m;
  });
}

// HTML -> plain text, keeping paragraph/line breaks as \n.
function htmlToText(html) {
  if (!html) return null;
  let s = String(html)
    .replace(/\r/g, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s)
    .replace(/[ ​]/g, ' ')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s || null;
}

const clean = (s) => (s == null ? null : decodeEntities(String(s)).replace(/\s+/g, ' ').trim() || null);

// ---------------------------------------------------------------- Nuxt devalue payload
// The product page embeds <script id="__NUXT_DATA__"> holding a devalue-flattened array:
// every object/array entry refers to other entries by index; primitives are stored inline.
const NUXT_WRAPPERS = new Set(['Reactive', 'ShallowReactive', 'Ref', 'ShallowRef', 'Readonly']);
function parseNuxtData(html) {
  const m = html.match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  const arr = JSON.parse(m[1]);
  const memo = new Map();
  const rev = (i) => {
    if (typeof i !== 'number') return i;
    if (memo.has(i)) return memo.get(i);
    const v = arr[i];
    let out;
    if (Array.isArray(v)) {
      if (typeof v[0] === 'string' && (NUXT_WRAPPERS.has(v[0]) || v[0] === 'Set' || v[0] === 'Date')) {
        if (v[0] === 'Set') {
          out = new Set();
          memo.set(i, out);
          v.slice(1).forEach((x) => out.add(rev(x)));
        } else if (v[0] === 'Date') {
          out = new Date(v[1]);
        } else {
          out = rev(v[1]);
        }
      } else {
        out = [];
        memo.set(i, out);
        v.forEach((x) => out.push(rev(x)));
      }
    } else if (v && typeof v === 'object') {
      out = {};
      memo.set(i, out);
      for (const k of Object.keys(v)) out[k] = rev(v[k]);
    } else {
      out = v;
    }
    memo.set(i, out);
    return out;
  };
  return rev(0);
}

// The store entry for the page's own product (keyed by uuid), plus its data.
function productFromPage(html, uuid) {
  const root = parseNuxtData(html);
  const map = root && root.pinia && root.pinia.products && root.pinia.products.products;
  if (!map || typeof map !== 'object') return null;
  return map[uuid] || Object.values(map)[0] || null;
}

// ---------------------------------------------------------------- sitemap
async function collectProductUrls() {
  const queue = [`${SHOP}/sitemap.xml`];
  const seen = new Set();
  const products = new Map(); // uuid -> url
  while (queue.length) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    seen.add(url);
    const xml = await getCached(url);
    if (!xml) continue;
    for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const loc = decodeEntities(m[1].trim());
      if (/\/product\//.test(loc)) {
        const uuid = loc.split('/').pop();
        if (!products.has(uuid)) products.set(uuid, loc);
      } else if (/\.xml$/i.test(loc)) {
        queue.push(loc);
      }
    }
  }
  return products;
}

// ---------------------------------------------------------------- image size
// Reads width/height from PNG, JPEG or WebP header bytes.
function imageSize(buf) {
  if (!buf || buf.length < 30) return null;
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
    return null;
  }
  if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') {
    const chunk = buf.slice(12, 16).toString();
    if (chunk === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
  }
  return null;
}

// ---------------------------------------------------------------- title helpers
function cleanTitle(raw) {
  let s = (clean(raw) || '').replace(/@/g, ' ');
  s = s
    .replace(/\[(?:pre-?\s*order|preorder|พรีออเดอร์|novel|comic|นิยาย|การ์ตูน)\]/gi, ' ')
    .replace(/\((?:เล่มจบ|จบ)\)/g, ' ')
    .replace(/\b(?:limited edition|limited|boxset|box set|special set|complete set|vol set|vol\.? set)\b/gi, ' ')
    .replace(/ฉบับพิเศษ|ฉบับจำกัด|บ็อกซ์เซ็ต|บ็อกซ์เซต|ลิมิเต็ด/g, ' ')
    .replace(/\bTAMA\s*STUDIO\b/gi, ' ')
    .replace(/^\s*(?:นิยาย|การ์ตูน|มังงะ|มังฮวา)\s+/g, ' ')
    .replace(/\b(?:COMIC|NOVEL|MANGA)\b/gi, ' ')
    .replace(/\s*-\s*(?:comic|novel)\b.*$/i, ' ')
    .replace(/\bเล่ม\s*\d+(?:\.\d+)?(?:\s*-\s*\d+)?\b/g, ' ')
    .replace(/\bvol\.?\s*\d+(?:\.\d+)?(?:\s*-\s*\d+)?\b/gi, ' ')
    .replace(/\s*\(?hologram\)?\s*/gi, ' ')
    .replace(/\s+\d+\s*-\s*\d+\s*$/g, ' ')
    .replace(/\s*[\[(\-–:|]\s*$/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.replace(/^[\s\-–:|/]+|[\s\-–:|/]+$/g, '').trim();
}

function volumeFromText(s) {
  if (!s) return null;
  let m = String(s).match(/(?:เล่ม|vol\.?|volume|#)\s*(\d+(?:\.\d+)?)(?!\s*-\s*\d)(?![^\s()]*\s*(?:-|–)\s*\d)/i);
  if (m) return Number(m[1]);
  m = String(s).match(/(?:เล่ม|vol\.?|volume|#)\s*(\d+(?:\.\d+)?)/i);
  if (m && !/\d\s*-\s*\d/.test(String(s).slice(m.index))) return Number(m[1]);
  return null;
}

// "Vol 1-10" style ranges -> [1, 10]
function volumeRangeFromText(s) {
  const m = String(s || '').match(/(?:เล่ม|vol\.?)[^\d\n]{0,12}?(\d+)\s*(?:-|–|ถึง|to)\s*(\d+)/i);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function editionFromText(s) {
  const t = String(s || '');
  const notes = [];
  let type = 'regular';
  const rules = [
    [/hologram|โฮโลแกรม|โฮโลแกรม/i, 'special', 'Hologram'],
    [/\bexclusive\b|เอ็กซ์คลูซีฟ/i, 'exclusive', 'Exclusive'],
    [/limited|ลิมิเต็ด|จำกัด/i, 'limited', 'Limited'],
    [/box\s?set|บ็อกซ์เซ็ต|บ็อกซ์เซต/i, 'boxset', 'Boxset'],
    [/special|พิเศษ/i, 'special', 'Special'],
  ];
  for (const [re, ty, label] of rules) {
    if (re.test(t)) {
      if (type === 'regular') type = ty;
      notes.push(label);
    }
  }
  return { type, notes: notes.length ? [...new Set(notes)].join(', ') : null };
}

// Series type from the shop category / title.
function seriesTypeFrom(text) {
  const t = String(text || '');
  if (/light\s*novel|ไลท์\s*โนเวล|ไลท์โนเวล|\bLN\b/i.test(t)) return 'light_novel';
  if (/artbook|art\s*book|อาร์ต\s*บุ๊ก|อาร์ตบุ๊ก|อาร์ตบุค/i.test(t)) return 'artbook';
  if (/นิยาย|novel/i.test(t)) return 'novel';
  if (/การ์ตูน|comic|manga|มังงะ|มังฮวา|manhwa|manhua|มังฮวา|มังงะ/i.test(t)) return 'manga';
  return null;
}

// ---------------------------------------------------------------- genres / skip helpers
const GENRE_RE = /^(?:แฟนตาซี|โรแมนติก|โรมานซ์|ดราม่า|ผจญภัย|ตลก|คอมเมดี้|คอเมดี้|แอคชั่น|แอ็คชั่น|แอ็กชั่น|สยองขวัญ|ระทึกขวัญ|ลึกลับ|ไซไฟ|ไซ-?ไฟ|วิทยาศาสตร์|ย้อนยุค|โรงเรียน|ชีวิตประจำวัน|กีฬา|ดนตรี|ทริลเลอร์|ซึ้ง|จิตวิทยา|ประวัติศาสตร์|อิงประวัติศาสตร์|ซูเปอร์ฮีโร่|มิสทรี|มิสเตอรี่|เหนือธรรมชาติ|ชายรักชาย|หญิงรักหญิง|ยูริ|ยาโออิ|โชโจ|โชเน็น|เซเน็น|โจเซ|โจเซอิ|ฮาเร็ม|อิเซไก|isekai|harem|manhwa|manhua|manga|shonen|shoujo|shojo|seinen|josei|yaoi|yuri|bl|gl|boys'? love|girls'? love|romance|fantasy|comedy|action|drama|horror|mystery|thriller|slice of life|sci-?fi)$/i;
function isGenreTag(t) {
  return GENRE_RE.test(String(t).trim());
}

// Reason string when a whole product or a variant title is a non-book / service item.
function skipReasonFor(title) {
  for (const [reason, re] of SKIP_RULES) if (re.test(title)) return reason;
  return null;
}

// ---------------------------------------------------------------- merch / skip rules
const SKIP_RULES = [
  ['gift/shipping/wrapping service', /ค่าจัดส่ง|ค่าส่ง|ห่อของขวัญ|ของขวัญ|gift\s*wrap|shipping|ค่าบริการ|wrapping/i],
  ['empty box / placeholder', /กล่องเปล่า|empty\s*box|ไม่มีสินค้า|placeholder/i],
  ['non-book goods', /\bCD\b|บลูเรย์|blu-?ray|DVD|กันพลา|gunpla|ซีดี|magazine|นิตยสาร|สมุดระบาย|เครื่องเขียน|stationery/i],
];

const MERCH_RULES = [
  ['acrylic_stand', /acrylic|อะคริลิค|อคริลิค|ยืนอะคริลิก|สแตนด์/i],
  ['keychain', /keychain|พวงกุญแจ|พวงกุญ/i],
  ['poster', /poster|โปสเตอร์/i],
  ['postcard', /postcard|โปสการ์ด|โพสการ์ด|โปสต์การ์ด/i],
  ['bookmark', /bookmark|ที่คั่นหนังสือ|ที่คั่น/i],
  ['tapestry', /tapestry|แทเปสทรี|ผ้าแขวน|ทาเปสทรี/i],
  ['art_print', /art\s*print|อาร์ตปริ้น|อาร์ตพริ้นท์/i],
  ['figure', /figure|ฟิกเกอร์|ฟิกเกอร์|nendoroid|เนนโดรอยด์/i],
  ['art_collection', /art\s*collection|คอลเลกชั่นภาพ|รวมภาพ/i],
  ['collectible', /badge|เข็มกลัด|สติกเกอร์|sticker|clear\s*file|เคลียร์\s*ไฟล์|แฟ้ม|กระเป๋า|ผ้าเช็ด|collectible|ที่รองแก้ว|mug|แก้ว/i],
];

function merchTypeFrom(title) {
  for (const [ty, re] of MERCH_RULES) if (re.test(title)) return ty;
  return null;
}

// ---------------------------------------------------------------- credits / dates
const ROLE_WORDS = /^(?:เรื่อง|ภาพ|แปล|ผู้แต่ง|นักเขียน|นักวาด|ผู้วาด|ผู้แปล|original|story|art|illust(?:rator|ration)?|translat(?:or|ion)?|author|script)\s*[:：]?\s*/i;
function splitCredits(raw) {
  if (!raw) return [];
  return String(raw)
    .split(/\/|,|\band\b|และ|&/i)
    .map((x) => x.replace(ROLE_WORDS, '').replace(/^[\s:：]+|[\s:：]+$/g, '').trim())
    .filter(Boolean);
}

// Thai Buddhist years (25xx) -> AD; returns YYYY-MM-DD or null.
function parseThaiDate(text) {
  const t = String(text || '');
  const months = { 'ม.ค.': 1, 'ก.พ.': 2, 'มี.ค.': 3, 'เม.ย.': 4, 'พ.ค.': 5, 'มิ.ย.': 6, 'ก.ค.': 7, 'ส.ค.': 8, 'ก.ย.': 9, 'ต.ค.': 10, 'พ.ย.': 11, 'ธ.ค.': 12, 'มกราคม': 1, 'กุมภาพันธ์': 2, 'มีนาคม': 3, 'เมษายน': 4, 'พฤษภาคม': 5, 'มิถุนายน': 6, 'กรกฎาคม': 7, 'สิงหาคม': 8, 'กันยายน': 9, 'ตุลาคม': 10, 'พฤศจิกายน': 11, 'ธันวาคม': 12 };
  let m = t.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (m) return fixYear(Number(m[1]), Number(m[2]), Number(m[3]));
  m = t.match(/(\d{1,2})\s*(?:\/|-|\.)\s*(\d{1,2})\s*(?:\/|-|\.)\s*(\d{4})/);
  if (m) return fixYear(Number(m[3]), Number(m[2]), Number(m[1]));
  for (const [name, mo] of Object.entries(months)) {
    const re = new RegExp(`(\\d{1,2})?\\s*${name.replace('.', '\\.')}\\s*(\\d{4})`);
    const mm = t.match(re);
    if (mm) return fixYear(Number(mm[2]), mo, mm[1] ? Number(mm[1]) : 1);
  }
  return null;
}
function fixYear(y, mo, d) {
  if (y > 2400) y -= 543;
  if (y > 2400 || y < 1900 || mo < 1 || mo > 12) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d || 1).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- main build
async function main() {
  console.log(`TAMA scraper ${OFFLINE ? '(offline)' : '(live, cached)'}${Number.isFinite(MAX) ? ` max=${MAX}` : ''}`);
  const productUrls = await collectProductUrls();
  console.log(`sitemap: ${productUrls.size} product urls`);
  if (productUrls.size === 0) warn('sitemap yielded no product urls');

  const summary = { series: 0, books: 0, merchandise: 0, with_isbn: 0, with_synopsis: 0, skipped: {} };
  const skip = (reason, n = 1) => { summary.skipped[reason] = (summary.skipped[reason] || 0) + n; };

  // 1. read every product page (main products) ------------------------------
  const pages = [];
  let processed = 0;
  for (const [uuid, url] of productUrls) {
    if (processed >= MAX) break;
    processed++;
    const html = await getCached(url);
    if (!html) { skip('page could not be fetched'); continue; }
    const p = productFromPage(html, uuid);
    if (!p) { warn(`no product data in page ${url}`); skip('page without product data'); continue; }
    pages.push({ uuid, url, p });
  }
  // Variant products (volumes) can also have their own sitemap URL; they are folded into
  // their main product, so remember which uuids are already covered.
  const covered = new Set();
  for (const { p } of pages) for (const s of p.subproducts || []) covered.add(s.uuid);

  // 2. turn each page into series + books / merchandise ---------------------
  const seriesMap = new Map(); // groupKey -> series
  const seenRefs = new Set();
  const pendingMerch = [];
  const bookCovers = [];

  for (const { uuid, url, p } of pages) {
    if (covered.has(uuid) && !(p.is_main_product)) {
      // a variant page that is also a volume of another product: already handled
      continue;
    }
    if (p.status && p.status !== 'show') { skip('hidden / not listed'); continue; }

    const pageTitle = clean(p.name || p.title) || uuid;
    const baseTitle = cleanTitle(pageTitle);
    const cat = clean(p.category_name) || '';
    const typeHint = seriesTypeFrom(`${cat} ${pageTitle}`);
    const description = htmlToText(p.description);
    const tagNames = (p.tags || []).map((t) => clean(t.name)).filter(Boolean);
    const genres = tagNames.filter(isGenreTag);

    const variants = p.has_subproduct && Array.isArray(p.subproducts) && p.subproducts.length ? p.subproducts : null;
    const items = variants
      ? variants.map((s) => ({ src: s, title: clean(s.name) || clean(s.title) || pageTitle, uuid: s.uuid, url: s.url }))
      : [{ src: p, title: pageTitle, uuid, url }];

    // Whole product is a non-book / service: skip it
    if (!variants) {
      const r = skipReasonFor(pageTitle);
      if (r) { skip(r); continue; }
      const ms = merchTypeFrom(pageTitle);
      if (ms && !typeHint) {
        pendingMerch.push({
          ref: `${KEY}:${uuid}`,
          title: pageTitle,
          merch_type: ms,
          description: null,
          image_url: firstImage(p.images),
          price: priceOf(p),
          currency: 'THB',
          product_url: absUrl(p.url || url),
          series_base: baseTitle,
          franchise_type: null,
        });
        continue;
      }
    }

    const seriesType = typeHint || 'other';
    const groupKey = `${normalizeKey(baseTitle)}|${seriesType}`;
    let series = seriesMap.get(groupKey);
    if (!series) {
      series = { ref: `${KEY}:series:${uuid}`, title: baseTitle, original_title: null, series_type: seriesType, genres: [], books: [], merchandise: [] };
      seriesMap.set(groupKey, series);
    }
    for (const g of genres) if (!series.genres.includes(g)) series.genres.push(g);

    const numberedOnPage = items.filter((it) => volumeFromText(it.title) !== null || (variants && volumeFromKey(it.src) !== null)).length;

    for (const it of items) {
      const src = it.src;
      if (src.status && src.status !== 'show') { skip('hidden / not listed'); continue; }
      const titleFull = it.title;
      const ms = variants ? merchTypeFrom(titleFull) : null;
      if (ms && !seriesTypeFrom(titleFull)) {
        pendingMerch.push({ ref: `${KEY}:${it.uuid}`, title: `${baseTitle} ${titleFull}`.trim(), merch_type: ms, description: null, image_url: firstImage(src.images), price: priceOf(src), currency: 'THB', product_url: absUrl(it.url || url), series_base: baseTitle, franchise_type: typeHint });
        continue;
      }
      const r = skipReasonFor(titleFull);
      if (r) { skip(r); continue; }

      const vol = variants ? volumeFromText(titleFull) ?? volumeFromKey(src) : volumeFromText(titleFull);
      const edition = editionFromText(`${titleFull} ${variants ? '' : pageTitle}`);
      const isBoxsetLike = vol === null && /\bset\b|ชุด|box\s?set|บ็อกซ์/i.test(`${titleFull} ${pageTitle}`);
      if (isBoxsetLike && edition.type === 'regular') edition.type = 'boxset';
      const images = splitImages(src.images);
      const coverUrl = images[0] || null;
      const ref = vol !== null ? `${KEY}:${it.uuid}:${vol}` : `${KEY}:${it.uuid}`;
      if (seenRefs.has(ref)) continue;
      seenRefs.add(ref);

      const label = [
        vol !== null ? `เล่ม ${vol}` : null,
        edition.notes ? `(${edition.notes})` : (isBoxsetLike ? '(Boxset)' : null),
      ].filter(Boolean).join(' ');
      const bookRec = {
        ref,
        title: `${baseTitle} ${label}`.replace(/\s+/g, ' ').trim(),
        volume_number: vol,
        item_type: seriesType,
        edition_type: edition.type,
        edition_notes: edition.notes,
        cover_url: coverUrl,
        synopsis: null,
        price: priceOf(src),
        currency: 'THB',
        isbn: isbnFrom(src.barcode),
        product_url: absUrl(it.url || url),
        publication_date: parseThaiDate(description),
        authors: [],
        illustrators: [],
        translators: [],
        bonus_items: [],
        _desc: description,
        _numbered: numberedOnPage,
        _bundle: isBoxsetLike,
        _raw: `${pageTitle} ${titleFull}`,
      };
      series.books.push(bookRec);
      bookCovers.push({ rec: bookRec, sourceUrl: coverUrl });
    }
    if (!series.books.length && !pendingMerch.some((m) => m.series_base === baseTitle)) {
      seriesMap.delete(groupKey);
    }
  }

  // 3. attach synopsis / credits and merge series with the same title -----------
  for (const s of seriesMap.values()) {
    // a set/bundle that only repackages volumes already listed as separate books is not a new product
    const numbered = new Set(s.books.filter((b) => b.volume_number !== null && !b._bundle).map((b) => b.volume_number));
    s.books = s.books.filter((b) => {
      if (!b._bundle || b.volume_number !== null) return true;
      const range = volumeRangeFromText(b._raw);
      if (range && range[1] > range[0]) {
        let all = true;
        for (let v = range[0]; v <= range[1]; v++) if (!numbered.has(v)) all = false;
        if (all) { skip('bundle repackaging volumes already listed'); return false; }
      }
      return true;
    });
    for (const b of s.books) {
      b.synopsis = volumeSynopsis(b._desc, b.volume_number, b._numbered) || null;
      if (b.synopsis) summary.with_synopsis++;
      if (b.isbn) summary.with_isbn++;
    }
  }

  // 4. Series with the same base title but different type: novel gets " (นิยาย)" when a manga exists
  const byTitle = new Map();
  for (const s of seriesMap.values()) {
    const k = normalizeKey(s.title);
    if (!byTitle.has(k)) byTitle.set(k, []);
    byTitle.get(k).push(s);
  }
  for (const list of byTitle.values()) {
    if (list.length > 1) {
      const hasNonNovel = list.some((s) => s.series_type !== 'novel' && s.series_type !== 'light_novel');
      if (hasNonNovel) {
        for (const s of list) if (s.series_type === 'novel' || s.series_type === 'light_novel') s.title = `${s.title} (นิยาย)`;
      }
    }
  }

  // 5. merchandise: attach to matching series by title, else make a series -----
  for (const m of pendingMerch) {
    const target = findSeriesFor(m.series_base || m.title, [...seriesMap.values()]);
    const rec = {
      ref: m.ref,
      title: m.title,
      merch_type: m.merch_type || 'other',
      description: m.description,
      image_url: m.image_url,
      price: m.price,
      currency: 'THB',
      product_url: m.product_url,
    };
    if (target) {
      target.merchandise.push(rec);
    } else {
      const ty = m.franchise_type || 'other';
      const s = {
        ref: `${KEY}:series:${m.ref.split(':').pop()}`,
        title: m.series_base || cleanTitle(m.title) || m.title,
        original_title: null,
        series_type: ty,
        genres: [],
        books: [],
        merchandise: [rec],
      };
      seriesMap.set(`merch|${m.ref}`, s);
    }
  }

  // 6. finalize ---------------------------------------------------------------
  const series = [...seriesMap.values()].filter((s) => s.books.length || s.merchandise.length).map((s) => {
    const { books, ...rest } = s;
    return { ...rest, books: books.map(({ _desc, _numbered, _bundle, _raw, ...b }) => b) };
  });
  // unique refs
  const refsSeen = new Set();
  for (const s of series) {
    for (const b of s.books) {
      if (refsSeen.has(b.ref)) warn(`duplicate ref ${b.ref}`);
      refsSeen.add(b.ref);
    }
    for (const m of s.merchandise) {
      if (refsSeen.has(m.ref)) warn(`duplicate ref ${m.ref}`);
      refsSeen.add(m.ref);
    }
  }
  summary.series = series.length;
  summary.books = series.reduce((n, s) => n + s.books.length, 0);
  summary.merchandise = series.reduce((n, s) => n + s.merchandise.length, 0);
  summary.with_isbn = series.reduce((n, s) => n + s.books.filter((b) => b.isbn).length, 0);
  summary.with_synopsis = series.reduce((n, s) => n + s.books.filter((b) => b.synopsis).length, 0);

  // 7. cover checks (size from the cached image header) --------------------
  await checkCovers(bookCovers);

  const out = {
    publisher: PUBLISHER,
    key: KEY,
    source: SHOP,
    generated_at: new Date().toISOString(),
    summary,
    warnings,
    series,
  };
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(out, null, 2) + '\n', 'utf8');
  console.log(`wrote ${OUT_FILE}`);
  console.log(`series ${summary.series}, books ${summary.books}, merch ${summary.merchandise}, isbn ${summary.with_isbn}, synopsis ${summary.with_synopsis}`);
  console.log('skipped', JSON.stringify(summary.skipped));
  console.log(`runtime ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

// ---------------------------------------------------------------- helpers used by main
function normalizeKey(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, '').replace(/[^\p{L}\p{N}]/gu, '');
}
function absUrl(u) {
  if (!u) return null;
  if (/^https?:\/\//.test(u)) return u;
  return SHOP + (u.startsWith('/') ? u : '/' + u);
}
function splitImages(s) {
  if (!s) return [];
  if (Array.isArray(s)) return s.map((x) => String(x).trim()).filter(Boolean).map(originalImageUrl);
  return String(s).split(',').map((x) => x.trim()).filter(Boolean).map(originalImageUrl);
}
function firstImage(s) {
  return splitImages(s)[0] || null;
}
// Resized CDN variants (/_resize_images/50/50/..., /_webp_max_images/300/300/...) -> the original file.
function originalImageUrl(u) {
  return u.replace(/^(https?:\/\/[^/]+)\/_(?:resize_images|webp_max_images|webp_images)\/\d+\/\d+\//, '$1/');
}
function priceOf(p) {
  const price = Number(p.price);
  const old = p.price_old == null ? null : Number(p.price_old);
  if (old && price && old > price) return old; // regular price when a sale price is shown
  return Number.isFinite(price) ? price : 0;
}
function isbnFrom(barcode) {
  const d = String(barcode || '').replace(/[^0-9]/g, '');
  return /^97[89]\d{10}$/.test(d) ? d : null;
}
function volumeFromKey(src) {
  const k = src.sub_option_values && Object.values(src.sub_option_values)[0];
  if (k == null) return null;
  const m = String(k).match(/^\s*(\d+(?:\.\d+)?)\s*$/);
  return m ? Number(m[1]) : volumeFromText(k);
}
// Synopsis for one volume from a combined description ("เรื่องย่อ <title> เล่ม N ...").
function volumeSynopsis(desc, volume, numberedCount) {
  if (!desc || volume == null) return null;
  const header = /^\s*เรื่องย่อ[^"“\n]*?เล่ม\s*\d+(?:\.\d+)?\s*/;
  if (numberedCount <= 1) {
    return desc.replace(header, '').trim() || null;
  }
  const re = /เรื่องย่อ[^\n]*?เล่ม\s*(\d+(?:\.\d+)?)/g;
  const marks = [...desc.matchAll(re)].map((m) => ({ vol: Number(m[1]), at: m.index }));
  const found = marks.find((m) => m.vol === volume);
  if (!found) return null;
  const next = marks.find((m) => m.at > found.at);
  const block = desc.slice(found.at, next ? next.at : undefined).trim();
  return block.replace(header, '').replace(/^["“]+|["”]+$/g, '').trim() || null;
}
function findSeriesFor(text, list) {
  const key = normalizeKey(text);
  if (!key) return null;
  let best = null;
  for (const s of list) {
    const sk = normalizeKey(s.title.replace(/\(นิยาย\)/g, ''));
    if (sk && sk.length >= 2 && key.includes(sk)) {
      if (!best || sk.length > normalizeKey(best.title).length) best = s;
    }
  }
  return best;
}
// Titles of books keep their own volume words; this only trims common noise.
async function checkCovers(list) {
  let small = 0;
  for (const { rec, sourceUrl } of list) {
    if (!sourceUrl) { warn(`no cover for ${rec.ref}`); continue; }
    const buf = await getCached(sourceUrl, 'bin');
    if (!buf) continue;
    const size = imageSize(buf);
    if (!size) { warn(`cannot read image size: ${sourceUrl}`); continue; }
    if (size.w < 300) { small++; warn(`cover under 300px wide (${size.w}x${size.h}): ${rec.ref} ${sourceUrl}`); }
  }
  if (small) console.log(`covers under 300px: ${small}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
