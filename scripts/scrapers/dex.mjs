#!/usr/bin/env node
/**
 * DEXPress (Dream Express, publisher "DEX") catalog scraper.
 * Source: https://yumeyaclub.com (WooCommerce Store API, no login).
 *
 *   node scripts/scrapers/dex.mjs [--offline] [--max N] [--out <file>]
 *
 *   --offline  rebuild only from scripts/.cache/dex (no network)
 *   --max N    process only the first N in-scope products (quick tests);
 *              requires --out so the real data file is not overwritten
 *   --out      output path (default scripts/data/dex.json)
 *
 * Zero dependencies (Node 20+ built-in fetch only).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const KEY = 'dex';
const PUBLISHER = 'DEX';
const SHOP = 'https://yumeyaclub.com';
const UA = 'BookShelfImporter/1.0 (catalog sync)';
const SCRIPTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(SCRIPTS_DIR, '.cache', KEY);

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};
const OFFLINE = flag('--offline');
const MAX = opt('--max') !== undefined ? Number(opt('--max')) : Infinity;
if (Number.isFinite(MAX) && opt('--out') === undefined) {
  console.error('--max needs --out so the real data file is not overwritten');
  process.exit(1);
}
const OUT = opt('--out') ? path.resolve(opt('--out')) : path.join(SCRIPTS_DIR, 'data', `${KEY}.json`);

fs.mkdirSync(CACHE_DIR, { recursive: true });

const warnings = [];
function warn(msg) {
  warnings.push(msg);
  console.warn(`WARN ${msg}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cacheFile = (url, ext) => path.join(CACHE_DIR, crypto.createHash('sha1').update(url).digest('hex') + ext);

// ---------------------------------------------------------------- HTTP layer
let robotsRules = [];
let crawlDelayMs = 1000;
let lastRequestAt = 0;

function ruleToRegExp(rule) {
  const anchored = rule.endsWith('$');
  const body = (anchored ? rule.slice(0, -1) : rule)
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp('^' + body + (anchored ? '$' : ''));
}

function parseRobots(text) {
  let applies = false;
  const rules = [];
  let delay = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') applies = value === '*';
    else if (applies && field === 'disallow' && value) rules.push(ruleToRegExp(value));
    else if (applies && field === 'crawl-delay' && Number(value) > 0) delay = Number(value) * 1000;
  }
  return { rules, delay };
}

async function httpGet(url, binary) {
  const pq = new URL(url);
  const pathQuery = pq.pathname + pq.search;
  if (robotsRules.some((rx) => rx.test(pathQuery))) {
    warn(`robots.txt disallows ${url}; skipped`);
    return null;
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    const wait = lastRequestAt + Math.max(1000, crawlDelayMs) - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          Accept: binary ? 'image/*,*/*;q=0.5' : 'application/json,text/html;q=0.9,*/*;q=0.5',
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const headers = Object.fromEntries([...res.headers].map(([k, v]) => [k.toLowerCase(), v]));
      return { buf, headers };
    } catch (e) {
      if (attempt < 3) await sleep(attempt * 2000); // backoff 2s, then 4s
      else warn(`gave up on ${url} after 3 tries (${e.message})`);
    }
  }
  return null;
}

/** Cached GET. ext: '.json' | '.html' | '.bin' | '.txt'. Returns Buffer or null. */
async function cachedGet(url, ext) {
  const file = cacheFile(url, ext);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  if (OFFLINE) return null;
  const res = await httpGet(url, ext === '.bin');
  if (!res) return null;
  fs.writeFileSync(file, res.buf);
  fs.writeFileSync(file + '.meta.json', JSON.stringify(res.headers));
  return res.buf;
}

function headerOf(url, ext, name) {
  try {
    return JSON.parse(fs.readFileSync(cacheFile(url, ext) + '.meta.json', 'utf8'))[name];
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- text helpers
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
function decodeEntities(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, ent) => {
    if (ent[0] === '#') {
      const cp = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      try {
        return String.fromCodePoint(cp);
      } catch {
        return all;
      }
    }
    return NAMED[ent.toLowerCase()] ?? all;
  });
}

function htmlToText(html) {
  if (!html) return null;
  const s = decodeEntities(
    String(html)
      .replace(/\r/g, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h\d|li|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  );
  const lines = s
    .split('\n')
    .map((x) => x.replace(/[ \t ]+/g, ' ').trim())
    .filter(Boolean);
  return lines.length ? lines.join('\n') : null;
}

// Keys are written without spaces or dots (see dateFromLine).
const MONTHS = {
  มกราคม: 1, มค: 1, กุมภาพันธ์: 2, กพ: 2, มีนาคม: 3, มีค: 3, เมษายน: 4, เมย: 4, พฤษภาคม: 5, พค: 5,
  มิถุนายน: 6, มิย: 6, กรกฎาคม: 7, กค: 7, สิงหาคม: 8, สค: 8, กันยายน: 9, กย: 9, ตุลาคม: 10, ตค: 10,
  พฤศจิกายน: 11, พย: 11, ธันวาคม: 12, ธค: 12,
};

function isoDate(day, month, year) {
  let y = Number(year);
  if (y > 2400) y -= 543;
  const d = Number(day);
  const mo = Number(month);
  if (!(y >= 1990 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function dateFromLine(line) {
  let m = line.match(/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/);
  if (m) return isoDate(m[1], m[2], m[3]);
  m = line.match(/(\d{1,2})\s+([ก-๙.\s]+?)\s+(\d{4})/);
  if (m) {
    const mo = MONTHS[m[2].replace(/[\s.]/g, '')];
    if (mo) return isoDate(m[1], mo, m[3]);
  }
  return null;
}

function splitNames(v) {
  return v
    .split(/\s*[\/,、]\s*|\s+และ\s+/)
    .map((x) => x.replace(/^(เรื่อง|ภาพ|แปล|ผู้แต่ง|ผู้วาด|ผู้แปล|นักเขียน|นักวาด)\s+/, '').trim())
    .filter(Boolean);
}

/** Pull credits, bonus items and a release date out of the synopsis lines (shop has no structured fields). */
function creditsOf(synopsis) {
  const out = { authors: [], illustrators: [], translators: [], bonus_items: [], publication_date: null };
  if (!synopsis) return out;
  const rules = [
    [/^\[?(?:เรื่อง|ผู้แต่ง|นักเขียน|Story|Author|Writer|Original)\]?\s*[:：]?\s*(.+)$/i, 'authors'],
    [/^\[?(?:ภาพ|วาดภาพ|ผู้วาด|นักวาด|Art|Illustration|Manga|Character Design)\]?\s*[:：]?\s*(.+)$/i, 'illustrators'],
    [/^\[?(?:แปล|ผู้แปล|Translat\w*)\]?\s*[:：]?\s*(.+)$/i, 'translators'],
    [/^\[?(?:ของแถม|โบนัส|Bonus)\]?\s*[:：]?\s*(.+)$/i, 'bonus_items'],
  ];
  for (const line of synopsis.split('\n')) {
    for (const [rx, field] of rules) {
      const m = line.match(rx);
      if (!m) continue;
      if (field === 'bonus_items') out.bonus_items.push(m[1].trim());
      else out[field].push(...splitNames(m[1]));
      break;
    }
    if (!out.publication_date && /วางจำหน่าย|วันวางขาย|Release/i.test(line)) out.publication_date = dateFromLine(line);
  }
  for (const k of ['authors', 'illustrators', 'translators']) out[k] = [...new Set(out[k])];
  return out;
}

// ---------------------------------------------------------------- title rules
const THB = (raw, minor = 2) => {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n / 10 ** minor) : null;
};

function isbnOf(v) {
  const d = String(v ?? '').replace(/\D/g, '');
  return /^97[89]\d{10}$/.test(d) ? d : null;
}

/** Product title with shop prefixes and marker brackets removed. Keeps the volume token. */
function cleanTitle(name) {
  let t = decodeEntities(name).replace(/\s+/g, ' ').trim();
  t = t.replace(/^\[\s*pre[\s-]*order\s*\]\s*/i, '').replace(/^pre[\s-]*order\s*/i, '');
  t = t.replace(/^dex\s?press\s+หนังสือ(การ์ตูน|นิยาย)?\s*/i, '');
  t = t.replace(/^bunshou\s+หนังสือ\s*/i, '');
  t = t.replace(/^หนังสือ(การ์ตูน|นิยาย)\s*/, '');
  t = t.replace(/^(dex\s?press|bunshou)\s+/i, '');
  t = t.replace(/\[\s*(การ์ตูน|นิยาย|MOOK|ไทย|NOVEL|COMIC|MANGA|ปกแข็ง|Limited|Special|Hardcover|Box ?Set)\s*\]\s*/gi, '');
  t = t.replace(/^ไทย\s+/, '');
  t = t.replace(/\s+/g, ' ').trim().replace(/[\s\-–—:,]+$/, '');
  return t;
}

/** Series title: no volume token, no edition words, no trailing punctuation. */
function seriesTitleOf(clean) {
  const t = clean
    .replace(/\s+\+\s.*$/, '') // "X + Box Set สำหรับบรรจุ" -> "X"
    .replace(/\s+[–—-]\s+/g, ' ') // "เกท – หน่วยรบ" and "เกท - หน่วยรบ" are one title
    .replace(/\s+ภาค\S*(?:\s.*)?$/, '') // "GOTH ภาคของเธอ" is part of series "GOTH"
    .replace(/\s*ฉบับการ์ตูน/g, '') // "... ฉบับการ์ตูน" is an edition note, not part of the title
    .replace(/\s*\(\s*(?:เล่มจบ|เล่มเดียวจบ|จบ|จบภาค|เสตบท|ปกแข็ง|ฉบับพิเศษ|Limited Edition|Boxset|Special Edition|Hardcover|Box)\s*\)/gi, '')
    .replace(/\s*เล่ม[\s-]*\d+(?:\.\d+)?(?:\s*-\s*\d+(?:\.\d+)?)?/g, '')
    .replace(/\s*(?:เล่มเดียวจบ|เล่มจบ)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s\-–—:,]+$/, '')
    .trim();
  return t || clean;
}

const RANGE_RX = /เล่ม[\s-]*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/;
const VOL_RX = /เล่ม[\s-]*(\d+(?:\.\d+)?)/;
const rangeOf = (s) => {
  const m = s.match(RANGE_RX);
  return m ? [Number(m[1]), Number(m[2])] : null;
};
const volumeOfName = (s) => {
  if (RANGE_RX.test(s)) return null;
  const m = s.match(VOL_RX);
  return m ? Number(m[1]) : null;
};

/** Replace the volume range/number in a clean title with "เล่ม N". */
function withVolume(clean, vol) {
  const label = `เล่ม ${vol}`;
  const rx = /เล่ม[\s-]*\d+(?:\.\d+)?(?:\s*-\s*\d+(?:\.\d+)?)?/;
  return rx.test(clean) ? clean.replace(rx, label) : `${clean} ${label}`;
}

function bookTypeOf(name, cats) {
  if (/\[\s*การ์ตูน\s*\]|หนังสือการ์ตูน/.test(name)) return 'manga';
  if (/\[\s*นิยาย\s*\]|หนังสือนิยาย|Bunshou/i.test(name)) {
    if (/Bunshou/i.test(name) || /(^|[\]\s])ไทย(\s|$)/.test(name)) return 'novel';
    return 'light_novel';
  }
  if (/\[\s*MOOK\s*\]/i.test(name)) return 'artbook';
  if (cats.includes(52)) return 'light_novel';
  if (cats.includes(51)) return 'manga';
  if (cats.includes(343)) return 'artbook';
  return 'other';
}

const EDITION_RULES = [
  [/Limited|ลิมิเต็ด/i, 'limited', 'limited'],
  [/Boxset|\bBOX\b|บ็อกซ์/i, 'boxset', 'box set'],
  [/Exclusive/i, 'exclusive', 'exclusive'],
  [/ฉบับพิเศษ|Special Edition/i, 'special', 'special edition'],
  [/ปกแข็ง|Hardcover/i, 'special', 'hardcover (ปกแข็ง)'],
  [/เสตบท/, 'other', 'เสตบท'],
];
function editionOf(name) {
  let type = null;
  const notes = [];
  for (const [rx, t, note] of EDITION_RULES) {
    if (!rx.test(name)) continue;
    if (!type) type = t;
    notes.push(note);
  }
  return { type: type ?? 'regular', notes: notes.length ? notes.join(', ') : null };
}

// ---------------------------------------------------------------- classification
const MERCH_CATS = [30, 31, 63, 271, 274, 260, 254, 276, 406, 60];
const BOOK_CATS = [28, 51, 52, 343, 344];
const FRANCHISES = [{ re: /\bOne ?Piece\b|วันพีซ|วันพีช|\bOP\b/i, title: 'One Piece', type: 'manga' }];

function merchTypeOf(name) {
  const table = [
    [/acrylic stand|standee|สแตนดี้|diorama/i, 'acrylic_stand'],
    [/keychain|key ?holder|keyring|charm|พวงกุญแจ/i, 'keychain'],
    [/poster|โปสเตอร์/i, 'poster'],
    [/tapestry|แทเปสทรี/i, 'tapestry'],
    [/postcard|โปสการ์ด/i, 'postcard'],
    [/bookmark|บุ๊กมาร์ก/i, 'bookmark'],
    [/art ?print|framed art/i, 'art_print'],
    [/figure|figma|nendoroid/i, 'figure'],
    [/badge|pin\b|sticker|สติกเกอร์/i, 'collectible'],
  ];
  for (const [rx, t] of table) if (rx.test(name)) return t;
  return 'other';
}

/** Returns {kind:'book'} | {kind:'merch', franchise} | {kind:'skip', reason}. */
function classify(p) {
  const name = decodeEntities(p.name);
  const cats = p.categories.map((c) => c.id);
  const has = (ids) => ids.some((i) => cats.includes(i));
  const sku = String(p.sku || '');

  if (/^Lily\s?house/i.test(name)) return skip('other publisher (not DEX)');
  if (has([854]) || /\bTicket\b/i.test(name)) return skip('ticket / event pass');
  if (/ค่าจัดส่ง|ค่าส่ง|ห่อของขวัญ|gift wrap|shipping|ของขวัญ/i.test(name)) return skip('gift / shipping / wrapping service');
  if (has([248, 26, 45]) || /\[(Blu-?ray|DVD)\]|Blu-?ray|Music CD|\bCD\b/i.test(name)) return skip('CD / DVD / Blu-ray');
  if (/กล่องเปล่า|empty box/i.test(name)) return skip('empty box');
  if (has([29, 55, 56, 57, 58, 364, 512]) || /DEXtreme|เสื้อ|กางเกง|Tees?\b|Hawaii|Pajamas|ชุดนอน/i.test(name)) return skip('apparel (DEXtreme clothing)');
  if (has([41, 42, 44, 67, 68, 69, 76, 306, 25, 64]) || /Gunpla|Plamo|Model ?Kit|\b(HG|RG|MG)\b|Figure-?Rise|Grand Ship|Entry Grade|Haropla/i.test(name)) {
    return skip('model kits / figures (not DEX own)');
  }
  if (has([27, 48, 49]) || /Robotime|Rolife|Rowood|ROKR|KORK/i.test(name)) return skip('puzzles / music boxes (other brands)');
  if (has([60])) return skip('stationery not tied to a series');

  const bookish = has(BOOK_CATS) || /DEX\s?press|Bunshou|หนังสือ|\[(การ์ตูน|นิยาย|MOOK)\]/i.test(name);
  if (bookish) {
    const bookMarked = /\[\s*(การ์ตูน|นิยาย)\s*\]|หนังสือการ์ตูน|หนังสือนิยาย/.test(name);
    if (!bookMarked && has([344]) && !has([51, 52, 343]) && !/หนังสือ|MOOK/i.test(name)) return skip('magazine');
    if (!bookMarked && /วาด|เทคนิค|สอน|คู่มือ|สีน้ำ|เกร็ด|รังสรรค์|NOMOKEN|how ?to|tutorial/i.test(name)) {
      return skip('how-to / technique book (not in scope)');
    }
    return { kind: 'book' };
  }

  const merchish = has(MERCH_CATS) || /keychain|acrylic|standee|stand\b|poster|badge|tapestry|sticker|clear ?file|postcard|bookmark|tote|hat\b|tumbler|lanyard|charm/i.test(name);
  if (merchish) {
    const dexOwn = /DEX\s?press/i.test(name) || /^885/.test(sku);
    if (!dexOwn) return skip('imported goods (not DEX own)');
    const fr = FRANCHISES.find((f) => f.re.test(name));
    if (!fr) return skip('no series tie (generic brand goods)');
    return { kind: 'merch', franchise: fr };
  }
  return skip('not a book or series merchandise');

  function skip(reason) {
    return { kind: 'skip', reason };
  }
}

// ---------------------------------------------------------------- images
const dimMemo = new Map();
async function dimsOf(url) {
  if (dimMemo.has(url)) return dimMemo.get(url);
  let r = null;
  const buf = await cachedGet(url, '.bin');
  if (buf) {
    const s = imageSize(buf);
    if (s) r = { w: s.w, h: s.h };
    else warn(`unreadable image header: ${url}`);
  }
  dimMemo.set(url, r);
  return r;
}

function imageSize(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const m = buf[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
  }
  if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const f = buf.toString('ascii', 12, 16);
    if (f === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
    if (f === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    if (f === 'VP8L') {
      const b = buf.readUInt32LE(21);
      return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 };
    }
  }
  return null;
}

/**
 * Shape test for a flat front cover (h/w). Books are about 1.42; the shop's own images
 * are sometimes square canvases with the cover centred, so they pass the lenient range.
 * Marketplace photos reused on variations are often square with a watermark, so those
 * must pass the strict portrait range.
 */
const LENIENT = [0.9, 1.8];
const STRICT = [1.2, 1.8];
const inRange = (d, [lo, hi]) => d.h / d.w >= lo && d.h / d.w <= hi;

async function pickCover(candidates, label, range = LENIENT) {
  const unique = [...new Set(candidates.filter(Boolean))];
  let unverified = null;
  for (const url of unique) {
    const d = await dimsOf(url);
    if (!d) {
      if (!unverified) unverified = url;
      continue;
    }
    if (inRange(d, range)) {
      if (d.w < 300) warn(`low-res cover (${d.w}px wide) for ${label}: ${url}`);
      return url;
    }
  }
  if (unverified) {
    warn(`cover not verified (no image data) for ${label}: ${unverified}`);
    return unverified;
  }
  if (unique.length) warn(`no flat front cover for ${label} (${unique.length} candidate(s) rejected)`);
  return null;
}

const PROMO_RX = /poster|banner|mock|promo|pre-?order|key-?visual|bonus|gift|set|box|pack|collection/i;
const COVER_RX = /cover|jacket|front|ปก|vol|book/i;

async function coverForProduct(p) {
  const urls = p.images.map((i) => i.src).filter(Boolean);
  const rank = (u) => (PROMO_RX.test(u) ? 2 : COVER_RX.test(u) ? 0 : 1);
  urls.sort((a, b) => rank(a) - rank(b));
  return pickCover(urls, `product ${p.id}`);
}

async function coverForVolume(p, variant, volStr) {
  const rx = new RegExp(`(?:vol\\.?|volume|เล่ม)[\\s_-]*0*${volStr.replace(/\./g, '\\.')}(?![\\d.])`, 'i');
  // The shop's own image named for this volume first, then the variation photo (portrait only).
  const own = p.images.map((i) => i.src).filter((u) => rx.test(u.split('/').pop()));
  const fromOwn = await pickCover(own, `product ${p.id} vol ${volStr}`, LENIENT);
  if (fromOwn) return fromOwn;
  const photo = variant.image && variant.image.url ? [variant.image.url] : [];
  return pickCover(photo, `product ${p.id} vol ${volStr} (variation photo)`, STRICT);
}

// ---------------------------------------------------------------- variations
async function variationsOf(p) {
  const buf = await cachedGet(p.permalink, '.html');
  if (!buf) {
    warn(`product page unavailable, variations not read: ${p.id} ${p.permalink}`);
    return null;
  }
  const m = buf.toString('utf8').match(/data-product_variations="([^"]*)"/);
  if (!m) return [];
  try {
    return JSON.parse(decodeEntities(m[1]));
  } catch {
    warn(`bad data-product_variations JSON for ${p.id}`);
    return null;
  }
}

function volumeOfVariant(v) {
  for (const val of Object.values(v.attributes || {})) {
    let s = String(val ?? '');
    try {
      s = decodeURIComponent(s);
    } catch {
      /* keep raw */
    }
    const m = s.match(/เล่ม[\s-]*(\d+(?:\.\d+)?)/);
    if (m) return Number(m[1]);
  }
  return null;
}

// ---------------------------------------------------------------- builders
async function buildBooks(p) {
  const name = decodeEntities(p.name);
  const cats = p.categories.map((c) => c.id);
  const minor = p.prices?.currency_minor_unit ?? 2;
  const clean = cleanTitle(p.name);
  const type = bookTypeOf(name, cats);
  const seriesTitle = seriesTitleOf(clean);
  const edition = editionOf(name);
  const synopsis = htmlToText(p.description);
  const credits = creditsOf(synopsis);
  const common = {
    item_type: type,
    synopsis,
    product_url: p.permalink,
    publication_date: credits.publication_date,
    authors: credits.authors,
    illustrators: credits.illustrators,
    translators: credits.translators,
    bonus_items: credits.bonus_items,
  };

  let variants = null;
  if (p.type === 'variable') variants = await variationsOf(p);
  const ok = variants && variants.length > 0 && variants.every((v) => volumeOfVariant(v) !== null);
  const out = [];

  if (ok) {
    const seen = new Set();
    const perVol = [];
    for (const v of variants) {
      const vol = volumeOfVariant(v);
      if (seen.has(vol)) {
        warn(`${p.id}: duplicate variation for volume ${vol}; kept first`);
        continue;
      }
      seen.add(vol);
      const volStr = String(vol);
      const cover = await coverForVolume(p, v, volStr);
      perVol.push({
        pid: p.id,
        group: { type, seriesTitle },
        rec: {
          ref: `${KEY}:${p.id}:${volStr}`,
          title: withVolume(clean, vol),
          volume_number: vol,
          item_type: type,
          edition_type: edition.type,
          edition_notes: edition.notes,
          cover_url: cover,
          synopsis,
          price: THB(v.display_regular_price ?? v.display_price, 0),
          currency: 'THB',
          isbn: isbnOf(v.sku),
          product_url: p.permalink,
          publication_date: credits.publication_date,
          authors: credits.authors,
          illustrators: credits.illustrators,
          translators: credits.translators,
          bonus_items: credits.bonus_items,
        },
      });
    }
    // The same picture on two volumes means the shop reused a non-cover photo; drop it.
    const counts = new Map();
    for (const x of perVol) if (x.rec.cover_url) counts.set(x.rec.cover_url, (counts.get(x.rec.cover_url) || 0) + 1);
    for (const x of perVol) {
      if (x.rec.cover_url && counts.get(x.rec.cover_url) > 1) {
        warn(`${p.id}: same picture used for several volumes, cover dropped for vol ${x.rec.volume_number}`);
        x.rec.cover_url = null;
      }
    }
    out.push(...perVol);
    return out;
  }

  if (variants && variants.length) warn(`${p.id}: variations have no per-volume data; kept as one record`);
  const range = rangeOf(clean);
  const cover = await coverForProduct(p);
  const price = THB(p.prices?.regular_price ?? p.prices?.price, minor);
  out.push({
    pid: p.id,
    group: { type, seriesTitle },
    rec: {
      ref: `${KEY}:${p.id}`,
      title: clean,
      volume_number: range ? null : volumeOfName(clean),
      item_type: type,
      edition_type: range ? 'boxset' : edition.type,
      edition_notes: range ? [`bundles ${range[0]}-${range[1]}`, edition.notes].filter(Boolean).join(', ') : edition.notes,
      cover_url: cover,
      synopsis,
      price,
      currency: 'THB',
      isbn: isbnOf(p.sku),
      product_url: p.permalink,
      publication_date: common.publication_date,
      authors: common.authors,
      illustrators: common.illustrators,
      translators: common.translators,
      bonus_items: common.bonus_items,
    },
  });
  return out;
}

function buildMerch(p, franchise) {
  const minor = p.prices?.currency_minor_unit ?? 2;
  const name = decodeEntities(p.name);
  return {
    franchise,
    pid: p.id,
    rec: {
      ref: `${KEY}:${p.id}`,
      title: cleanTitle(p.name),
      merch_type: merchTypeOf(name),
      description: null,
      image_url: p.images[0]?.src ?? null,
      price: THB(p.prices?.regular_price ?? p.prices?.price, minor),
      currency: 'THB',
      product_url: p.permalink,
    },
  };
}

// ---------------------------------------------------------------- main
async function loadCatalog() {
  const seen = new Map();
  let totalPages = Infinity;
  for (let page = 1; page <= totalPages; page++) {
    const url = `${SHOP}/wp-json/wc/store/v1/products?per_page=100&page=${page}`;
    const buf = await cachedGet(url, '.json');
    if (!buf) {
      if (totalPages !== Infinity) warn(`catalog page ${page} unavailable`);
      break;
    }
    if (page === 1) {
      const t = Number(headerOf(url, '.json', 'x-wp-totalpages'));
      if (t > 0) totalPages = t;
    }
    const items = JSON.parse(buf.toString('utf8'));
    if (!Array.isArray(items) || items.length === 0) break;
    for (const it of items) seen.set(it.id, it);
  }
  return [...seen.values()];
}

async function loadRobots() {
  const buf = await cachedGet(`${SHOP}/robots.txt`, '.txt');
  if (!buf) {
    warn('robots.txt not available; using 1 request per second');
    return;
  }
  const parsed = parseRobots(buf.toString('utf8'));
  robotsRules = parsed.rules;
  crawlDelayMs = Math.max(1000, parsed.delay);
}

async function main() {
  const started = Date.now();
  await loadRobots();
  const products = await loadCatalog();
  console.log(`catalog: ${products.length} products (offline=${OFFLINE})`);

  const skipped = {};
  const inScope = [];
  for (const p of products) {
    const c = classify(p);
    if (c.kind === 'skip') {
      skipped[c.reason] = (skipped[c.reason] || 0) + 1;
      continue;
    }
    inScope.push({ p, c });
  }
  inScope.sort((a, b) => a.p.id - b.p.id);
  const work = inScope.slice(0, MAX);
  if (work.length < inScope.length) warn(`partial run (--max ${MAX}): ${work.length} of ${inScope.length} in-scope products processed`);
  console.log(`in scope: ${inScope.length}, processing: ${work.length}`);

  const bookItems = [];
  const merchItems = [];
  let n = 0;
  for (const { p, c } of work) {
    if (++n % 25 === 0) console.log(`  ${n}/${work.length}`);
    if (c.kind === 'book') bookItems.push(...(await buildBooks(p)));
    else merchItems.push(buildMerch(p, c.franchise));
  }

  // ---- group books into series (manga and novel of one title stay separate)
  const groups = new Map(); // "type|title" -> series
  for (const it of bookItems) {
    const k = `${it.group.type}|${it.group.seriesTitle}`;
    if (!groups.has(k)) groups.set(k, { key: k, type: it.group.type, title: it.group.seriesTitle, firstId: it.pid, books: [], merchandise: [] });
    const g = groups.get(k);
    g.books.push(it.rec);
    g.firstId = Math.min(g.firstId, it.pid);
  }
  // Novel series that share a title with a manga series get the " (นิยาย)" suffix.
  const mangaTitles = new Set([...groups.values()].filter((g) => g.type === 'manga').map((g) => g.title));
  for (const g of groups.values()) {
    if ((g.type === 'novel' || g.type === 'light_novel') && mangaTitles.has(g.title)) g.displayTitle = `${g.title} (นิยาย)`;
  }

  // ---- merchandise: attach to a book series of the same franchise, else make one
  for (const m of merchItems) {
    const fr = m.franchise;
    let target = [...groups.values()].find((g) => fr.re.test(g.title));
    if (!target) {
      const k = `${fr.type}|${fr.title}`;
      if (!groups.has(k)) groups.set(k, { key: k, type: fr.type, title: fr.title, firstId: m.pid, books: [], merchandise: [] });
      target = groups.get(k);
    }
    target.merchandise.push(m.rec);
    target.firstId = Math.min(target.firstId, m.pid);
  }

  const sortedGroups = [...groups.values()].sort((a, b) => a.firstId - b.firstId);
  const series = sortedGroups.map((g) => {
    g.books.sort((a, b) => {
      const av = a.volume_number ?? Infinity;
      const bv = b.volume_number ?? Infinity;
      return av - bv || a.ref.localeCompare(b.ref, 'en', { numeric: true });
    });
    g.merchandise.sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true }));
    return {
      ref: `${KEY}:series:${crypto.createHash('sha1').update(g.key).digest('hex').slice(0, 12)}`,
      title: g.displayTitle ?? g.title,
      original_title: null,
      series_type: g.type,
      genres: [],
      books: g.books,
      merchandise: g.merchandise,
    };
  });

  const allBooks = series.flatMap((s) => s.books);
  const allMerch = series.flatMap((s) => s.merchandise);
  const summary = {
    series: series.length,
    books: allBooks.length,
    merchandise: allMerch.length,
    with_isbn: allBooks.filter((b) => b.isbn).length,
    with_synopsis: allBooks.filter((b) => b.synopsis).length,
    skipped: Object.fromEntries(Object.entries(skipped).sort((a, b) => b[1] - a[1])),
  };

  const result = {
    publisher: PUBLISHER,
    key: KEY,
    source: SHOP,
    generated_at: new Date().toISOString(),
    summary,
    warnings,
    series,
  };

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n', 'utf8');
  const secs = ((Date.now() - started) / 1000).toFixed(0);
  console.log(`wrote ${OUT} in ${secs}s`);
  console.log(JSON.stringify({ ...summary, warnings: warnings.length }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
